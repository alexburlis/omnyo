import { createConnection } from "node:net";
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { readJavaScriptPlan } from "@omnyo/host-daemon-contract/preview-javascript";
import { createPlaygroundAnalysis } from "./playground-analysis.js";

function build(pipe: string, data: unknown) {
  return new Promise<string>((resolve, reject) => {
    const client = createConnection(pipe, () =>
      client.end(JSON.stringify(data)),
    );

    let ack = "";
    client.on("data", (chunk) => {
      ack += chunk;
    });
    client.once("close", () => resolve(ack));
    client.once("error", reject);
  });
}

it("isolates build batches, ignores supplied instructions and replaces stale analysis", async () => {
  const analysis = await createPlaygroundAnalysis();
  const first = Buffer.from('import "./initial.js"; location.href;');
  const next = Buffer.from('import("./changed.js");');

  try {
    expect(
      await build(analysis.pipe, [
        first.toString(),
        { operations: [] },
        "invalid javascript!",
      ]),
    ).toBe("ok");
    const encoded = analysis.lookup(first);

    if (!encoded) throw new Error("Missing prepared script");
    expect(readJavaScriptPlan(first, encoded)?.map((op) => op[2])).toEqual([
      "module",
      "location",
    ]);
    expect(analysis.lookup(next)).toBeUndefined();
    expect(
      await build(analysis.pipe, [first.toString(), next.toString()]),
    ).toBe("ok");
    expect(analysis.lookup(first)).toBe(encoded);
    const changed = analysis.lookup(next);
    expect(changed).toBeTruthy();
    expect(await build(analysis.pipe, [next.toString()])).toBe("ok");
    expect(analysis.lookup(first)).toBeUndefined();
    expect(analysis.lookup(next)).toBe(changed);
  } finally {
    analysis.close();
  }

  expect(analysis.lookup(next)).toBeUndefined();

  if (process.platform !== "win32")
    expect(existsSync(analysis.pipe)).toBe(false);
}, 15000);
