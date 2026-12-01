import SINGLEFILE_RELEASE_SYNC from "@jitl/quickjs-singlefile-cjs-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  type DisposableResult,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import {
  assertJsonValue,
  FORBIDDEN_JSON_KEYS,
  VALUE_LIMITS,
  type JsonStructureLimits,
} from "./json-value.js";
import type {
  ExecuteWorkflowScriptArgs,
  JsonObject,
  JsonValue,
  WorkflowAgentOptions,
  WorkflowBudgetSnapshot,
  WorkflowExecutionScheduler,
  WorkflowReference,
  WorkflowRuntimeLimits,
} from "./types.js";
import { parseAgentOptions } from "./validation.js";

const DEFAULT_LIMITS: WorkflowRuntimeLimits = {
  memoryLimitBytes: 32 * 1024 * 1024,
  maxStackBytes: 512 * 1024,
  synchronousDeadlineMs: 1_000,
  maxAgentCalls: 100,
  maxConcurrentAgents: 8,
};

const LIMIT_MAXIMUMS: WorkflowRuntimeLimits = {
  memoryLimitBytes: 128 * 1024 * 1024,
  maxStackBytes: 8 * 1024 * 1024,
  synchronousDeadlineMs: 10_000,
  maxAgentCalls: 1_000,
  maxConcurrentAgents: 64,
};

const MAX_PHASE_BYTES = 16 * 1024;

interface ManagedQuickJsModule {
  module: QuickJSWASMModule;
  poisoned: boolean;
}

let currentModuleEntry: {
  promise: Promise<ManagedQuickJsModule>;
} | null = null;

async function acquireQuickJsModule(): Promise<ManagedQuickJsModule> {
  if (currentModuleEntry !== null) {
    const existing = await currentModuleEntry.promise;

    if (!existing.poisoned) {
      return existing;
    }
  }

  const entry = {
    promise: newQuickJSWASMModuleFromVariant(SINGLEFILE_RELEASE_SYNC).then(
      (module): ManagedQuickJsModule => ({ module, poisoned: false }),
    ),
  };

  currentModuleEntry = entry;

  return entry.promise;
}

function retireQuickJsModule(managed: ManagedQuickJsModule): void {
  managed.poisoned = true;
  const active = currentModuleEntry;

  if (active !== null) {
    void active.promise.then((resolved) => {
      if (resolved === managed && currentModuleEntry === active) {
        currentModuleEntry = null;
      }
    });
  }
}

