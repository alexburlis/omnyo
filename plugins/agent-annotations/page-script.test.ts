// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageMessageSchema } from "./annotations.js";
import {
  buildActivateExpression,
  buildClearAcceptedExpression,
  buildControllerExpression,
  buildReactProbeExpression,
} from "./page-script.js";

interface Bridge {
  postMessage(data: unknown): void;
}

function evaluate(expression: string, api: Bridge | null): unknown {
  return new Function("omnyo", `return (${expression});`)(api);
}

function shadowRoot(): ShadowRoot {
  const root = document.querySelector("omnyo-agent-annotations")?.shadowRoot;

  if (root === null || root === undefined) {
    throw new Error("Expected the annotation overlay to be mounted.");
  }

  return root;
}

function requireElement<T extends Element>(element: T | null): T {
  if (element === null) {
    throw new Error("Expected element to exist.");
  }

  return element;
}

let button: HTMLButtonElement;

beforeEach(() => {
  document.body.innerHTML =
    '<main><h1>Checkout</h1><button id="pay" class="btn primary" aria-label="Pay now">Pay</button></main>';
  button = requireElement(document.querySelector<HTMLButtonElement>("#pay"));
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [button, document.body, document.documentElement],
  });
});

afterEach(() => {
  evaluate(buildControllerExpression("deactivate"), null);
  Reflect.deleteProperty(globalThis, "__omnyoAgentAnnotations");
  document.querySelector("omnyo-agent-annotations")?.remove();
  Reflect.deleteProperty(document, "elementsFromPoint");
});

