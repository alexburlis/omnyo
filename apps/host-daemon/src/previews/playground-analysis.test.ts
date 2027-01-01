import { brotliDecompressSync } from "node:zlib";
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

  const next = Buffer.from(
    'import("./changed.js");' + 'console.log("🎉");'.repeat(500),
  );

  try {
    expect(
      await build(analysis.pipe, [
        first.toString(),
        { css: next.toString(), plan: "forged", brotliBase64: "forged" },
        { operations: [] },
        "invalid javascript!",
      ]),
    ).toBe("ok");
    const encoded = analysis.lookup(first);

    if (!encoded?.plan) throw new Error("Missing prepared script");
    expect(readJavaScriptPlan(first, encoded.plan)?.map((op) => op[2])).toEqual(
      ["module", "location"],
    );
    expect(analysis.lookup(next)).toBeUndefined();
    const style = analysis.lookup(next, "css");

    if (!style?.brotliBase64) throw new Error("Missing prepared CSS");
    expect(style.plan).toBeUndefined();
    expect(
      brotliDecompressSync(Buffer.from(style.brotliBase64, "base64")),
    ).toEqual(next);
    expect(
      await build(analysis.pipe, [first.toString(), next.toString()]),
    ).toBe("ok");
    expect(analysis.lookup(next, "css")).toBeUndefined();
    expect(analysis.lookup(first)).toEqual(encoded);
    const changed = analysis.lookup(next);

    if (!changed?.brotliBase64) throw new Error("Missing compressed script");
    expect(
      brotliDecompressSync(Buffer.from(changed.brotliBase64, "base64")),
    ).toEqual(next);
    expect(encoded.brotliBase64).toBeUndefined();
    expect(await build(analysis.pipe, [next.toString()])).toBe("ok");
    expect(analysis.lookup(first)).toBeUndefined();
    expect(analysis.lookup(next)).toEqual(changed);
  } finally {
    analysis.close();
  }

  expect(analysis.lookup(next)).toBeUndefined();

  if (process.platform !== "win32")
    expect(existsSync(analysis.pipe)).toBe(false);
}, 15000);