function isRuntimeUnsafeToFreeError(value: unknown): boolean {
  if (value instanceof Error && value.name === "InternalError") {
    return true;
  }

  return /out of memory|interrupted|internal error/i.test(errorMessage(value));
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function disposeIfAlive(
  handle: { alive: boolean; dispose(): void } | null | undefined,
): void {
  if (handle?.alive) {
    handle.dispose();
  }
}

interface VmIntrinsics {
  objectCtor: QuickJSHandle;
  objectProto: QuickJSHandle;
  arrayCtor: QuickJSHandle;
  arrayProto: QuickJSHandle;
  isArray: QuickJSHandle;
  getPrototypeOf: QuickJSHandle;
  getOwnPropertyNames: QuickJSHandle;
  getOwnPropertySymbols: QuickJSHandle;
  getOwnPropertyDescriptor: QuickJSHandle;
  promiseCtor: QuickJSHandle;
  promiseResolve: QuickJSHandle;
  promiseThen: QuickJSHandle;
  dispose(): void;
}

function captureIntrinsics(vm: QuickJSContext): VmIntrinsics {
  const handles: QuickJSHandle[] = [];

  const track = (handle: QuickJSHandle): QuickJSHandle => {
    handles.push(handle);

    return handle;
  };

  try {
    const objectCtor = track(vm.getProp(vm.global, "Object"));
    const objectProto = track(vm.getProp(objectCtor, "prototype"));
    const arrayCtor = track(vm.getProp(vm.global, "Array"));
    const arrayProto = track(vm.getProp(arrayCtor, "prototype"));
    const isArray = track(vm.getProp(arrayCtor, "isArray"));
    const getPrototypeOf = track(vm.getProp(objectCtor, "getPrototypeOf"));

    const getOwnPropertyNames = track(
      vm.getProp(objectCtor, "getOwnPropertyNames"),
    );

    const getOwnPropertySymbols = track(
      vm.getProp(objectCtor, "getOwnPropertySymbols"),
    );

    const getOwnPropertyDescriptor = track(
      vm.getProp(objectCtor, "getOwnPropertyDescriptor"),
    );

    const promiseCtor = track(vm.getProp(vm.global, "Promise"));
    const promiseResolve = track(vm.getProp(promiseCtor, "resolve"));
    const promiseProto = track(vm.getProp(promiseCtor, "prototype"));
    const promiseThen = track(vm.getProp(promiseProto, "then"));

    return {
      objectCtor,
      objectProto,
      arrayCtor,
      arrayProto,
      isArray,
      getPrototypeOf,
      getOwnPropertyNames,
      getOwnPropertySymbols,
      getOwnPropertyDescriptor,
      promiseCtor,
      promiseResolve,
      promiseThen,
      dispose() {
        for (let index = handles.length - 1; index >= 0; index -= 1) {
          disposeIfAlive(handles[index]);
        }
      },
    };
  } catch (error) {
    for (let index = handles.length - 1; index >= 0; index -= 1) {
      disposeIfAlive(handles[index]);
    }

    throw error;
  }
}

function extractVmError(
  vm: QuickJSContext,
  runtime: QuickJSRuntime,
  limits: Readonly<WorkflowRuntimeLimits>,
  restoreInterrupt: () => void,
  errorHandle: QuickJSHandle,
): Error {
  runtime.setMemoryLimit(-1);
  runtime.setInterruptHandler(() => false);

  try {
    let message = "Workflow script failed";
    let name = "Error";
    const type = vm.typeof(errorHandle);

    if (type === "string") {
      message = vm.getString(errorHandle);
    } else if (type === "object" && !vm.sameValue(errorHandle, vm.null)) {
      const msgHandle = vm.getProp(errorHandle, "message");

      try {
        if (vm.typeof(msgHandle) === "string") {
          message = vm.getString(msgHandle);
        }
      } finally {
        disposeIfAlive(msgHandle);
      }

      const nameHandle = vm.getProp(errorHandle, "name");

      try {
        if (vm.typeof(nameHandle) === "string") {
          name = vm.getString(nameHandle);
        }
      } finally {
        disposeIfAlive(nameHandle);
      }
    } else {
      const rendered = vm.getString(errorHandle);

      if (rendered !== "") message = rendered;
    }

    const error = new Error(message);
    error.name = name;

    return error;
  } catch {
    return new Error("Workflow runtime error");
  } finally {
    disposeIfAlive(errorHandle);
    runtime.setMemoryLimit(limits.memoryLimitBytes);
    restoreInterrupt();
  }
}

function callIntrinsic(
  vm: QuickJSContext,
  runtime: QuickJSRuntime,
  limits: Readonly<WorkflowRuntimeLimits>,
  restoreInterrupt: () => void,
  fn: QuickJSHandle,
  thisVal: QuickJSHandle,
  ...args: QuickJSHandle[]
): QuickJSHandle {
  const result = vm.callFunction(fn, thisVal, ...args);

  if (result.error) {
    throw extractVmError(vm, runtime, limits, restoreInterrupt, result.error);
  }

  return result.value;
}

function parseWorkflowReference(value: JsonValue): WorkflowReference {
  if (typeof value === "string") {
    if (value.length === 0) {
      throw new Error("workflow nameOrRef string must not be empty");
    }

    return value;
  }

  if (value === null || Array.isArray(value) || typeof value !== "object") {
    throw new Error(
      "workflow nameOrRef must be a non-empty string or a reference object",
    );
  }

  const keys = Object.keys(value);

  if (keys.length !== 1) {
    throw new Error(
      "workflow reference must contain exactly one of name, script, or scriptPath",
    );
  }

  const key = keys[0];

  if (key !== "name" && key !== "script" && key !== "scriptPath") {
    throw new Error(
      "workflow reference must contain exactly one of name, script, or scriptPath",
    );
  }

  const referenceValue = value[key];

  if (typeof referenceValue !== "string" || referenceValue.length === 0) {
    throw new Error(`workflow reference ${key} must be a non-empty string`);
  }

  if (key === "name") return { name: referenceValue };

  if (key === "script") return { script: referenceValue };

  return { scriptPath: referenceValue };
}

function normalizeLimits(
  overrides: Partial<WorkflowRuntimeLimits> | undefined,
): WorkflowRuntimeLimits {
  if (overrides === undefined) return { ...DEFAULT_LIMITS };

  if (
    typeof overrides !== "object" ||
    overrides === null ||
    Array.isArray(overrides) ||
    Object.getPrototypeOf(overrides) !== Object.prototype
  ) {
    throw new Error("Workflow runtime limits must be a plain object");
  }

  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) {
      throw new Error(`Unknown workflow runtime limit ${JSON.stringify(key)}`);
    }

    const descriptor = Object.getOwnPropertyDescriptor(overrides, key);

    if (descriptor === undefined || !("value" in descriptor)) {
      throw new Error(`Workflow runtime limit ${key} must be a data property`);
    }
  }

  const limits = { ...DEFAULT_LIMITS };

  for (const key of Object.keys(DEFAULT_LIMITS) as Array<
    keyof WorkflowRuntimeLimits
  >) {
    const descriptor = Object.getOwnPropertyDescriptor(overrides, key);

    const value =
      descriptor !== undefined && "value" in descriptor
        ? descriptor.value
        : undefined;

    if (value === undefined) continue;

    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      throw new Error(
        `Workflow runtime limit ${key} must be a positive finite integer`,
      );
    }

    if (value > LIMIT_MAXIMUMS[key]) {
      throw new Error(
        `Workflow runtime limit ${key} cannot exceed ${LIMIT_MAXIMUMS[key]}`,
      );
    }

    limits[key] = value;
  }

  return limits;
}

function jsonToHandle(vm: QuickJSContext, value: JsonValue): QuickJSHandle {
  if (value === null) return vm.null;

  if (typeof value === "string") return vm.newString(value);

  if (typeof value === "number") return vm.newNumber(value);

  if (typeof value === "boolean") return value ? vm.true : vm.false;

  if (Array.isArray(value)) {
    const array = vm.newArray();

    try {
      for (let index = 0; index < value.length; index += 1) {
        const child = jsonToHandle(vm, value[index]!);

        try {
          vm.setProp(array, index, child);
        } finally {
          disposeIfAlive(child);
        }
      }

      return array;
    } catch (error) {
      disposeIfAlive(array);
      throw error;
    }
  }

  const object = vm.newObject();

  try {
    for (const [key, childValue] of Object.entries(value)) {
      const child = jsonToHandle(vm, childValue);

      try {
        vm.setProp(object, key, child);
      } finally {
        disposeIfAlive(child);
      }
    }

    return object;
  } catch (error) {
    disposeIfAlive(object);
    throw error;
  }
}

