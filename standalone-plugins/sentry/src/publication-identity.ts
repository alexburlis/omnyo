import { scrubPublicText } from "./public-text";

export function runMarker(runId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(runId) || scrubPublicText(runId) !== runId)
    throw new Error("Invalid Sentry run identifier");

  return "sentry-run:" + runId;
}

export function hasRunMarker(body: string, runId: string) {
  const markers = body.split(/\r?\n/u).filter((line) => line.startsWith("sentry-run:"));

  return markers.length === 1 && markers[0] === runMarker(runId);
}

// Preserve only the authoritative marker when sanitizing an already-rendered body.
export function publicBody(body: string, runId: string) {
  if (!hasRunMarker(body, runId))
    throw new Error("Publication branch or incident marker is invalid");
  const marker = runMarker(runId);

  const lines = body
    .trimEnd()
    .split(/\r?\n/u)
    .filter((line) => line !== marker);

  const footer = lines.at(-1) === "> AGENT GENERATED" ? lines.pop() : undefined;
  const content = scrubPublicText(lines.join("\n")).trimEnd();

  return [content, marker, footer].filter(Boolean).join("\n\n");
}
