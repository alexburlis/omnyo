import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  hostArtifactSignatureMessage,
  hostArtifactSigningKeyId,
} from "@omnyo/host-daemon-contract/host-artifact-signature";

export const SAMPLE_TARBALL_DIGEST = createHash("sha256")
  .update("tarball")
  .digest("hex");

export function createSigningKey() {
  const pair = generateKeyPairSync("ed25519");

  const raw = pair.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32);

  const field = (bytes: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);

    return Buffer.concat([length, bytes]);
  };

  const line = `ssh-ed25519 ${Buffer.concat([field(Buffer.from("ssh-ed25519")), field(raw)]).toString("base64")}`;

  return {
    line,
    keyId: hostArtifactSigningKeyId(line),
    sign(subject: {
      version: string;
      protocolVersion: number;
      digest: string;
    }): string {
      return sign(
        null,
        Buffer.from(hostArtifactSignatureMessage(subject)),
        pair.privateKey,
      ).toString("base64");
    },
  };
}

export type TestSigningKey = ReturnType<typeof createSigningKey>;

export function signedVersionBody(
  body: { version: string; protocolVersion: number; artifactDigest: string },
  key: TestSigningKey,
) {
  return {
    ...body,
    artifactSignature: key.sign({
      version: body.version,
      protocolVersion: body.protocolVersion,
      digest: body.artifactDigest,
    }),
    artifactSignatureKeyId: key.keyId,
  };
}

export function signedVersionResponse(
  body: { version: string; protocolVersion: number; artifactDigest: string },
  key: TestSigningKey,
): Response {
  return Response.json(signedVersionBody(body, key));
}
