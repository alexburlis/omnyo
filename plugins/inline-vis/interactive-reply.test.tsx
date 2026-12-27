// @vitest-environment jsdom
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import type {
  ComposerDraftSnapshot,
  ExperimentalCodeFenceRendererProps,
} from "@omnyo/plugin-sdk/app";
import { parseReply, evaluate } from "./reply-spec";
import { writeSelection, remember, restore } from "./reply-state";
import { validateInlineVis } from "./validate";

let app: Awaited<ReturnType<typeof loadPluginApp>>;

beforeEach(async () => {
  app = await loadPluginApp(() => import("./app"));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const message = { id: "m1", threadId: "t1", turnId: "turn", projectId: "p1" };

const range = {
  type: "range",
  id: "size",
  label: "Size",
  value: 20,
  min: 16,
  max: 22,
  step: 2,
  unit: "mm",
};

const spec = {
  version: 1,
  id: "boards",
  title: "Board sizes",
  controls: [range],
  views: [
    {
      type: "table",
      by: "size",
      columns: ["Thickness", "Mass"],
      outputs: ["mass"],
      rows: [
        [16, 4],
        [18, 5],
        [20, 6],
        [22, 7],
      ],
    },
    { type: "bars", label: "Total", value: "mass", unit: "kg" },
    { type: "metric", label: "Pair", value: ["*", "size", 2], unit: "mm" },
  ],
};

const code = JSON.stringify(spec);

const originalText = "original block";

const base: ExperimentalCodeFenceRendererProps = {
  message,
  index: 0,
  status: "closed",
  code,
  language: "omnyo-ui",
  Original: () => <pre>{originalText}</pre>,
};

const attachment = {
  type: "localFile" as const,
  path: "notes.md",
  name: "notes.md",
  sourceProjectId: "p1",
};

function render(
  props: Partial<ExperimentalCodeFenceRendererProps> = {},
  text = "My draft",
) {
  const registration = app.codeFenceRenderers.find((f) =>
    f.languages.includes("omnyo-ui"),
  );

  if (!registration) throw Error("Missing renderer");

  return renderSlot(
    registration,
    { ...base, ...props },
    {
      composer: {
        scope: { kind: "thread", threadId: "t1" },
        text,
        attachments: [attachment],
      },
    },
  );
}

function change(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } });
}

it("edits the correct draft only on request, preserving user content across remounts", async () => {
  const slot = render();
  const size = slot.getByRole("slider", { name: "Size" });
  change(size, "18");
  expect(slot.getByText("36 mm")).toBeTruthy();
  expect(slot.getByText("5 kg")).toBeTruthy();
  expect(
    slot.container.querySelector("tr[aria-current]")?.textContent,
  ).toContain("18");
  expect(slot.inspection.composer.text).toBe("My draft");
  fireEvent.click(slot.getByText("Add to draft"));
  const first = slot.inspection.composer.text;
  expect(first).toContain(
    'My draft\nOmnyo selection {"id":"boards","source":"m1#0","values":{"size":18}}',
  );
  expect(slot.inspection.composer.draft.attachments).toEqual([attachment]);
  expect(slot.inspection.composer.submits).toEqual([]);
  slot.lifecycle.unmount();
  const again = render({}, first);
  expect(again.getByRole("slider").getAttribute("aria-valuetext")).toBe(
    "18 mm",
  );
  expect(again.getByText("In draft").hasAttribute("disabled")).toBe(true);
  change(again.getByRole("slider"), "16");
  expect(again.inspection.composer.text).toBe(first);
  fireEvent.click(again.getByText("Update draft"));
  const revised = first.replace('"size":18', '"size":16');
  expect(again.inspection.composer.text).toBe(revised);
  fireEvent.click(again.getByText("Reset"));
  expect(again.getByRole("slider").getAttribute("aria-valuetext")).toBe(
    "20 mm",
  );
  expect(again.inspection.composer.text).toBe(revised);
  await again.behavior.setComposerText(revised + " (edited)");
  fireEvent.click(again.getByText("Add to draft"));
  expect(again.inspection.composer.text).toContain(
    revised + " (edited)\nOmnyo selection ",
  );
  expect(again.inspection.composer.submits).toEqual([]);
});

