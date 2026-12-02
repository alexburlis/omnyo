import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [originValue, outputValue] = process.argv.slice(2);

if (!originValue || !outputValue || process.argv.length !== 4)
  throw new Error(
    "Usage: node create-review-capability.mjs ORIGIN NEW_PRIVATE_DIRECTORY",
  );

const origin = new URL(originValue);

if (
  (origin.protocol !== "https:" &&
    !(origin.protocol === "http:" && origin.hostname === "127.0.0.1")) ||
  origin.href !== `${origin.origin}/` ||
  origin.username ||
  origin.password
)
  throw new Error("Use an HTTPS origin, or 127.0.0.1 for a local test.");

const output = resolve(outputValue);

mkdirSync(output, { mode: 0o700 });

const token = randomBytes(32).toString("base64url");

const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

writeFileSync(
  join(output, "capabilities.json"),
  JSON.stringify({
    capabilities: [
      { sha256: createHash("sha256").update(token).digest("hex"), expiresAt },
    ],
  }) + "\n",
  { mode: 0o600, flag: "wx" },
);

writeFileSync(
  join(output, "review-url.txt"),
  `${origin.origin}/review/${token}\n`,
  { mode: 0o600, flag: "wx" },
);

console.log(
  `Created private reviewer files in ${output}. Expires ${expiresAt}.`,
);