function dumpBoundedJson(
  vm: QuickJSContext,
  runtime: QuickJSRuntime,
  limits: Readonly<WorkflowRuntimeLimits>,
  restoreInterrupt: () => void,
  intrinsics: VmIntrinsics,
  handle: QuickJSHandle,
  rootPath: string,
  isTimedOut: () => boolean,
  jsonLimits: JsonStructureLimits = VALUE_LIMITS,
): JsonValue {
  let nodes = 0;
  let bytes = 0;
  const ancestors: QuickJSHandle[] = [];

  const accountBytes = (added: number) => {
    bytes += added;

    if (bytes > jsonLimits.bytes) {
      throw new Error(`${rootPath} exceeds the ${jsonLimits.bytes} byte limit`);
    }
  };

  const visit = (
    current: QuickJSHandle,
    depth: number,
    path: string,
  ): JsonValue => {
    if (isTimedOut()) {
      throw new Error("Workflow script interrupted");
    }

    nodes += 1;

    if (nodes > jsonLimits.nodes) {
      throw new Error(`${rootPath} exceeds the ${jsonLimits.nodes} node limit`);
    }

    if (depth > jsonLimits.depth) {
      throw new Error(
        `${rootPath} exceeds the maximum depth of ${jsonLimits.depth}`,
      );
    }

    const type = vm.typeof(current);

    if (type === "boolean") {
      const value = vm.sameValue(current, vm.true);
      accountBytes(value ? 4 : 5);

      return value;
    }

    if (type === "number") {
      const value = vm.getNumber(current);

      if (!Number.isFinite(value)) {
        throw new Error(`${path} contains a non-finite number`);
      }

      accountBytes(String(value).length);

      return value;
    }

    if (type === "string") {
      const value = vm.getString(current);
      accountBytes(Buffer.byteLength(value, "utf8") + 2);

      return value;
    }

    if (type !== "object") {
      throw new Error(`${path} is not JSON-compatible (${type})`);
    }

    if (vm.sameValue(current, vm.null)) {
      accountBytes(4);

      return null;
    }

    if (ancestors.some((ancestor) => vm.sameValue(ancestor, current))) {
      throw new Error(`${path} contains a cyclic value (cycle)`);
    }

    ancestors.push(current);

    try {
      const isArrayHandle = callIntrinsic(
        vm,
        runtime,
        limits,
        restoreInterrupt,
        intrinsics.isArray,
        intrinsics.arrayCtor,
        current,
      );

      let isArr = false;

      try {
        isArr = vm.sameValue(isArrayHandle, vm.true);
      } finally {
        disposeIfAlive(isArrayHandle);
      }

      const protoHandle = callIntrinsic(
        vm,
        runtime,
        limits,
        restoreInterrupt,
        intrinsics.getPrototypeOf,
        intrinsics.objectCtor,
        current,
      );

      try {
        if (isArr) {
          if (!vm.sameValue(protoHandle, intrinsics.arrayProto)) {
            throw new Error(
              `${path} must use the standard Array prototype (unsafe prototype)`,
            );
          }
        } else if (
          !vm.sameValue(protoHandle, intrinsics.objectProto) &&
          !vm.sameValue(protoHandle, vm.null)
        ) {
          throw new Error(
            `${path} must contain only plain objects and arrays (unsafe prototype)`,
          );
        }
      } finally {
        disposeIfAlive(protoHandle);
      }

      const symbolsHandle = callIntrinsic(
        vm,
        runtime,
        limits,
        restoreInterrupt,
        intrinsics.getOwnPropertySymbols,
        intrinsics.objectCtor,
        current,
      );

      try {
        const symLenHandle = vm.getProp(symbolsHandle, "length");

        try {
          if (vm.getNumber(symLenHandle) > 0) {
            throw new Error(`${path} contains a symbol property`);
          }
        } finally {
          disposeIfAlive(symLenHandle);
        }
      } finally {
        disposeIfAlive(symbolsHandle);
      }

      const namesHandle = callIntrinsic(
        vm,
        runtime,
        limits,
        restoreInterrupt,
        intrinsics.getOwnPropertyNames,
        intrinsics.objectCtor,
        current,
      );

      const keys: string[] = [];

      try {
        const namesLenHandle = vm.getProp(namesHandle, "length");
        let namesLen = 0;

        try {
          namesLen = vm.getNumber(namesLenHandle);
        } finally {
          disposeIfAlive(namesLenHandle);
        }

        if (nodes + namesLen > jsonLimits.nodes + 1) {
          throw new Error(
            `${rootPath} exceeds the ${jsonLimits.nodes} node limit`,
          );
        }

        for (let index = 0; index < namesLen; index += 1) {
          const keyHandle = vm.getProp(namesHandle, index);

          try {
            keys.push(vm.getString(keyHandle));
          } finally {
            disposeIfAlive(keyHandle);
          }
        }
      } finally {
        disposeIfAlive(namesHandle);
      }

      if (isArr) {
        const lenHandle = vm.getProp(current, "length");
        let length = 0;

        try {
          length = vm.getNumber(lenHandle);
        } finally {
          disposeIfAlive(lenHandle);
        }

        if (length > jsonLimits.nodes) {
          throw new Error(
            `${rootPath} exceeds the ${jsonLimits.nodes} node limit`,
          );
        }

        for (const key of keys) {
          if (key === "length") continue;
          const index = Number(key);

          if (
            !Number.isSafeInteger(index) ||
            index < 0 ||
            String(index) !== key ||
            index >= length
          ) {
            throw new Error(
              `${path} contains non-index array property ${JSON.stringify(key)}`,
            );
          }
        }

        accountBytes(2);
        const result: JsonValue[] = [];

        for (let index = 0; index < length; index += 1) {
          const keyHandle = vm.newString(String(index));
          let descriptor: QuickJSHandle | null = null;

          try {
            descriptor = callIntrinsic(
              vm,
              runtime,
              limits,
              restoreInterrupt,
              intrinsics.getOwnPropertyDescriptor,
              intrinsics.objectCtor,
              current,
              keyHandle,
            );
          } finally {
            disposeIfAlive(keyHandle);
          }

          try {
            if (vm.typeof(descriptor) === "undefined") {
              throw new Error(`${path} contains a sparse array`);
            }

            const getHandle = vm.getProp(descriptor, "get");
            const setHandle = vm.getProp(descriptor, "set");
            const enumHandle = vm.getProp(descriptor, "enumerable");

            try {
              if (
                vm.typeof(getHandle) !== "undefined" ||
                vm.typeof(setHandle) !== "undefined"
              ) {
                throw new Error(`${path}[${index}] must be a data property`);
              }

              if (!vm.sameValue(enumHandle, vm.true)) {
                throw new Error(`${path}[${index}] must be enumerable`);
              }
            } finally {
              disposeIfAlive(getHandle);
              disposeIfAlive(setHandle);
              disposeIfAlive(enumHandle);
            }

            const valueHandle = vm.getProp(descriptor, "value");

            try {
              if (index > 0) accountBytes(1);
              result.push(visit(valueHandle, depth + 1, `${path}[${index}]`));
            } finally {
              disposeIfAlive(valueHandle);
            }
          } finally {
            disposeIfAlive(descriptor);
          }
        }

        return result;
      }

      accountBytes(2);
      const result: JsonObject = {};

      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index]!;

        if (FORBIDDEN_JSON_KEYS.has(key)) {
          throw new Error(
            `${path} contains forbidden key ${JSON.stringify(key)}`,
          );
        }

        const keyHandle = vm.newString(key);
        let descriptor: QuickJSHandle | null = null;

        try {
          descriptor = callIntrinsic(
            vm,
            runtime,
            limits,
            restoreInterrupt,
            intrinsics.getOwnPropertyDescriptor,
            intrinsics.objectCtor,
            current,
            keyHandle,
          );
        } finally {
          disposeIfAlive(keyHandle);
        }

        try {
          const getHandle = vm.getProp(descriptor, "get");
          const setHandle = vm.getProp(descriptor, "set");
          const enumHandle = vm.getProp(descriptor, "enumerable");

          try {
            if (
              vm.typeof(getHandle) !== "undefined" ||
              vm.typeof(setHandle) !== "undefined"
            ) {
              throw new Error(`${path}.${key} must be a data property`);
            }

            if (!vm.sameValue(enumHandle, vm.true)) {
              throw new Error(`${path}.${key} must be enumerable`);
            }
          } finally {
            disposeIfAlive(getHandle);
            disposeIfAlive(setHandle);
            disposeIfAlive(enumHandle);
          }

          accountBytes(
            Buffer.byteLength(key, "utf8") + 3 + (index > 0 ? 1 : 0),
          );

          const valueHandle = vm.getProp(descriptor, "value");

          try {
            result[key] = visit(valueHandle, depth + 1, `${path}.${key}`);
          } finally {
            disposeIfAlive(valueHandle);
          }
        } finally {
          disposeIfAlive(descriptor);
        }
      }

      return result;
    } finally {
      ancestors.pop();
    }
  };

  return visit(handle, 0, rootPath);
}

