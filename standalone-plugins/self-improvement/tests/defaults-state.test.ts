import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config, Target } from "../contract";
import {
  initialDefaultsState,
  initialFormState,
  loadDefaults,
  submitDefaultsForm,
  transitionDefaults,
  transitionForm,
  type DefaultsEvent,
  type DefaultsState,
  type FormEvent,
  type FormState,
} from "../defaults-state";

const sampleTargets: Target[] = [
  { id: "env-1", projectId: "proj-1", path: "/tmp/repo-a", name: "Repo A" },
  { id: "env-2", projectId: "proj-2", path: "/tmp/repo-b", name: "Repo B" },
];

const configA: Config = {
  environmentId: "env-1",
  providerId: "openai",
  model: "gpt-5",
  reasoningLevel: "medium",
};

const configB: Config = {
  environmentId: "env-2",
  providerId: "anthropic",
  model: "claude-sonnet-4",
  reasoningLevel: "high",
};

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: Error) => void;

  const promise = new Promise<Value>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

test("DefaultsState transitions from idle to loading to loaded and resets to idle on deactivate", () => {
  let state: DefaultsState = initialDefaultsState(false);
  assert.deepEqual(state, { kind: "idle" });

  state = transitionDefaults(state, { type: "LOAD" });
  assert.deepEqual(state, { kind: "loading" });

  state = transitionDefaults(state, {
    type: "LOAD_OK",
    config: configA,
    targets: sampleTargets,
  });
  assert.deepEqual(state, { kind: "loaded", config: configA, targets: sampleTargets });

  state = transitionDefaults(state, { type: "DEACTIVATE" });
  assert.deepEqual(state, { kind: "idle" });
});

test("A failed defaults read leaves ready folders available for an explicit choice", async () => {
  let state: DefaultsState = initialDefaultsState(true);
  assert.deepEqual(state, { kind: "loading" });

  const dispatch = (event: DefaultsEvent) => {
    state = transitionDefaults(state, event);
  };

  await loadDefaults(
    async () => configA,
    async () => sampleTargets,
    () => true,
    dispatch,
  );
  assert.deepEqual(state, { kind: "loaded", config: configA, targets: sampleTargets });

  await loadDefaults(
    async () => {
      throw new Error("rpc unavailable");
    },
    async () => sampleTargets,
    () => true,
    dispatch,
  );

  assert.deepEqual(state, {
    kind: "loaded",
    config: null,
    targets: sampleTargets,
    warning: "Saved defaults unavailable.",
  });

  await loadDefaults(
    async () => configA,
    async () => {
      throw new Error("offline");
    },
    () => true,
    dispatch,
  );
  assert.deepEqual(state, { kind: "failed", error: "Couldn’t load chat folders." });
});

test("DefaultsState ignores stale completions after deactivation cleanup", async () => {
  let state: DefaultsState = initialDefaultsState(true);
  let current = true;

  const pendingConfig = deferred<Config | null>();
  const pendingTargets = deferred<Target[]>();

  const dispatch = (event: DefaultsEvent) => {
    state = transitionDefaults(state, event);
  };

  const loading = loadDefaults(
    () => pendingConfig.promise,
    () => pendingTargets.promise,
    () => current,
    dispatch,
  );

  current = false;
  dispatch({ type: "DEACTIVATE" });
  assert.deepEqual(state, { kind: "idle" });

  pendingConfig.resolve(configA);
  pendingTargets.resolve(sampleTargets);
  await loading;

  assert.deepEqual(state, { kind: "idle" });

  const lateIgnored = transitionDefaults(state, {
    type: "LOAD_OK",
    config: configA,
    targets: sampleTargets,
  });

  assert.deepEqual(lateIgnored, { kind: "idle" });
});

test("DefaultsForm edit-during-save invalidates in-flight save so old RPC cannot show saved", async () => {
  let state: FormState = initialFormState(configA);
  const saveCall = deferred<Config>();

  const dispatch = (event: FormEvent) => {
    state = transitionForm(state, event);
  };

  const saving = submitDefaultsForm(
    () => saveCall.promise,
    state.config,
    1,
    () => true,
    dispatch,
  );

  assert.deepEqual(state, { config: configA, status: { kind: "saving", requestId: 1 } });

  dispatch({ type: "EDIT", config: configB });
  assert.deepEqual(state, { config: configB, status: { kind: "idle" } });

  saveCall.resolve(configA);
  await saving;

  assert.deepEqual(state, { config: configB, status: { kind: "idle" } });
});

test("DefaultsForm rejects double-submit while saving and ignores stale failure after re-submit", () => {
  let state: FormState = initialFormState(configA);

  state = transitionForm(state, { type: "SUBMIT", requestId: 1 });
  assert.deepEqual(state, { config: configA, status: { kind: "saving", requestId: 1 } });

  state = transitionForm(state, { type: "SUBMIT", requestId: 2 });
  assert.deepEqual(state, { config: configA, status: { kind: "saving", requestId: 1 } });

  state = transitionForm(state, { type: "EDIT", config: configB });
  state = transitionForm(state, { type: "SUBMIT", requestId: 3 });
  assert.deepEqual(state, { config: configB, status: { kind: "saving", requestId: 3 } });

  state = transitionForm(state, {
    type: "SAVE_ERR",
    requestId: 1,
    message: "Could not save defaults. Try again.",
  });
  assert.deepEqual(state, { config: configB, status: { kind: "saving", requestId: 3 } });

  state = transitionForm(state, { type: "SAVE_OK", requestId: 3 });
  assert.deepEqual(state, { config: configB, status: { kind: "saved" } });
});

test("DefaultsForm ignores submit when model is empty", () => {
  const emptyModel: Config = { ...configA, model: "" };
  const initial = initialFormState(emptyModel);
  const next = transitionForm(initial, { type: "SUBMIT", requestId: 1 });

  assert.equal(next, initial);
  assert.deepEqual(next.status, { kind: "idle" });
});

test("DefaultsForm unmount safety skips dispatching SAVE_OK or SAVE_ERR after unmount", async () => {
  const dispatched: FormEvent[] = [];
  let mounted = true;
  const firstSave = deferred<Config>();

  const firstRun = submitDefaultsForm(
    () => firstSave.promise,
    configA,
    1,
    () => mounted,
    (event) => {
      dispatched.push(event);
    },
  );

  mounted = false;
  firstSave.resolve(configA);
  await firstRun;

  assert.deepEqual(dispatched, [{ type: "SUBMIT", requestId: 1 }]);

  const secondSave = deferred<Config>();

  const secondRun = submitDefaultsForm(
    () => secondSave.promise,
    configB,
    2,
    () => mounted,
    (event) => {
      dispatched.push(event);
    },
  );

  secondSave.reject(new Error("network down"));
  await secondRun;

  assert.deepEqual(dispatched, [
    { type: "SUBMIT", requestId: 1 },
    { type: "SUBMIT", requestId: 2 },
  ]);
});