it("isolates messages, fence indexes, threads and non-thread composers", async () => {
  const first = render();
  change(first.getByRole("slider"), "22");
  first.lifecycle.unmount();

  for (const props of [
    { index: 1 },
    { message: { ...message, id: "m2" } },
    { message: { ...message, threadId: "t2" } },
  ]) {
    const other = render(props);
    expect(other.getByRole("slider").getAttribute("aria-valuetext")).toBe(
      "20 mm",
    );

    if (props.message?.threadId === "t2")
      expect(other.getByText("Add to draft").hasAttribute("disabled")).toBe(
        true,
      );
    other.lifecycle.unmount();
  }

  const slot = render();
  await slot.behavior.setComposerScope({
    kind: "queued-message",
    threadId: "t1",
    queuedMessageId: "q",
  });
  expect(slot.getByText("Add to draft").hasAttribute("disabled")).toBe(true);
  expect(slot.inspection.composer.submits).toEqual([]);
});

it("rebases trailing mentions and never edits a duplicate or intersecting line", () => {
  const draft: ComposerDraftSnapshot = {
    text: "a\nold\n@task",
    mentions: [
      { kind: "thread", threadId: "t2", from: 6, to: 11, label: "task" },
    ],
    attachments: [attachment],
  };

  const next = writeSelection(draft, "longer", "old");
  expect(next.text).toBe("a\nlonger\n@task");
  expect(next.mentions).toEqual([{ ...draft.mentions[0], from: 9, to: 14 }]);
  expect(next.attachments).toBe(draft.attachments);
  expect(writeSelection(next, "longer", "old")).toBe(next);
  expect(() => writeSelection(draft, "new", "@task")).toThrow("ambiguous");
  expect(() =>
    writeSelection({ ...draft, text: "old\nold", mentions: [] }, "new", "old"),
  ).toThrow("ambiguous");
});

it("shows only status or source on incomplete, malformed or unsupported messages", () => {
  for (const props of [
    { status: "streaming" as const },
    { status: "unclosed" as const },
    { code: "{" },
    { code: JSON.stringify({ ...spec, version: 2 }) },
  ]) {
    const slot = render(props);
    expect(
      slot.getByText(
        props.status === "streaming" ? "Preparing controls…" : originalText,
      ),
    ).toBeTruthy();
    expect(slot.queryByRole("button")).toBeNull();
    expect(slot.container.querySelector("iframe")).toBeNull();
    slot.lifecycle.unmount();
  }
});

it("drives the diagram and comparison from numeric, color, toggle and choice changes", () => {
  const slot = render({
    code: JSON.stringify({
      ...spec,
      controls: [
        { ...range, type: "number" },
        { type: "color", id: "color", label: "Color", value: "#0044aa" },
        { type: "toggle", id: "twice", label: "Extra", value: false },
        {
          type: "choice",
          id: "style",
          label: "Style",
          value: "Warm",
          options: ["Warm", "Cool"],
        },
      ],
      views: [
        {
          type: "diagram",
          label: "Panel",
          width: "size",
          height: 10,
          fill: "color",
          unit: "mm",
        },
        { type: "bars", label: "Height", value: ["+", "size", "twice"] },
        {
          type: "table",
          by: "style",
          columns: ["Name", "Type"],
          rows: [
            ["Warm", "A"],
            ["Cool", "B"],
          ],
        },
      ],
    }),
  });

  const input = slot.getByRole("spinbutton");
  change(input, "17");
  expect(slot.getByRole("alert")).toBeTruthy();
  expect(slot.getByText("Add to draft").hasAttribute("disabled")).toBe(true);
  change(input, "22");
  change(slot.getByLabelText("Color"), "#ffaa00");
  fireEvent.click(slot.getByRole("checkbox"));
  change(slot.getByRole("combobox"), "Cool");
  expect(slot.getByRole("img").getAttribute("aria-label")).toBe(
    "Panel 22 mm × 10 mm",
  );
  expect(slot.container.querySelector("rect")?.getAttribute("fill")).toBe(
    "#ffaa00",
  );
  expect(slot.getByText("23")).toBeTruthy();
  expect(
    slot.container.querySelector("tr[aria-current]")?.textContent,
  ).toContain("Cool");
  fireEvent.click(slot.getByText("View source"));
  expect(slot.getByText(originalText)).toBeTruthy();
  fireEvent.click(slot.getByText("Add to draft"));
  expect(slot.inspection.composer.text).toContain(
    '"size":22,"color":"#ffaa00","twice":true,"style":"Cool"',
  );
});