function dumpBoundedString(
  vm: QuickJSContext,
  handle: QuickJSHandle | undefined,
  label: string,
  maxBytes: number,
  requireString: boolean,
): string {
  if (handle === undefined) {
    if (requireString) {
      throw new Error(`${label} must be a non-empty string`);
    }

    return "";
  }

  const type = vm.typeof(handle);

  if (requireString && type !== "string") {
    throw new Error(`${label} must be a non-empty string`);
  }

  const value =
    type === "string"
      ? vm.getString(handle)
      : type === "number"
        ? String(vm.getNumber(handle))
        : type === "boolean"
          ? String(vm.sameValue(handle, vm.true))
          : type === "undefined"
            ? "undefined"
            : vm.sameValue(handle, vm.null)
              ? "null"
              : vm.getString(handle);

  if (Buffer.byteLength(value, "utf8") > maxBytes) {
    throw new Error(`${label} exceeds the ${maxBytes} byte limit`);
  }

  return value;
}

function installJsonGlobal(
  vm: QuickJSContext,
  name: string,
  value: JsonValue,
): void {
  const handle = jsonToHandle(vm, value);

  try {
    vm.setProp(vm.global, name, handle);
  } finally {
    disposeIfAlive(handle);
  }
}

interface ScheduledAgentCall {
  abort: () => void;
  reject: (error: unknown) => void;
  resolve: (value: JsonValue) => void;
  run: () => Promise<JsonValue>;
  signal: AbortSignal;
  state: "queued" | "active" | "settled";
}

class SharedWorkflowScheduler implements WorkflowExecutionScheduler {
  readonly limits: Readonly<WorkflowRuntimeLimits>;
  private readonly queue: ScheduledAgentCall[] = [];
  private activeAgents = 0;
  private agentCalls = 0;

  constructor(limits: Readonly<WorkflowRuntimeLimits>) {
    this.limits = limits;
  }

  schedule(
    run: () => Promise<JsonValue>,
    signal: AbortSignal,
  ): Promise<JsonValue> {
    this.agentCalls += 1;

    if (this.agentCalls > this.limits.maxAgentCalls) {
      return Promise.reject(
        new Error(
          `Workflow exceeded the ${this.limits.maxAgentCalls} agent-call limit`,
        ),
      );
    }

    if (signal.aborted) return Promise.reject(new Error("Workflow cancelled"));

    return new Promise((resolve, reject) => {
      const call: ScheduledAgentCall = {
        abort: () => {
          if (call.state !== "queued") return;
          call.state = "settled";
          const index = this.queue.indexOf(call);

          if (index >= 0) this.queue.splice(index, 1);
          signal.removeEventListener("abort", call.abort);
          reject(new Error("Workflow cancelled"));
          this.drain();
        },
        reject,
        resolve,
        run,
        signal,
        state: "queued",
      };

      signal.addEventListener("abort", call.abort, { once: true });
      this.queue.push(call);
      this.drain();
    });
  }

  budget(): WorkflowBudgetSnapshot {
    return {
      agentCalls: this.agentCalls,
      activeAgents: this.activeAgents,
      queuedAgents: this.queue.length,
      maxAgentCalls: this.limits.maxAgentCalls,
      maxConcurrentAgents: this.limits.maxConcurrentAgents,
      totalTokens: null,
    };
  }

  private drain(): void {
    while (
      this.activeAgents < this.limits.maxConcurrentAgents &&
      this.queue.length > 0
    ) {
      const call = this.queue.shift();

      if (call === undefined || call.state !== "queued") continue;
      call.state = "active";
      this.activeAgents += 1;
      void Promise.resolve()
        .then(call.run)
        .then(
          (value) => this.finish(call, { value }),
          (error) => this.finish(call, { error }),
        );
    }
  }

