const NATIVE_STACK_FRAME_RE = /\s*\(at [^)]+\.(?:swift|m|mm|kt|java):\d+\)/g;

export function sanitizeErrorMessage(message: string): string {
  return message.replace(NATIVE_STACK_FRAME_RE, "").trim();
}

export function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);

  return sanitizeErrorMessage(raw);
}
