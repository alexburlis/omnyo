import { sign } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import {
  HOST_ARTIFACT_SIGNING_KEY_ENVIRONMENT_NAME,
  readPrivateKey,
} from "./sign-host-artifact.mjs";
import { checksum, message, verifyBundle } from "./lib/hosted-bundle.mjs";

const pem = process.env[HOST_ARTIFACT_SIGNING_KEY_ENVIRONMENT_NAME];

delete process.env[HOST_ARTIFACT_SIGNING_KEY_ENVIRONMENT_NAME];

const [, , app, commit, expected, input, output] = process.argv;

const bytes = await readFile(input);

if (checksum(bytes) !== expected) throw new Error("Hosted artifact changed");

const signature = sign(
  null,
  message(app, commit, expected),
  readPrivateKey(pem),
);

const signed = Buffer.concat([signature, bytes]);

verifyBundle(app, commit, signed);

await writeFile(output, signed, { flag: "wx", mode: 0o600 });
