// @vitest-environment jsdom
import { expect, it } from "vitest";
import { earlyLiveRead } from "../vite-early-live-read";

it("injects a self-contained head script rather than importing the workspace or its styles", () => {
  const hook = earlyLiveRead().transformIndexHtml as {
    order: string;
    handler: () => { tag: string; injectTo: string; children: string }[];
  };

  const [script] = hook.handler();
  expect(hook.order).toBe("pre");
  expect(script?.injectTo).toBe("head-prepend");
  expect(script?.tag).toBe("script");
  expect(script?.children).not.toMatch(
    /\bimport\s|ThreadDetailView|AppLayout|\.css["']/u,
  );
  expect(() => new Function(script!.children)()).not.toThrow();
});
