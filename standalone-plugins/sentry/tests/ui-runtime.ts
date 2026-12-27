import { installTestPluginResourceRuntime } from "@omnyo/plugin-sdk/testing/app";
import { cleanup } from "@testing-library/react";
import { beforeEach } from "vitest";

export function setupUiRuntime() {
  beforeEach(() => {
    const runtime = installTestPluginResourceRuntime();

    return () => {
      try {
        cleanup();
      } finally {
        runtime.dispose();
      }
    };
  });
}