  private finish(
    call: ScheduledAgentCall,
    settlement: { value: JsonValue } | { error: unknown },
  ): void {
    if (call.state !== "active") return;
    call.state = "settled";
    call.signal.removeEventListener("abort", call.abort);
    this.activeAgents -= 1;

    if ("value" in settlement) call.resolve(settlement.value);
    else call.reject(settlement.error);
    this.drain();
  }
}

interface PendingHostCall {
  controller: AbortController;
  deferred: QuickJSDeferredPromise;
}

function createHostCallBridge(
  vm: QuickJSContext,
  runtime: QuickJSRuntime,
  limits: Readonly<WorkflowRuntimeLimits>,
  restoreInterrupt: () => void,
  enterVm: () => void,
  isTimedOut: () => boolean,
  signal: AbortSignal | undefined,
  onFatalError: (error: unknown) => void,
  isHalted: () => boolean,
): {
  isClosed(): boolean;
  rejectImmediately(message: string): QuickJSHandle;
  launch(
    resultLabel: string,
    run: (callSignal: AbortSignal) => Promise<JsonValue>,
  ): QuickJSHandle;
  close(reason?: string): void;
} {
  const pending = new Set<PendingHostCall>();
  let closed = false;

  const drainPendingJobs = (): void => {
    if (isHalted()) return;
    enterVm();
    const jobResult = runtime.executePendingJobs();

    if (jobResult.error) {
      onFatalError(
        extractVmError(vm, runtime, limits, restoreInterrupt, jobResult.error),
      );

      return;
    }

    if (!isHalted() && isTimedOut()) {
      onFatalError(
        new Error(
          isAborted(signal)
            ? "Workflow cancelled"
            : "Workflow script interrupted",
        ),
      );
    }
  };

  const finish = (
    call: PendingHostCall,
    settlement: { value: JsonValue } | { error: unknown },
  ) => {
    if (closed || isHalted() || !pending.delete(call)) return;
    enterVm();

    try {
      if ("value" in settlement) {
        const handle = jsonToHandle(vm, settlement.value);

        try {
          call.deferred.resolve(handle);
        } finally {
          disposeIfAlive(handle);
        }
      } else {
        const handle = vm.newError(errorMessage(settlement.error));

        try {
          call.deferred.reject(handle);
        } finally {
          disposeIfAlive(handle);
        }
      }
    } catch (error) {
      disposeIfAlive(call.deferred);
      onFatalError(error);

      return;
    }

    disposeIfAlive(call.deferred);

    try {
      drainPendingJobs();
    } catch (error) {
      onFatalError(error);
    }
  };

  const rejectImmediately = (message: string): QuickJSHandle => {
    const deferred = vm.newPromise();

    try {
      const promise = deferred.handle.dup();

      try {
        const error = vm.newError(message);

        try {
          deferred.reject(error);
        } finally {
          disposeIfAlive(error);
        }

        return promise;
      } catch (err) {
        disposeIfAlive(promise);
        throw err;
      }
    } finally {
      disposeIfAlive(deferred);
    }
  };

  const launch = (
    resultLabel: string,
    run: (callSignal: AbortSignal) => Promise<JsonValue>,
  ): QuickJSHandle => {
    const call: PendingHostCall = {
      controller: new AbortController(),
      deferred: vm.newPromise(),
    };

    pending.add(call);
    void run(call.controller.signal)
      .then(
        (value) => {
          assertJsonValue(value, resultLabel);
          finish(call, { value });
        },
        (error) => finish(call, { error }),
      )
      .catch((error) => {
        if (pending.has(call)) {
          finish(call, { error });
        } else {
          onFatalError(error);
        }
      });

    return call.deferred.handle;
  };

  const close = (reason?: string) => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", abort);

    for (const call of pending) {
      call.controller.abort(reason);

      if (reason !== undefined && !isHalted() && call.deferred.alive) {
        try {
          const error = vm.newError(reason);

          try {
            call.deferred.reject(error);
          } finally {
            disposeIfAlive(error);
          }
        } catch (error) {
          onFatalError(error);
        }
      }

      disposeIfAlive(call.deferred);
    }

    pending.clear();

    if (reason !== undefined && !isHalted()) {
      try {
        drainPendingJobs();
      } catch (error) {
        onFatalError(error);
      }
    }
  };

  const abort = () => {
    close("Workflow cancelled");
    onFatalError(new Error("Workflow cancelled"));
  };

  signal?.addEventListener("abort", abort, { once: true });

  if (signal?.aborted === true) abort();

  return { isClosed: () => closed, rejectImmediately, launch, close };
}

function installAgentFunction(
  vm: QuickJSContext,
  runtime: QuickJSRuntime,
  limits: Readonly<WorkflowRuntimeLimits>,
  restoreInterrupt: () => void,
  intrinsics: VmIntrinsics,
  capabilities: ExecuteWorkflowScriptArgs["capabilities"],
  scheduler: SharedWorkflowScheduler,
  enterVm: () => void,
  isTimedOut: () => boolean,
  signal: AbortSignal | undefined,
  currentPhase: () => string | null,
  onFatalError: (error: unknown) => void,
  isHalted: () => boolean,
): { close(reason?: string): void } {
  const bridge = createHostCallBridge(
    vm,
    runtime,
    limits,
    restoreInterrupt,
    enterVm,
    isTimedOut,
    signal,
    onFatalError,
    isHalted,
  );

  const fn = vm.newFunction("agent", (...handles) => {
    if (bridge.isClosed()) {
      return bridge.rejectImmediately("Workflow is no longer running");
    }

    const prompt = dumpBoundedString(
      vm,
      handles[0],
      "agent prompt",
      VALUE_LIMITS.bytes,
      false,
    );

    const parsedOptions = parseAgentOptions(
      handles[1] !== undefined && vm.typeof(handles[1]) !== "undefined"
        ? dumpBoundedJson(
            vm,
            runtime,
            limits,
            restoreInterrupt,
            intrinsics,
            handles[1],
            "agent options",
            isTimedOut,
          )
        : undefined,
    );

    const options: WorkflowAgentOptions = {
      ...parsedOptions,
      phase: parsedOptions.phase ?? currentPhase(),
    };

    return bridge.launch("agent result", (agentSignal) =>
      scheduler.schedule(
        () => capabilities.agent(prompt, options, agentSignal),
        agentSignal,
      ),
    );
  });

  try {
    vm.setProp(vm.global, "agent", fn);
  } finally {
    disposeIfAlive(fn);
  }

  return { close: bridge.close };
}