describe("agent annotations page script", () => {
  it("clears only an accepted unchanged pin and preserves a later edit", () => {
    const messages: unknown[] = [];
    const bridge: Bridge = { postMessage: (data) => messages.push(data) };
    evaluate(buildActivateExpression({}), bridge);
    button.click();
    const root = shadowRoot();
    const input = requireElement(root.querySelector("textarea"));
    input.value = "Original";
    input.dispatchEvent(new Event("input"));
    requireElement(root.querySelector<HTMLButtonElement>(".save")).click();
    const created = pageMessageSchema.parse(messages[0]);

    if (created.type !== "annotation") throw new Error("Expected annotation");
    requireElement(root.querySelector<HTMLButtonElement>(".pin")).click();
    const edited = requireElement(root.querySelector("textarea"));
    edited.value = "Edited while sending";
    edited.dispatchEvent(new Event("input"));
    requireElement(root.querySelector<HTMLButtonElement>(".save")).click();
    expect(
      evaluate(
        buildClearAcceptedExpression([
          { id: created.annotation.id, revision: 0 },
        ]),
        bridge,
      ),
    ).toEqual({ active: true, count: 1, preserved: [created.annotation.id] });
    expect(root.querySelector(".pin")?.getAttribute("title")).toBe(
      "Edited while sending",
    );
    expect(
      evaluate(
        buildClearAcceptedExpression([
          { id: created.annotation.id, revision: 1 },
        ]),
        bridge,
      ),
    ).toEqual({ active: true, count: 0 });
    expect(root.querySelector(".pin")).toBeNull();
    expect(
      messages.map((message) => pageMessageSchema.parse(message).type),
    ).not.toContain("annotation-delete");
  });
  it("keeps the active editor while clearing 47 other pins", () => {
    const entries: Array<{ id: string; revision: number }> = [];

    const bridge: Bridge = {
      postMessage(data) {
        const event = pageMessageSchema.parse(data);

        if (event.type === "annotation")
          entries.push({ id: event.annotation.id, revision: 0 });
      },
    };

    evaluate(buildActivateExpression({}), bridge);
    const root = shadowRoot();

    for (let i = 0; i < 48; i++) {
      button.click();
      const input = requireElement(root.querySelector("textarea"));
      input.value = "Note " + i;
      input.dispatchEvent(new Event("input"));
      requireElement(root.querySelector<HTMLButtonElement>(".save")).click();
    }

    requireElement(
      root.querySelector<HTMLButtonElement>(".pin:last-of-type"),
    ).click();
    const editor = requireElement(root.querySelector("textarea"));
    editor.value = "Still typing";
    editor.dispatchEvent(new Event("input"));
    expect(
      evaluate(buildClearAcceptedExpression(entries.slice(0, 47)), bridge),
    ).toEqual({ active: true, count: 1 });
    expect(root.querySelector("textarea")).toBe(editor);
    expect(editor.value).toBe("Still typing");
    expect(
      evaluate(buildClearAcceptedExpression(entries.slice(47)), bridge),
    ).toEqual({ active: true, count: 1, preserved: [entries[47]!.id] });
    expect(root.querySelector("textarea")).toBe(editor);
  });

  it("round-trips quoted Unicode theme values as data", () => {
    const value = '"Grün ☀"';
    const expression = buildActivateExpression({ "--annotation-label": value });
    expect(expression).not.toContain(value);
    evaluate(expression, { postMessage() {} });

    const host = requireElement(
      document.querySelector<HTMLElement>("omnyo-agent-annotations"),
    );

    expect(host.style.getPropertyValue("--annotation-label")).toBe(value);
  });

  it("selects the clicked element, captures a comment, and posts its context", () => {
    const messages: unknown[] = [];
    const bridge: Bridge = { postMessage: (data) => messages.push(data) };
    const pageClick = vi.fn();
    button.addEventListener("click", pageClick);

    expect(
      evaluate(
        buildActivateExpression({ "--omnyo-primary": "oklch(0.27 0 0)" }),
        bridge,
      ),
    ).toEqual({ active: true, count: 0 });

    button.dispatchEvent(
      new MouseEvent("click", { bubbles: true, clientX: 10, clientY: 10 }),
    );
    expect(pageClick).not.toHaveBeenCalled();

    const root = shadowRoot();
    expect(root.querySelector(".target-tag")?.textContent).toBe("button");
    expect(root.querySelector(".target-text")?.textContent).toBe("Pay now");
    const save = requireElement(root.querySelector<HTMLButtonElement>(".save"));
    expect(save.disabled).toBe(true);
    const textarea = requireElement(root.querySelector("textarea"));
    textarea.value = "  Make this green  ";
    textarea.dispatchEvent(new Event("input"));
    expect(save.disabled).toBe(false);
    save.click();

    const parsed = messages.map((message) => pageMessageSchema.parse(message));
    expect(parsed[0]).toMatchObject({
      type: "annotation",
      annotation: {
        number: 1,
        comment: "Make this green",
        element: {
          tagName: "button",
          selector: "#pay",
          text: "Pay",
          attributes: {
            id: "pay",
            class: "btn primary",
            "aria-label": "Pay now",
          },
        },
      },
    });
    expect(parsed[1]).toEqual({ type: "state", active: true, count: 1 });
    const first = parsed[0];

    if (first?.type !== "annotation") {
      throw new Error("Expected an annotation message first.");
    }

    expect(
      button.hasAttribute(`data-omnyo-annotation-${first.annotation.id}`),
    ).toBe(true);
    expect(root.querySelector(".pin")?.textContent).toBe("1");
    expect(root.querySelector(".editor")).toBeNull();
  });

  it("edits an existing pin while inactive, preserves its identity, and cancels changes", () => {
    const messages: unknown[] = [];
    const bridge: Bridge = { postMessage: (data) => messages.push(data) };
    evaluate(buildActivateExpression({}), bridge);
    button.click();
    const root = shadowRoot();
    const input = requireElement(root.querySelector("textarea"));
    input.value = "Original";
    input.dispatchEvent(new Event("input"));
    requireElement(root.querySelector<HTMLButtonElement>(".save")).click();
    const created = pageMessageSchema.parse(messages[0]);

    if (created.type !== "annotation") throw new Error("Expected annotation");
    evaluate(buildControllerExpression("deactivate"), bridge);
    const pin = requireElement(root.querySelector<HTMLButtonElement>(".pin"));
    pin.click();
    const edit = requireElement(root.querySelector("textarea"));
    expect(edit.value).toBe("Original");
    expect(root.querySelector(".save")?.textContent).toBe("Save");
    edit.value = "   ";
    edit.dispatchEvent(new Event("input"));
    expect(root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    edit.value = "Updated";
    edit.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }),
    );
    expect(messages.at(-1)).toEqual({
      type: "annotation-update",
      id: created.annotation.id,
      comment: "Updated",
      revision: 1,
    });
    expect(pin.title).toBe("Updated");
    expect(root.querySelectorAll(".pin")).toHaveLength(1);
    expect(evaluate(buildControllerExpression("state"), bridge)).toEqual({
      active: false,
      count: 1,
    });
    pin.click();
    const cancelled = requireElement(root.querySelector("textarea"));
    expect(cancelled.value).toBe("Updated");
    cancelled.value = "Discard this";
    cancelled.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    pin.click();
    expect(root.querySelector("textarea")?.value).toBe("Updated");
    evaluate(buildControllerExpression("clear"), bridge);
    expect(root.querySelector(".editor")).toBeNull();
    expect(root.querySelector(".pin")).toBeNull();
  });

  it("deletes a pin and its element marker without leaving an editor", () => {
    const messages: unknown[] = [];
    const bridge: Bridge = { postMessage: (data) => messages.push(data) };
    evaluate(buildActivateExpression({}), bridge);
    button.click();
    const root = shadowRoot();
    const input = requireElement(root.querySelector("textarea"));
    input.value = "Delete me";
    input.dispatchEvent(new Event("input"));
    requireElement(root.querySelector<HTMLButtonElement>(".save")).click();
    const created = pageMessageSchema.parse(messages[0]);

    if (created.type !== "annotation") throw new Error("Expected annotation");
    requireElement(root.querySelector<HTMLButtonElement>(".pin")).click();

    const remove = Array.from(root.querySelectorAll("button")).find(
      (node) => node.textContent === "Delete",
    );

    if (!remove) throw new Error("Expected delete action");
    remove.click();
    expect(messages.slice(-2)).toEqual([
      { type: "annotation-delete", id: created.annotation.id },
      { type: "state", active: true, count: 0 },
    ]);
    expect(
      button.hasAttribute(`data-omnyo-annotation-${created.annotation.id}`),
    ).toBe(false);
    expect(root.querySelector(".pin")).toBeNull();
    expect(root.querySelector(".editor")).toBeNull();
  });

  it("turns off on Escape, releases page clicks, and reuses one overlay", () => {
    const messages: unknown[] = [];
    const bridge: Bridge = { postMessage: (data) => messages.push(data) };
    const pageClick = vi.fn();
    button.addEventListener("click", pageClick);
    evaluate(buildActivateExpression({}), bridge);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(messages).toEqual([{ type: "state", active: false, count: 0 }]);
    expect(evaluate(buildControllerExpression("state"), bridge)).toEqual({
      active: false,
      count: 0,
    });
    button.click();
    expect(pageClick).toHaveBeenCalledTimes(1);

    expect(evaluate(buildActivateExpression({}), bridge)).toEqual({
      active: true,
      count: 0,
    });
    expect(document.querySelectorAll("omnyo-agent-annotations")).toHaveLength(
      1,
    );
  });

  it("reads React component names and debug sources from DOM fibers", () => {
    button.setAttribute("data-omnyo-annotation-abc123", "");

    function SubmitButton() {}

    function CheckoutCard() {}

    Reflect.set(button, "__reactFiber$x1y2", {
      type: "button",
      return: {
        type: SubmitButton,
        _debugSource: { fileName: "src/SubmitButton.tsx", lineNumber: 12 },
        return: {
          type: { render: CheckoutCard },
          _debugStack: {
            stack:
              "Error\n    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)\n    at CheckoutPage (http://localhost:5173/src/CheckoutPage.tsx?t=17:40:7)",
          },
          return: null,
        },
      },
    });

    expect(evaluate(buildReactProbeExpression("abc123"), null)).toEqual({
      components: [
        { name: "SubmitButton", source: "src/SubmitButton.tsx:12" },
        {
          name: "CheckoutCard",
          source: "http://localhost:5173/src/CheckoutPage.tsx:40:7",
        },
      ],
    });
    expect(evaluate(buildReactProbeExpression("missing1"), null)).toBeNull();
    expect(() => buildReactProbeExpression('x"]')).toThrow(
      /Invalid annotation id/,
    );
  });
});
