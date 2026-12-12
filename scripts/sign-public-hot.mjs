import { sign } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  HOST_ARTIFACT_SIGNING_KEY_ENVIRONMENT_NAME,
  readPrivateKey,
} from "./sign-host-artifact.mjs";
import { hostArtifactVerificationKeys } from "../packages/host-daemon-contract/src/host-artifact-signature.ts";
import {
  hotMessage,
  hotDigest,
  publicHotManifest,
  verifyHotManifest,
} from "../packages/host-daemon-contract/src/public-hot-update.ts";

export function signPublicHot(
  input,
  approval,
  pem,
  keys = hostArtifactVerificationKeys(),
) {
  const manifest = publicHotManifest.parse(input);
  const message = hotMessage(manifest);

  if (hotDigest(message) !== approval)
    throw new Error("Unapproved hot generation");

  const signed = {
    manifest,
    signature: sign(null, message, readPrivateKey(pem)).toString("base64"),
  };

  verifyHotManifest(signed, manifest.baseCommit, keys);

  return signed;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pem = process.env[HOST_ARTIFACT_SIGNING_KEY_ENVIRONMENT_NAME];
  delete process.env[HOST_ARTIFACT_SIGNING_KEY_ENVIRONMENT_NAME];
  const [, , input, approval, output] = process.argv;

  try {
    const signed = signPublicHot(
      JSON.parse(await readFile(input, "utf8")),
      approval,
      pem,
    );

    await writeFile(output, JSON.stringify(signed), {
      flag: "wx",
      mode: 0o600,
    });
  } catch {
    process.stderr.write(
      "Public hot signing failed. Check the approval digest, output path and pinned host signing key.\n",
    );
    process.exitCode = 1;
  }
}