function installWorkflowFunction(
  vm: QuickJSContext,
  runtime: QuickJSRuntime,
  limits: Readonly<WorkflowRuntimeLimits>,
  restoreInterrupt: () => void,
  intrinsics: VmIntrinsics,
  capabilities: ExecuteWorkflowScriptArgs["capabilities"],
  scheduler: SharedWorkflowScheduler,
  depth: 0 | 1,
  enterVm: () => void,
  isTimedOut: () => boolean,
  signal: AbortSignal | undefined,
  onFatalError: (error: unknown) => void,
  isHalted: () => boolean,
): { close(reason?: string): void } {
  const bridge = createHostCallBridge(
    vm,
    runtime,
    limits,
    restoreInterrupt,
    enterVm,
    isTimedOut,
    signal,
    onFatalError,
    isHalted,
  );

  const fn = vm.newFunction("__omnyoWorkflow", (...handles) => {
    if (bridge.isClosed()) {
      return bridge.rejectImmediately("Workflow is no longer running");
    }

    if (depth >= 1) {
      return bridge.rejectImmediately(
        "Nested workflow depth limit exceeded: workflows may invoke one child level only",
      );
    }

    if (capabilities.workflow === undefined) {
      return bridge.rejectImmediately(
        "workflow() is unavailable: configure the workflow host capability to run nested workflows",
      );
    }

    const referenceValue =
      handles[0] !== undefined && vm.typeof(handles[0]) !== "undefined"
        ? dumpBoundedJson(
            vm,
            runtime,
            limits,
            restoreInterrupt,
            intrinsics,
            handles[0],
            "workflow reference",
            isTimedOut,
          )
        : null;

    const reference = parseWorkflowReference(referenceValue);

    const childArgs =
      handles[1] !== undefined && vm.typeof(handles[1]) !== "undefined"
        ? dumpBoundedJson(
            vm,
            runtime,
            limits,
            restoreInterrupt,
            intrinsics,
            handles[1],
            "workflow args",
            isTimedOut,
          )
        : null;

    return bridge.launch("nested workflow result", (callSignal) =>
      Promise.resolve().then(() =>
        capabilities.workflow!(reference, childArgs, {
          signal: callSignal,
          limits,
          scheduler,
          depth: 1,
        }),
      ),
    );
  });

  try {
    vm.setProp(vm.global, "__omnyoWorkflow", fn);
  } finally {
    disposeIfAlive(fn);
  }

  return { close: bridge.close };
}

function installHostVoidFunction(
  vm: QuickJSContext,
  name: string,
  invoke: (args: readonly QuickJSHandle[]) => void,
): void {
  const fn = vm.newFunction(name, (...handles) => {
    invoke(handles);

    return vm.undefined;
  });

  try {
    vm.setProp(vm.global, name, fn);
  } finally {
    disposeIfAlive(fn);
  }
}

const HARDENING_SOURCE = `
(() => {
  const forbidden = (name) => () => { throw new Error(name + " is unavailable in workflows"); };
  const blockedConstructor = forbidden("dynamic code generation");
  const constructors = [
    (() => {}).constructor,
    (async () => {}).constructor,
    (function* () {}).constructor,
    (async function* () {}).constructor,
  ];
  for (const constructor of constructors) {
    Object.defineProperty(constructor.prototype, "constructor", {
      value: blockedConstructor,
      configurable: false,
      writable: false,
    });
  }
  Object.defineProperty(globalThis, "eval", { value: undefined, configurable: false, writable: false });
  Object.defineProperty(globalThis, "Function", { value: undefined, configurable: false, writable: false });
  Object.defineProperty(Math, "random", { value: forbidden("Math.random"), configurable: false, writable: false });
  Object.defineProperty(globalThis, "Date", { value: undefined, configurable: false, writable: false });
  Object.freeze(Math);
  Object.freeze(JSON);
})();
`;

