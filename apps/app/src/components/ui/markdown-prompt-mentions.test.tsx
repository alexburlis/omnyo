// @vitest-environment jsdom

import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { PromptMentionResource, PromptTextMention } from "@omnyo/domain";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { MarkdownPreview } from "@/components/ui/markdown-preview";
import { setPreferredTheme } from "@/hooks/useTheme";

function markdownTree(node: ReactNode) {
  return (
    <MemoryRouter>
      <RouteNavigationProvider>{node}</RouteNavigationProvider>
    </MemoryRouter>
  );
}

function renderMarkdown(node: ReactNode) {
  return render(markdownTree(node));
}

const THREAD_RESOURCE: PromptMentionResource = {
  kind: "thread",
  threadId: "thr_child",
  projectId: "proj_target",
  label: "Rebuild comments",
};

const PATH_RESOURCE: PromptMentionResource = {
  kind: "path",
  source: "workspace",
  entryKind: "file",
  path: "src/foo_bar.ts",
  label: "foo_bar.ts",
};

const COMMAND_RESOURCE: PromptMentionResource = {
  kind: "command",
  trigger: "/",
  name: "deploy",
  source: "command",
  origin: "user",
  label: "deploy",
  argumentHint: null,
};

function mentionAt(
  text: string,
  token: string,
  resource: PromptMentionResource,
): PromptTextMention {
  const start = text.indexOf(token);

  if (start < 0) {
    throw new Error(`token ${token} not found in ${text}`);
  }

  return { start, end: start + token.length, resource };
}

afterEach(() => {
  cleanup();
  setPreferredTheme("system");
});

describe("MarkdownPreview prompt mentions", () => {
  it("links an offset-backed thread mention through its own project", () => {
    const text = "See @thread:thr_child for the report.";
    renderMarkdown(
      <MarkdownPreview
        content={text}
        promptMentions={{
          mentions: [mentionAt(text, "@thread:thr_child", THREAD_RESOURCE)],
        }}
      />,
    );

    const pill = screen.getByText("Rebuild comments").closest("a");
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute("href")).toBe(
      "/projects/proj_target/threads/thr_child",
    );
  });

  it("renders a file/path mention as an interactive pill (kept whole)", () => {
    const text = "Open @src/foo_bar.ts please.";
    renderMarkdown(
      <MarkdownPreview
        content={text}
        promptMentions={{
          mentions: [mentionAt(text, "@src/foo_bar.ts", PATH_RESOURCE)],
          resolveMentionLink: () => () => {},
        }}
      />,
    );

    const labels = screen.getAllByText("foo_bar.ts");
    expect(labels).toHaveLength(1);
    expect(labels[0]?.closest("button")).not.toBeNull();
  });

  it("renders a slash-command mention as a distinct command pill with trigger and kind tag", () => {
    const text = "Then run /deploy to ship.";
    renderMarkdown(
      <MarkdownPreview
        content={text}
        promptMentions={{
          mentions: [mentionAt(text, "/deploy", COMMAND_RESOURCE)],
        }}
      />,
    );

    const pill = screen.getByText("deploy").closest(".prompt-mention-pill");
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute("data-prompt-mention-kind")).toBe("command");
    expect(pill?.className).toContain("prompt-mention-pill--command");
    expect(pill?.className).not.toContain("bg-surface-raised/50");
    expect(pill?.textContent).toBe("/deployCommand");
  });

  it("renders a skill mention with trigger and Skill kind tag", () => {
    const text = "Use $seo-roast here.";

    const skillResource: PromptMentionResource = {
      kind: "command",
      trigger: "$",
      name: "seo-roast",
      source: "skill",
      origin: "user",
      label: "seo-roast",
      argumentHint: null,
    };

    renderMarkdown(
      <MarkdownPreview
        content={text}
        promptMentions={{
          mentions: [mentionAt(text, "$seo-roast", skillResource)],
        }}
      />,
    );

    const pill = screen.getByText("seo-roast").closest(".prompt-mention-pill");
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute("data-prompt-mention-kind")).toBe("skill");
    expect(pill?.className).toContain("prompt-mention-pill--skill");
    expect(pill?.textContent).toBe("$seo-roastSkill");
  });

  it("renders a curated one-time skill plugin mention as a skill pill", () => {
    const text = "Apply @Use once: pdf now.";

    const curatedResource: PromptMentionResource = {
      kind: "plugin",
      pluginId: "skill-discovery",
      itemId: "curated-skill:ref_1",
      label: "Use once: pdf",
    };

    renderMarkdown(
      <MarkdownPreview
        content={text}
        promptMentions={{
          mentions: [mentionAt(text, "@Use once: pdf", curatedResource)],
        }}
      />,
    );

    const pill = screen.getByText("pdf").closest(".prompt-mention-pill");
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute("data-prompt-mention-kind")).toBe("skill");
    expect(pill?.className).toContain("prompt-mention-pill--skill");
    expect(pill?.textContent).toBe("pdfSkill · once");
  });

  it("turns a single newline into a hard break (remark-breaks)", () => {
    const { container } = renderMarkdown(
      <MarkdownPreview
        content={"first line\nsecond line"}
        promptMentions={{ mentions: [] }}
      />,
    );

    expect(container.querySelector("br")).not.toBeNull();
  });
});
