import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDiagnosticsController, type SampleReason } from "../lib/list-diagnostics.ts";
import { gate, paused } from "./gates.ts";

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

  it("flushes unmount sample after an in-flight upload finishes", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const entered = gate();
    const release = gate();
    const captured: SampleReason[] = [];
    let uploads = 0;
    let firstUpload: Promise<void> | null = null;

    const controller = createDiagnosticsController<string>({
      sampleIntervalMs: 0,
      sendIntervalMs: 5,
      now: () => 100,
      captureSample: (reason) => {
        captured.push(reason);

        return true;
      },
      upload: () => {
        uploads += 1;

        if (uploads === 1) {
          const run = (async () => {
            entered.release();
            await release.promise;
          })();

          firstUpload = run;

          return run;
        }

        return Promise.resolve();
      },
      warn: () => {},
    });

    controller.queue("hover", "row-1");
    t.mock.timers.tick(0);
    t.mock.timers.tick(5);
    assert.ok(firstUpload !== null);
    await paused(entered.promise, firstUpload);

    controller.unmount("row-1");
    assert.deepEqual(captured, ["hover", "unmount"]);
    assert.equal(uploads, 1);

    release.release();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(uploads, 2);
    assert.deepEqual(controller.inspect(), { sampler: "closed", uploader: "closed" });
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
    t.mock.timers.tick(1);
    t.mock.timers.tick(10);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(warnings, 1);
    assert.equal(uploads, 1);
    t.mock.timers.tick(10);
    assert.equal(uploads, 2);
    await new Promise((resolve) => setImmediate(resolve));
    controller.unmount(null);
    await new Promise((resolve) => setImmediate(resolve));
  });
});