const DSL_SOURCE = `
(() => {
  const readBudget = globalThis.__omnyoWorkflowBudget;
  const callWorkflow = globalThis.__omnyoWorkflow;
  const reportFatal = globalThis.__omnyoReportFatal;
  delete globalThis.__omnyoWorkflowBudget;
  delete globalThis.__omnyoWorkflow;
  delete globalThis.__omnyoReportFatal;
  const origThen = Promise.prototype.then;
  const wrapReaction = (fn) =>
    typeof fn === "function"
      ? function (...reactionArgs) {
          try {
            return fn.apply(this, reactionArgs);
          } catch (error) {
            if (error instanceof InternalError) {
              reportFatal(error);
            }
            throw error;
          }
        }
      : fn;
  Object.defineProperty(Promise.prototype, "then", {
    value: function then(onFulfilled, onRejected) {
      return origThen.call(
        this,
        wrapReaction(onFulfilled),
        wrapReaction(onRejected),
      );
    },
    configurable: true,
    writable: true,
  });
  const maximumCollectionSize = 4096;
  const validateWorkflowReference = (reference) => {
    if (typeof reference === "string") {
      if (reference.length === 0) throw new TypeError("workflow nameOrRef string must not be empty");
      return;
    }
    if (reference === null || typeof reference !== "object" || Array.isArray(reference)) {
      throw new TypeError("workflow nameOrRef must be a non-empty string or a reference object");
    }
    const prototype = Object.getPrototypeOf(reference);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("workflow reference must be a plain JSON object");
    }
    if (Object.getOwnPropertySymbols(reference).length !== 0) {
      throw new TypeError("workflow reference must not contain symbol properties");
    }
    const keys = Object.getOwnPropertyNames(reference);
    if (keys.length !== 1 || !["name", "script", "scriptPath"].includes(keys[0])) {
      throw new TypeError("workflow reference must contain exactly one of name, script, or scriptPath");
    }
    const descriptor = Object.getOwnPropertyDescriptor(reference, keys[0]);
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      throw new TypeError("workflow reference must contain an enumerable data property");
    }
    if (typeof descriptor.value !== "string" || descriptor.value.length === 0) {
      throw new TypeError("workflow reference " + keys[0] + " must be a non-empty string");
    }
  };
  const workflow = function(nameOrRef, ...childArgs) {
    validateWorkflowReference(nameOrRef);
    return childArgs.length === 0
      ? callWorkflow(nameOrRef)
      : callWorkflow(nameOrRef, childArgs[0]);
  };
  const parallel = async (tasks) => {
    if (!Array.isArray(tasks)) throw new TypeError("parallel thunks must be an array");
    if (tasks.length > maximumCollectionSize) throw new RangeError("parallel cannot exceed 4096 entries");
    for (let index = 0; index < tasks.length; index += 1) {
      if (!(index in tasks)) throw new TypeError("parallel thunks cannot be sparse");
      if (typeof tasks[index] !== "function") throw new TypeError("parallel entries must be functions");
    }
    return Promise.all(tasks.map(async (task) => {
      try { return await task(); }
      catch { return null; }
    }));
  };
  const pipeline = async (items, ...stages) => {
    if (!Array.isArray(items)) throw new TypeError("pipeline items must be an array");
    if (items.length > maximumCollectionSize) throw new RangeError("pipeline cannot exceed 4096 items");
    if (stages.length > maximumCollectionSize) throw new RangeError("pipeline cannot exceed 4096 stages");
    for (let index = 0; index < items.length; index += 1) {
      if (!(index in items)) throw new TypeError("pipeline items cannot be sparse");
    }
    for (const stage of stages) {
      if (typeof stage !== "function") throw new TypeError("pipeline stages must be functions");
    }
    return Promise.all(items.map(async (original, index) => {
      let current = original;
      for (const stage of stages) {
        if (current === null) return null;
        try { current = await stage(current, original, index); }
        catch { return null; }
      }
      return current;
    }));
  };
  const budget = () => Object.freeze(readBudget());
  Object.defineProperties(globalThis, {
    parallel: { value: Object.freeze(parallel), configurable: false, writable: false },
    pipeline: { value: Object.freeze(pipeline), configurable: false, writable: false },
    budget: { value: Object.freeze(budget), configurable: false, writable: false },
    workflow: { value: Object.freeze(workflow), configurable: false, writable: false },
  });
})();
`;

