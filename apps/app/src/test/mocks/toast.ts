import { vi } from "vitest";

export function createAppToastMock(overrides: Record<string, unknown> = {}) {
  const appToast = Object.assign(vi.fn(), {
    message: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
    custom: vi.fn(),
    ...overrides,
  });

  const reset = () => {
    for (const key of Object.keys(appToast)) {
      const member = appToast[key as keyof typeof appToast];

      if (typeof member === "function" && "mockReset" in member) {
        member.mockReset();
      }
    }

    appToast.mockReset();
  };

  return { appToast, reset };
}
