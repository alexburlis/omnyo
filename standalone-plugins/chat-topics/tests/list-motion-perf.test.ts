import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import ts from "typescript";

async function loadListMotion() {
  const source = readFileSync(new URL("../components/list-motion.tsx", import.meta.url), "utf8");

  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  });

  const rewritten = outputText.replace(
    /from ["']react["']/u,
    `from ${JSON.stringify(import.meta.resolve("react"))}`,
  );

  const moduleUrl = `data:text/javascript;base64,${Buffer.from(rewritten).toString("base64")}`;

  // SAFETY: Transpiled directly from ../components/list-motion.tsx which exports ListMotion.
  return (await import(moduleUrl)) as {
    ListMotion: new (props: { scopeKey: string | null; motionOrder?: string }) => {
      componentDidUpdate: (previousProps: {
        scopeKey: string | null;
        motionOrder?: string;
      }) => void;
    };
  };
}

describe("ListMotion update fast paths", () => {
  it("skips re-measuring and scheduling rAF on unchanged order at top or scrolled", async () => {
    const { ListMotion } = await loadListMotion();
    let rectCalls = 0;
    let rafCalls = 0;

    const prevRaf = globalThis.requestAnimationFrame;
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const prevElement = Object.getOwnPropertyDescriptor(globalThis, "Element");

    const row = {
      dataset: { chatMotionKey: "row-1" },
      getBoundingClientRect: () => {
        rectCalls += 1;

        return { top: 10, bottom: 50, height: 40, left: 0, right: 200, width: 200 };
      },
    };

    const scroll = {
      scrollTop: 0,
      getBoundingClientRect: () => {
        rectCalls += 1;

        return { top: 0, bottom: 400, height: 400, left: 0, right: 200, width: 200 };
      },
    };

    const root = {
      closest: () => null,
      querySelectorAll: () => [row],
      getBoundingClientRect: () => {
        rectCalls += 1;

        return { top: 0, bottom: 400, height: 400, left: 0, right: 200, width: 200 };
      },
    };

    globalThis.requestAnimationFrame = () => {
      rafCalls += 1;

      return rafCalls;
    };

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { hidden: false, body: { dataset: {} } },
    });

    Object.defineProperty(globalThis, "Element", {
      configurable: true,
      value: class FakeElement {},
    });

    try {
      const motion = new ListMotion({ scopeKey: "inbox" });

      Object.assign(motion, {
        root: { current: root },
        scroll,
        painted: new Map([["row-1", { top: 10, height: 40 }]]),
        ordered: "row-1",
        lastScrollTop: 0,
        measuredScrollTop: 0,
      });

      motion.componentDidUpdate({ scopeKey: "inbox" });
      assert.equal(rafCalls, 0);
      assert.equal(rectCalls, 0);

      scroll.scrollTop = 120;
      Object.assign(motion, { lastScrollTop: 120, measuredScrollTop: 120 });
      motion.componentDidUpdate({ scopeKey: "inbox" });
      assert.equal(rafCalls, 0);
      assert.equal(rectCalls, 0);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;

      if (prevDoc !== undefined) Object.defineProperty(globalThis, "document", prevDoc);
      else Reflect.deleteProperty(globalThis, "document");

      if (prevElement !== undefined) Object.defineProperty(globalThis, "Element", prevElement);
      else Reflect.deleteProperty(globalThis, "Element");
    }
  });

  it("skips querySelectorAll and getBoundingClientRect when motionOrder is unchanged", async () => {
    const { ListMotion } = await loadListMotion();
    let queryCalls = 0;
    let rectCalls = 0;
    let rafCalls = 0;

    const prevRaf = globalThis.requestAnimationFrame;
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const prevElement = Object.getOwnPropertyDescriptor(globalThis, "Element");

    const root = {
      closest: () => null,
      querySelectorAll: () => {
        queryCalls += 1;

        return [];
      },
      getBoundingClientRect: () => {
        rectCalls += 1;

        return { top: 0, bottom: 400, height: 400, left: 0, right: 200, width: 200 };
      },
    };

    globalThis.requestAnimationFrame = () => {
      rafCalls += 1;

      return rafCalls;
    };

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { hidden: false, body: { dataset: {} } },
    });

    Object.defineProperty(globalThis, "Element", {
      configurable: true,
      value: class FakeElement {},
    });

    try {
      const motion = new ListMotion({ scopeKey: "inbox", motionOrder: "row-1\nrow-2" });

      Object.assign(motion, {
        root: { current: root },
        scroll: { scrollTop: 0 },
        painted: new Map([["row-1", { top: 10, height: 40 }]]),
        ordered: "row-1\nrow-2",
        lastScrollTop: 0,
        measuredScrollTop: 0,
      });

      motion.componentDidUpdate({ scopeKey: "inbox", motionOrder: "row-1\nrow-2" });
      assert.equal(queryCalls, 0);
      assert.equal(rectCalls, 0);
      assert.equal(rafCalls, 0);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;

      if (prevDoc !== undefined) Object.defineProperty(globalThis, "document", prevDoc);
      else Reflect.deleteProperty(globalThis, "document");

      if (prevElement !== undefined) Object.defineProperty(globalThis, "Element", prevElement);
      else Reflect.deleteProperty(globalThis, "Element");
    }
  });
});