export async function executeWorkflowScript({
  args,
  body,
  capabilities,
  limits: limitOverrides,
  signal,
  depth = 0,
  scheduler: providedScheduler,
}: ExecuteWorkflowScriptArgs): Promise<JsonValue> {
  assertJsonValue(args, "args");

  if (depth !== 0 && depth !== 1) {
    throw new Error("Workflow depth must be 0 or 1");
  }

  if (
    providedScheduler !== undefined &&
    !(providedScheduler instanceof SharedWorkflowScheduler)
  ) {
    throw new Error(
      "Workflow scheduler must be the scheduler supplied by a nested workflow context",
    );
  }

  const scheduler =
    providedScheduler ??
    new SharedWorkflowScheduler(Object.freeze(normalizeLimits(limitOverrides)));

  const limits = scheduler.limits;

  if (providedScheduler !== undefined && limitOverrides !== undefined) {
    const requestedLimits = normalizeLimits(limitOverrides);

    if (
      requestedLimits.memoryLimitBytes !== limits.memoryLimitBytes ||
      requestedLimits.maxStackBytes !== limits.maxStackBytes ||
      requestedLimits.synchronousDeadlineMs !== limits.synchronousDeadlineMs ||
      requestedLimits.maxAgentCalls !== limits.maxAgentCalls ||
      requestedLimits.maxConcurrentAgents !== limits.maxConcurrentAgents
    ) {
      throw new Error(
        "Nested workflow limits must match the shared workflow scheduler",
      );
    }
  }

  if (isAborted(signal)) throw new Error("Workflow cancelled");
  const managedModule = await acquireQuickJsModule();
  const runtime = managedModule.module.newRuntime();
  runtime.setMemoryLimit(limits.memoryLimitBytes);
  runtime.setMaxStackSize(limits.maxStackBytes);
  let deadline = Number.POSITIVE_INFINITY;

  const isTimedOut = () => signal?.aborted === true || Date.now() > deadline;

  const restoreInterrupt = () => {
    runtime.setInterruptHandler(isTimedOut);
  };

  const enterVm = () => {
    deadline = Date.now() + limits.synchronousDeadlineMs;
  };

  restoreInterrupt();
  const vm = runtime.newContext();
  const intrinsics = captureIntrinsics(vm);
  let agentBridge: { close(reason?: string): void } | undefined;
  let workflowBridge: { close(reason?: string): void } | undefined;
  let currentPhase: string | null = null;
  let executionPhase: "running" | "halted" | "disposing" = "running";
  let runtimeUnsafeToFree = false;

  const settlementBox: {
    current: { ok: boolean; handle: QuickJSHandle } | null;
  } = { current: null };

  let rejectFatal!: (error: unknown) => void;

  const fatalPromise = new Promise<never>((_resolve, reject) => {
    rejectFatal = reject;
  });

  fatalPromise.catch(() => {});

  const failRuntime = (error: unknown): void => {
    if (isRuntimeUnsafeToFreeError(error) || isTimedOut()) {
      runtimeUnsafeToFree = true;
    }

    if (executionPhase !== "running") return;
    executionPhase = "halted";
    workflowBridge?.close();
    agentBridge?.close();
    rejectFatal(error);
  };

  const unwrapVm = (
    result: DisposableResult<QuickJSHandle, QuickJSHandle>,
  ): QuickJSHandle => {
    if (result.error) {
      const error = extractVmError(
        vm,
        runtime,
        limits,
        restoreInterrupt,
        result.error,
      );

      if (isRuntimeUnsafeToFreeError(error) || isTimedOut()) {
        runtimeUnsafeToFree = true;
      }

      throw error;
    }

    return result.value;
  };

  try {
    installJsonGlobal(vm, "args", args);

    const reportFatalFunction = vm.newFunction(
      "__omnyoReportFatal",
      (errorHandle) => {
        const error =
          errorHandle !== undefined
            ? extractVmError(
                vm,
                runtime,
                limits,
                restoreInterrupt,
                errorHandle.dup(),
              )
            : new Error("Workflow runtime error");

        failRuntime(error);

        return vm.undefined;
      },
    );

    try {
      vm.setProp(vm.global, "__omnyoReportFatal", reportFatalFunction);
    } finally {
      disposeIfAlive(reportFatalFunction);
    }

    agentBridge = installAgentFunction(
      vm,
      runtime,
      limits,
      restoreInterrupt,
      intrinsics,
      capabilities,
      scheduler,
      enterVm,
      isTimedOut,
      signal,
      () => currentPhase,
      failRuntime,
      () => executionPhase !== "running",
    );

    const budgetFunction = vm.newFunction("__omnyoWorkflowBudget", () =>
      jsonToHandle(vm, scheduler.budget()),
    );

    try {
      vm.setProp(vm.global, "__omnyoWorkflowBudget", budgetFunction);
    } finally {
      disposeIfAlive(budgetFunction);
    }

    workflowBridge = installWorkflowFunction(
      vm,
      runtime,
      limits,
      restoreInterrupt,
      intrinsics,
      capabilities,
      scheduler,
      depth,
      enterVm,
      isTimedOut,
      signal,
      failRuntime,
      () => executionPhase !== "running",
    );
    installHostVoidFunction(vm, "log", (handles) => {
      capabilities.log(
        dumpBoundedString(
          vm,
          handles[0],
          "log message",
          VALUE_LIMITS.bytes,
          false,
        ),
      );
    });
    installHostVoidFunction(vm, "phase", (handles) => {
      const value = dumpBoundedString(
        vm,
        handles[0],
        "phase title",
        MAX_PHASE_BYTES,
        true,
      );

      if (value.trim() === "") {
        throw new Error("phase title must be a non-empty string");
      }

      currentPhase = value;
      capabilities.phase(value);
    });

    enterVm();
    disposeIfAlive(unwrapVm(vm.evalCode(DSL_SOURCE)));
    enterVm();
    disposeIfAlive(unwrapVm(vm.evalCode(HARDENING_SOURCE)));
    enterVm();
    const promise = unwrapVm(vm.evalCode(`(async () => {\n${body}\n})()`));

    try {
      const resolvedPromise = callIntrinsic(
        vm,
        runtime,
        limits,
        restoreInterrupt,
        intrinsics.promiseResolve,
        intrinsics.promiseCtor,
        promise,
      );

      let settleNative!: (result: {
        ok: boolean;
        handle: QuickJSHandle;
      }) => void;

      const nativeSettlement = new Promise<{
        ok: boolean;
        handle: QuickJSHandle;
      }>((resolve) => {
        settleNative = resolve;
      });

      try {
        const onResolve = vm.newFunction("resolve", (value) => {
          if (executionPhase === "disposing") return;
          const dup = value ? value.dup() : vm.undefined;
          const result = { ok: true, handle: dup };
          settlementBox.current = result;
          settleNative(result);
        });

        const onReject = vm.newFunction("reject", (error) => {
          if (executionPhase === "disposing") return;
          const dup = error ? error.dup() : vm.undefined;
          const result = { ok: false, handle: dup };
          settlementBox.current = result;
          settleNative(result);
        });

        try {
          const chained = callIntrinsic(
            vm,
            runtime,
            limits,
            restoreInterrupt,
            intrinsics.promiseThen,
            resolvedPromise,
            onResolve,
            onReject,
          );

          disposeIfAlive(chained);
        } finally {
          disposeIfAlive(onResolve);
          disposeIfAlive(onReject);
        }
      } finally {
        disposeIfAlive(resolvedPromise);
      }

      enterVm();
      const initialJobs = runtime.executePendingJobs();

      if (initialJobs.error) {
        const error = extractVmError(
          vm,
          runtime,
          limits,
          restoreInterrupt,
          initialJobs.error,
        );

        if (isRuntimeUnsafeToFreeError(error) || isTimedOut()) {
          runtimeUnsafeToFree = true;
        }

        throw error;
      }

      if (executionPhase === "running" && isTimedOut()) {
        runtimeUnsafeToFree = true;
        throw new Error(
          isAborted(signal)
            ? "Workflow cancelled"
            : "Workflow script interrupted",
        );
      }

      const settled = await Promise.race([nativeSettlement, fatalPromise]);
      settlementBox.current = null;

      if (!settled.ok) {
        const error = extractVmError(
          vm,
          runtime,
          limits,
          restoreInterrupt,
          settled.handle,
        );

        if (isRuntimeUnsafeToFreeError(error) || isTimedOut()) {
          runtimeUnsafeToFree = true;
        }

        throw error;
      }

      const value = settled.handle;

      try {
        enterVm();

        return dumpBoundedJson(
          vm,
          runtime,
          limits,
          restoreInterrupt,
          intrinsics,
          value,
          "workflow result",
          isTimedOut,
        );
      } finally {
        disposeIfAlive(value);
      }
    } finally {
      disposeIfAlive(promise);
    }
  } catch (error) {
    if (isRuntimeUnsafeToFreeError(error) || isTimedOut()) {
      runtimeUnsafeToFree = true;
    }

    if (isAborted(signal)) {
      throw new Error("Workflow cancelled");
    }

    throw error;
  } finally {
    executionPhase = "disposing";
    runtime.setMemoryLimit(-1);
    runtime.removeInterruptHandler();
    workflowBridge?.close();
    agentBridge?.close();
    disposeIfAlive(settlementBox.current?.handle);
    settlementBox.current = null;
    intrinsics.dispose();
    vm.dispose();

    if (runtimeUnsafeToFree) {
      retireQuickJsModule(managedModule);
    } else {
      try {
        runtime.dispose();
      } catch {
        retireQuickJsModule(managedModule);
      }
    }
  }
}