it("validates the documented examples, including starting overrides", () => {
  const markdown = readFileSync(
    join(import.meta.dirname, "skills/inline-vis/references/omnyo-ui.md"),
    "utf8",
  );

  const examples = Array.from(
    markdown.matchAll(/^```omnyo-ui\n([\s\S]*?)\n```/gm),
    (match) => match[1],
  );

  expect(examples).toHaveLength(2);

  for (const example of examples)
    expect(parseReply(example)).toMatchObject({ ok: true });
  const slot = render({ code: examples[1] });
  expect(
    slot
      .getByRole("slider", { name: "Darken chat" })
      .getAttribute("aria-valuetext"),
  ).toBe("24 %");
  fireEvent.click(slot.getByText("Reset"));
  expect(
    slot
      .getByRole("slider", { name: "Darken chat" })
      .getAttribute("aria-valuetext"),
  ).toBe("16 %");
});

it("rejects unsafe or invalid data in the shared validator", () => {
  const fence = (src: string) => "Lead\n```omnyo-ui\n" + src + "\n```";
  expect(validateInlineVis(fence(code))).toEqual({
    fences: 1,
    directives: 0,
    problems: [],
  });
  expect(
    validateInlineVis("~~~omnyo-ui\n" + code).problems[0].message,
  ).toContain("never closes");

  for (const bad of [
    { controls: [range, range] },
    { views: [{ ...spec.views[0], outputs: ["size"] }] },
    { views: [{ ...spec.views[0], outputs: ["a", "b"] }] },
    { action: "submit" },
    { values: { size: 17 } },
    { values: { missing: 20 } },
    { controls: [{ ...range, step: 0 }] },
    { controls: [{ ...range, id: "__proto__" }] },
    { views: [{ type: "bars", label: "x", value: ["eval", "size", 2] }] },
    { views: [{ type: "metric", label: "x", value: "other" }] },
    {
      views: [
        {
          ...spec.views[0],
          rows: [
            [16, "A"],
            [16, "B"],
          ],
        },
      ],
    },
    { controls: [{ type: "color", id: "a", label: "A", value: "url(red)" }] },
    {
      controls: [
        {
          type: "choice",
          id: "a",
          label: "A",
          options: ["a", "a"],
          value: "a",
        },
      ],
    },
  ]) {
    const report = validateInlineVis(
      fence(JSON.stringify({ ...spec, ...bad })),
    );

    expect(report.problems).toMatchObject([{ line: 2, severity: "error" }]);
  }

  expect(parseReply(" ".repeat(16385)).ok).toBe(false);
  expect(evaluate(["/", 2, 0], {})).toBeNull();
  expect(evaluate(["-", 3, 2], {})).toBe(1);
});

it("bounds the local cache, rejects stale inputs and reports storage failures", () => {
  const parsed = parseReply(code);

  if (!parsed.ok) throw Error(parsed.error);

  for (let i = 0; i < 65; i++)
    expect(remember(String(i), { values: { size: 22 }, captured: null })).toBe(
      "",
    );
  expect(restore("0", parsed.spec).selection.values.size).toBe(20);
  expect(restore("1", parsed.spec).selection.values.size).toBe(22);
  remember("1", { values: { size: 101 }, captured: null });
  expect(restore("1", parsed.spec).warning).toContain("no longer match");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("Quota");
  });
  expect(remember("1", { values: { size: 20 }, captured: null })).toContain(
    "Could not save",
  );
});
