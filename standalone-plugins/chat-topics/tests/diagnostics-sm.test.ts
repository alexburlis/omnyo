import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDiagnosticsController, type SampleReason } from "../lib/list-diagnostics.ts";
import { gatedResult } from "./gates.ts";

describe("SamplerState + UploaderState (SM-104)", () => {
  it("flushes unmount sample cleanly even inside sendIntervalMs", async () => {
    const captured: SampleReason[] = [];
    let uploads = 0;

    const controller = createDiagnosticsController<string>({
      sampleIntervalMs: 1000,
      sendIntervalMs: 5000,
      now: () => 100,
      captureSample: (reason) => {
        captured.push(reason);

        return true;
      },
      upload: async () => {
        uploads += 1;
      },
      warn: () => {},
    });

    controller.queue("hover", "row-1");
    controller.queue("scroll", "row-1");
    assert.equal(controller.inspect().sampler, "scheduled");

    controller.unmount("row-1");
    assert.deepEqual(captured, ["unmount"]);
    assert.equal(uploads, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(controller.inspect(), { sampler: "closed", uploader: "closed" });
  });

  for (const failFirst of [false, true]) {
    it(
      "flushes unmount sample after an in-flight upload " + (failFirst ? "fails" : "finishes"),
      async (t) => {
        t.mock.timers.enable({ apis: ["setTimeout"] });
        const first = gatedResult(undefined);
        const captured: SampleReason[] = [];
        let uploads = 0;
        let warnings = 0;

        const controller = createDiagnosticsController<string>({
          sampleIntervalMs: 0,
          sendIntervalMs: 5,
          now: () => 100,
          captureSample: (reason) => {
            captured.push(reason);

            return true;
          },
          upload: async () => {
            uploads += 1;

            if (uploads === 1) {
              await first.run();

              if (failFirst) throw new Error("offline");
            }
          },
          warn: () => {
            warnings += 1;
          },
        });

        controller.queue("hover", "row-1");
        t.mock.timers.tick(0);
        assert.equal(controller.inspect().uploader, "scheduled");
        t.mock.timers.tick(5);
        await first.paused();
        controller.unmount("row-1");
        assert.deepEqual(captured, ["hover", "unmount"]);
        assert.equal(uploads, 1);
        first.release();
        await new Promise((resolve) => setImmediate(resolve));
        t.mock.timers.tick(100);
        assert.equal(warnings, Number(failFirst));
        assert.equal(uploads, 2);
        assert.deepEqual(controller.inspect(), { sampler: "closed", uploader: "closed" });
      },
    );
  }

  it("flushes a scheduled trace when hidden at teardown, but skips empty sessions", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });

    for (const queued of [true, false]) {
      let uploads = 0;

      const controller = createDiagnosticsController<string>({
        sampleIntervalMs: 0,
        sendIntervalMs: 10,
        captureSample: (reason) => reason !== "unmount",
        upload: async () => {
          uploads += 1;
        },
        warn: () => {},
      });

      if (queued) controller.queue("hover", null);
      t.mock.timers.tick(0);
      controller.unmount(null);
      await Promise.resolve();
      t.mock.timers.tick(100);
      assert.equal(uploads, Number(queued));
      assert.deepEqual(controller.inspect(), { sampler: "closed", uploader: "closed" });
    }
  });

  it("schedules a retry when an upload fails while mounted", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let uploads = 0;
    let warnings = 0;

    const controller = createDiagnosticsController<string>({
      sampleIntervalMs: 0,
      sendIntervalMs: 10,
      captureSample: () => true,
      upload: async () => {
        uploads += 1;

        if (uploads === 1) throw new Error("offline");
      },
      warn: () => {
        warnings += 1;
      },
    });

    controller.queue("mutation", null);
    t.mock.timers.tick(0);
    t.mock.timers.tick(10);
    await Promise.resolve();
    assert.equal(warnings, 1);
    assert.equal(uploads, 1);
    assert.equal(controller.inspect().uploader, "scheduled");
    t.mock.timers.tick(9);
    assert.equal(uploads, 1);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(controller.inspect().uploader, "clean");
    t.mock.timers.tick(100);
    assert.equal(uploads, 2);
    controller.unmount(null);
    await new Promise((resolve) => setImmediate(resolve));
  });
});
