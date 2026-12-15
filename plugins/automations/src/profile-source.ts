import {
  assertJsonLimits,
  WORKFLOW_PACKAGE_MAX_BYTES,
} from "./workflow-package-data.js";
import type { LocalProfileSource } from "./profile-package.js";

export const profileNameLimit = 100;

export const profileRoleLimit = 4000;

export const handlePattern = /^[a-z0-9_-]{1,40}$/;

export function isProfileName(value: string) {
  const name = value.trim().replace(/^@/, "");

  return (
    name.length > 0 &&
    value.trim().length <= profileNameLimit &&
    name.toLowerCase() !== "luna"
  );
}

const unsafeText = [
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u,
  /(?:^|\s)(?:password|passwd|secret|(?:api|access|private|secret)[_ -]?key|(?:access[_ -]?)?token|authorization|cookie)\s*[:=]\s*\S/i,
  /-----BEGIN [\w ]*PRIVATE KEY-----|(?:bearer|basic)\s+[a-z0-9+/_.=-]{8,}|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|op:\/\/|:\/\/[^/\s]+:[^/\s]+@/i,
  /^\s*(?:---\s*$|(?:commands?|hooks|allowed-tools|exec|shell|script|run|env|credentials|memory|permissions|jobs)\s*:)|\$\(|!\x60|^\s*\x60{3}(?:sh|bash|zsh|powershell)\b/im,
];

function checkText(value: unknown): void {
  if (typeof value === "string" && unsafeText.some((rule) => rule.test(value)))
    throw new Error("Unsafe text");

  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (
        /^(?:password|secret|credentials?|(?:access[_-]?)?token|api[_-]?key|memory|grants?|connections?|env|history|transcript|session|command|shell|hooks|exec)$/i.test(
          key,
        )
      )
        throw new Error("Private fields");
      checkText(item);
    }
  }
}

export function checkProfileData({ kind, text }: LocalProfileSource): unknown {
  if (kind === "package") assertJsonLimits(text);
  const decoded: unknown = kind === "package" ? JSON.parse(text) : text;
  checkText(decoded);

  return decoded;
}

export function readProfileFile(bytes: Uint8Array) {
  if (!bytes.byteLength || bytes.byteLength > WORKFLOW_PACKAGE_MAX_BYTES)
    throw new Error("Choose a nonempty profile up to 256 KiB.");

  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
}
