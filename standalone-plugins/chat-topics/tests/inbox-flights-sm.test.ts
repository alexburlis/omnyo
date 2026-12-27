import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createInboxFlights,
  deriveActiveOverlay,
  transitionToast,
  type InboxOutcome,
  type ToastState,
} from "../lib/inbox-store.ts";
import { gate, paused } from "./gates.ts";

const DONE: InboxOutcome = { kind: "done", moveId: "move-1", entry: null };

describe("createInboxFlights state machine", () => {
  it("cleans up flight and notifies idle when run rejects", async () => {
    const idle: string[] = [];
    const flights = createInboxFlights((threadId) => idle.push(threadId));
    const entered = gate();
    const release = gate();

    const op = flights.start(
      "a",
      async () => {
        entered.release();
        await release.promise;
        throw new Error("network down");
      },
      false,
    );

    await paused(entered.promise, op);
    assert.equal(flights.has("a"), true);
    assert.deepEqual([...flights.snapshot()], ["a"]);
    release.release();
    await assert.rejects(op, { message: "network down" });

    assert.equal(flights.has("a"), false);
    assert.deepEqual([...flights.snapshot()], []);
    assert.deepEqual(idle, ["a"]);
  });

  it("emits snapshot changes on add and settle without duplicate notifications while chained", async () => {
    const flights = createInboxFlights();
    let notifications = 0;

    const unsubscribe = flights.subscribe(() => {
      notifications += 1;
    });

    const first = gate();
    const second = gate();
    const p1 = flights.start("a", () => first.promise.then(() => DONE), false);
    const snap1 = flights.snapshot();
    assert.equal(notifications, 1);
    assert.deepEqual([...snap1], ["a"]);

    const p2 = flights.start("a", () => second.promise.then(() => DONE), true);
    assert.equal(flights.snapshot(), snap1);
    assert.equal(notifications, 1);

    first.release();
    await p1;
    assert.equal(flights.has("a"), true);
    assert.equal(notifications, 1);

    second.release();
    await p2;
    assert.equal(flights.has("a"), false);
    assert.deepEqual([...flights.snapshot()], []);
    assert.equal(notifications, 2);
    unsubscribe();
  });

  it("drops chained command cleanly when preceding flight rejects", async () => {
    const flights = createInboxFlights();
    let chainedRan = false;
    const first = flights.start("a", () => Promise.reject(new Error("boom")), false);

    const second = flights.start(
      "a",
      () => {
        chainedRan = true;

        return Promise.resolve(DONE);
      },
      true,
    );

    await assert.rejects(first, { message: "boom" });
    assert.equal(await second, null);
    assert.equal(chainedRan, false);
    assert.equal(flights.has("a"), false);
  });
});

describe("ToastState and activeOverlay derivation", () => {
  it("transitions toast undoable -> confirmed and guards CLEAR_IF by toast id", () => {
    const id1 = Symbol("toast-1");
    const id2 = Symbol("toast-2");
    const move = Promise.resolve(DONE);

    let state: ToastState = { kind: "none" };
    state = transitionToast(state, {
      type: "SHOW",
      toast: { kind: "undoable", id: id1, move, restore: null, text: "Archived" },
    });
    assert.equal(state.kind, "undoable");

    state = transitionToast(state, { type: "CLEAR_IF", id: id2 });
    assert.equal(state.kind, "undoable");

    state = transitionToast(state, { type: "DOWNGRADE_TO_CONFIRMED", id: id1 });
    assert.deepEqual(state, { kind: "confirmed", id: id1, text: "Archived" });

    state = transitionToast(state, { type: "CLEAR_IF", id: id1 });
    assert.deepEqual(state, { kind: "none" });
  });

  it("derives activeOverlay from cursorKey without cursor-sync effect", () => {
    const choose = { kind: "choose" as const, key: "inbox:a", latch: "old", items: [] };
    const bulk = { kind: "bulk" as const, entries: [] };
    const stop = { kind: "stop" as const, key: "inbox:a", latch: "old" };

    assert.equal(deriveActiveOverlay(stop, "inbox:a", { latch: "new" }, true), null);
    assert.equal(deriveActiveOverlay(choose, "inbox:a", { latch: "new" }, true), null);
    assert.equal(deriveActiveOverlay(bulk, "inbox:a", undefined, false), null);

    assert.equal(deriveActiveOverlay(choose, "inbox:a", { latch: "old" }, true), choose);
    assert.equal(deriveActiveOverlay(choose, "inbox:b", { latch: "old" }, true), null);
    assert.equal(deriveActiveOverlay(choose, null, { latch: "old" }, true), null);
    assert.equal(deriveActiveOverlay(bulk, "inbox:b", { latch: "old" }, true), bulk);
  });
});
