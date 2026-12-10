import { extractErrorMessage } from "@omnyo/domain/core-ui";

const MAX_ERROR_BODY_LENGTH = 2_000;

/**
 * Checks the URL an HTML preview frame loads. Browsers fire `load`, not
 * `error`, when a frame's URL answers with an HTTP error, and a sandboxed
 * frame cannot be inspected, so the frame alone never reports a failure.
 *
 * Resolves to null when the URL serves the file, or to a message naming the
 * failure. Cross-origin URLs resolve to null because their status is not
 * readable from the app.
 */
export async function probeHtmlPreviewUrl(
  url: string,
  signal: AbortSignal,
): Promise<string | null> {
  const resolved = new URL(url, window.location.href);

  if (resolved.origin !== window.location.origin) return null;

  let head: Response;

  try {
    head = await fetch(resolved, { method: "HEAD", signal });
  } catch (error) {
    if (signal.aborted) throw error;

    return `Couldn’t reach the Omnyo server: ${error instanceof Error ? error.message : String(error)}`;
  }

  if (head.ok) return null;

  const response = await fetch(resolved, { signal });

  if (response.ok) return null;

  return `HTTP ${response.status}: ${await readErrorBody(response)}`;
}

async function readErrorBody(response: Response): Promise<string> {
  const text = (await response.text()).trim();

  let message: string | null = null;

  try {
    message = extractErrorMessage(JSON.parse(text));
  } catch {
    message = null;
  }

  const body = message ?? text;

  if (body.length === 0) return response.statusText || "No error message";

  return body.length > MAX_ERROR_BODY_LENGTH
    ? `${body.slice(0, MAX_ERROR_BODY_LENGTH)}…`
    : body;
}
