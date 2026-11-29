import { vi } from "vitest";

export class MockOmnyoHttpError extends Error {
  status: number;
  body?: unknown;

  constructor(message = "HTTP error", status = 500, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function pendingPromise(): Promise<never> {
  return new Promise<never>(() => undefined);
}

export function createMockFnMap<T extends Record<string, unknown>>(
  entries: T,
): T {
  return entries;
}

export function createPendingMethod() {
  return vi.fn(() => pendingPromise());
}
