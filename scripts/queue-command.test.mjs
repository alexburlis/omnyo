import assert from "node:assert/strict";
import test from "node:test";
import { groupAlive, runQueueCommand } from "./lib/queue-command.mjs";

for (const reason of [undefined, Object.freeze(new Error("cancelled"))]) {
  test(
    "preserves " +
      (reason ? "a frozen reason" : "AbortError") +
      " after command cleanup",
    {
      timeout: 10_000,
    },
    async () => {
      const controller = new AbortController();
      let pid;

      const run = runQueueCommand(
        process.execPath,
        ["-e", "setTimeout(() => {}, 5000)"],
        {
          cwd: process.cwd(),
          signal: controller.signal,
          timeoutMs: 3000,
          register(child) {
            pid = child;
            controller.abort(reason);
          },
        },
      );

      await assert.rejects(run, (error) => error === controller.signal.reason);
      assert.ok(pid);

      if (!reason) assert.equal(controller.signal.reason.name, "AbortError");

      if (process.platform !== "win32") assert.equal(groupAlive(pid), false);
    },
  );
}
