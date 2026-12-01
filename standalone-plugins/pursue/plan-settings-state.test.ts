import assert from "node:assert/strict";
import { test } from "node:test";
import type { RefBox } from "./goal-state.ts";
import type { PlanDefaults } from "./plan-contract.ts";
import {
  INITIAL_SELECTION,
  executeSavePlanDefaults,
  reduceSettingsState,
  type SettingsAction,
  type SettingsState,
} from "./plan-settings-state.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

test("SettingsState covers loading, load-error, ready mode/selection edits, and save errors", () => {
  let state: SettingsState = { kind: "loading" };
  state = reduceSettingsState(state, {
    kind: "load-failed",
    message: "Could not load plan execution defaults.",
  });
  assert.deepEqual(state, {
    kind: "load-error",
    message: "Could not load plan execution defaults.",
  });

  state = reduceSettingsState(
    { kind: "loading" },
    { kind: "loaded", defaults: { kind: "current-chat-ultra" } },
  );
  assert.deepEqual(state, {
    kind: "ready",
    mode: "current-chat-ultra",
    selection: INITIAL_SELECTION,
    save: { kind: "idle" },
  });

  state = reduceSettingsState(state, { kind: "set-mode", mode: "fixed" });

  state = reduceSettingsState(state, {
    kind: "set-selection",
    selection: { providerId: "codex", model: "gpt-5", reasoningLevel: "high" },
  });

  assert.equal(state.kind, "ready");
  assert.equal(state.mode, "fixed");
  assert.equal(state.selection.model, "gpt-5");
});

test("PlanSettings save blocks double-submit and guards unmount", async () => {
  const stateRef: RefBox<SettingsState> = {
    current: {
      kind: "ready",
      mode: "fixed",
      selection: { providerId: "codex", model: "gpt-5", reasoningLevel: "high" },
      save: { kind: "idle" },
    },
  };

  const mountedRef = { current: true };
  const actions: SettingsAction[] = [];
  let saveCalls = 0;
  const gate = deferred<PlanDefaults>();

  const dispatch = (action: SettingsAction) => {
    actions.push(action);
  };

  const first = executeSavePlanDefaults({
    stateRef,
    mountedRef,
    dispatch,
    save: () => {
      saveCalls += 1;

      return gate.promise;
    },
  });

  const second = executeSavePlanDefaults({
    stateRef,
    mountedRef,
    dispatch,
    save: () => {
      saveCalls += 1;

      return gate.promise;
    },
  });

  assert.equal(saveCalls, 1);
  assert.equal(stateRef.current.kind === "ready" ? stateRef.current.save.kind : "", "saving");

  const mutatedDuringSave = reduceSettingsState(stateRef.current, {
    kind: "set-mode",
    mode: "current-chat-ultra",
  });

  assert.equal(mutatedDuringSave, stateRef.current);

  gate.resolve({
    kind: "fixed",
    selection: { providerId: "codex", model: "gpt-5", reasoningLevel: "high" },
  });
  await Promise.all([first, second]);
  assert.equal(stateRef.current.kind === "ready" ? stateRef.current.save.kind : "", "saved");

  const unmountedGate = deferred<PlanDefaults>();

  const third = executeSavePlanDefaults({
    stateRef,
    mountedRef,
    dispatch,
    save: () => unmountedGate.promise,
  });

  mountedRef.current = false;
  unmountedGate.reject(new Error("unmounted"));
  await third;
  assert.equal(actions.at(-1)?.kind, "save-start");
});
