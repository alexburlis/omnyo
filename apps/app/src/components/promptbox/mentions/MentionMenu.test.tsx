// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PromptMentionSuggestion,
  ProviderCommandSuggestion,
} from "@omnyo/client-core";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import {
  RECENT_SKILL_WINDOW_MS,
  resetSeenRecentSkillsForTest,
} from "./recent-skill-seen";
import { MentionMenu } from "./MentionMenu";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetSeenRecentSkillsForTest();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("MentionMenu", () => {
  it("shows the real command catalog error in full instead of a hover title", () => {
    const message =
      "Command discovery timed out after 30s while reading the project skills directory";

    render(
      <MentionMenu
        state={{ trigger: "command", state: { kind: "error" } }}
        commandErrorMessage={message}
        selectedIndex={0}
        onApply={vi.fn()}
      />,
    );

    expect(screen.getByText("Couldn’t load commands.")).toBeTruthy();
    expect(document.querySelector("[data-error-detail]")?.textContent).toBe(
      message,
    );
  });

  it("names a failed mention search", () => {
    render(
      <MentionMenu
        state={{ trigger: "mention", state: { kind: "error" } }}
        selectedIndex={0}
        onApply={vi.fn()}
      />,
    );

    expect(screen.getByText("Couldn’t search mentions.")).toBeTruthy();
  });

  it("bounds initial command rows and realizes a keyboard-selected result beyond the first page", () => {
    const suggestions: ProviderCommandSuggestion[] = Array.from(
      { length: 85 },
      (_, index) => ({
        kind: "command",
        name: `skill-${index}`,
        source: "skill",
        origin: "user",
        description: null,
        argumentHint: null,
      }),
    );

    const onApply = vi.fn();

    const state = {
      trigger: "command" as const,
      state: { kind: "results" as const, suggestions },
    };

    const view = render(
      <MentionMenu state={state} selectedIndex={0} onApply={onApply} />,
    );

    expect(screen.getAllByRole("option")).toHaveLength(40);
    view.rerender(
      <MentionMenu state={state} selectedIndex={80} onApply={onApply} />,
    );
    const selected = screen.getByText("skill-80").closest("button")!;
    fireEvent.mouseDown(selected);
    expect(onApply).toHaveBeenCalledWith(suggestions[80]);
    fireEvent.click(selected);
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it("renders serialized thread mentions in thread titles as non-interactive pills", () => {
    const mentionedThread = makeThreadListEntry({
      id: "thr_mentioned",
      projectId: "proj_mentioned",
      title: "Mention target",
      titleFallback: "Mention target",
    });

    const suggestion: PromptMentionSuggestion = {
      kind: "thread",
      path: "thr_source",
      replacement: "@thread:thr_source",
      projectId: "proj_mentioned",
      threadId: "thr_source",
      title: "Continue from @thread:thr_mentioned",
      relation: null,
    };

    const onApply = vi.fn();

    render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={new Map([[mentionedThread.id, mentionedThread]])}
      >
        <MentionMenu
          state={{
            trigger: "mention",
            state: {
              kind: "results",
              refreshing: false,
              results: {
                groups: [
                  {
                    key: "threads",
                    label: "Threads",
                    startIndex: 0,
                    suggestions: [suggestion],
                  },
                ],
                suggestions: [suggestion],
              },
            },
          }}
          selectedIndex={0}
          onApply={onApply}
        />
      </ThreadTitleMentionResourcesProvider>,
    );

    expect(screen.queryByText(/@thread:thr_mentioned/)).toBeNull();
    const pill = screen.getByText("Mention target");
    expect(pill.closest("a")).toBeNull();
    expect(pill.closest("[role='link']")).toBeNull();
    expect(screen.getByTitle("Continue from Mention target")).not.toBeNull();
  });

  it("shows a refresh spinner over current results without changing their layout", () => {
    const suggestion: PromptMentionSuggestion = {
      kind: "path",
      source: "workspace",
      entryKind: "file",
      path: "src/index.ts",
      name: "index.ts",
      replacement: "@src/index.ts",
    };

    const renderMenu = (refreshing: boolean) =>
      render(
        <MentionMenu
          state={{
            trigger: "mention",
            state: {
              kind: "results",
              refreshing,
              results: {
                groups: [
                  {
                    key: "workspace",
                    label: "Workspace",
                    startIndex: 0,
                    suggestions: [suggestion],
                  },
                ],
                suggestions: [suggestion],
              },
            },
          }}
          selectedIndex={0}
          onApply={vi.fn()}
        />,
      );

    const idle = renderMenu(false);
    const idleStatus = idle.container.querySelector("[role='status']");
    expect(idleStatus?.classList.contains("invisible")).toBe(true);
    expect(screen.queryByLabelText("Updating results")).toBeNull();
    idle.unmount();

    const refreshing = renderMenu(true);

    const refreshingStatus =
      refreshing.container.querySelector("[role='status']");

    expect(refreshingStatus?.classList.contains("invisible")).toBe(false);
    expect(screen.getByLabelText("Updating results")).toBe(refreshingStatus);
    expect(screen.getByText("index.ts")).not.toBeNull();
  });

  it("subtly highlights skills installed <24h ago and clears permanently on hover", () => {
    const now = 2_000_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const recentSkill: ProviderCommandSuggestion = {
      kind: "command",
      name: "seo-roast",
      source: "skill",
      origin: "user",
      description: "Roast SEO",
      argumentHint: null,
      authors: ["illyism", "Ilias Ism"],
      installedAt: now - 60_000,
    };

    const oldSkill: ProviderCommandSuggestion = {
      kind: "command",
      name: "old-skill",
      source: "skill",
      origin: "user",
      description: "Old skill",
      argumentHint: null,
      installedAt: now - RECENT_SKILL_WINDOW_MS - 1_000,
    };

    const cmd: ProviderCommandSuggestion = {
      kind: "command",
      name: "clear",
      source: "command",
      origin: "builtin",
      description: "Clear context",
      argumentHint: null,
      installedAt: now - 5_000,
    };

    const state = {
      trigger: "command" as const,
      state: {
        kind: "results" as const,
        suggestions: [cmd, oldSkill, recentSkill],
      },
    };

    const first = render(
      <MentionMenu
        state={state}
        commandQuery="ilias"
        selectedIndex={0}
        onApply={vi.fn()}
      />,
    );

    const seoButton = screen.getByText("seo-roast").closest("button")!;
    const oldButton = screen.getByText("old-skill").closest("button")!;
    const cmdButton = screen.getByText("clear").closest("button")!;

    expect(seoButton.getAttribute("data-recent-unseen")).toBe("true");
    expect(oldButton.getAttribute("data-recent-unseen")).toBeNull();
    expect(cmdButton.getAttribute("data-recent-unseen")).toBeNull();
    expect(screen.getByLabelText("Recently installed")).not.toBeNull();
    expect(screen.getByText("Ilias Ism")).not.toBeNull();

    fireEvent.pointerEnter(seoButton);

    expect(seoButton.getAttribute("data-recent-unseen")).toBeNull();
    expect(screen.queryByLabelText("Recently installed")).toBeNull();

    first.unmount();

    render(
      <MentionMenu
        state={state}
        commandQuery="ilias"
        selectedIndex={0}
        onApply={vi.fn()}
      />,
    );

    expect(
      screen
        .getByText("seo-roast")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBeNull();
  });

  it("clears <24h highlight on soft-selection navigation or dwell, and on use", () => {
    const now = 2_000_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const skillA: ProviderCommandSuggestion = {
      kind: "command",
      name: "alpha-seo",
      source: "skill",
      origin: "user",
      description: "Alpha",
      argumentHint: null,
      installedAt: now - 60_000,
    };

    const skillB: ProviderCommandSuggestion = {
      kind: "command",
      name: "beta-seo",
      source: "skill",
      origin: "user",
      description: "Beta",
      argumentHint: null,
      installedAt: now - 60_000,
    };

    const skillC: ProviderCommandSuggestion = {
      kind: "command",
      name: "gamma-seo",
      source: "skill",
      origin: "user",
      description: "Gamma",
      argumentHint: null,
      installedAt: now - 60_000,
    };

    const state = {
      trigger: "command" as const,
      state: {
        kind: "results" as const,
        suggestions: [skillA, skillB, skillC],
      },
    };

    const onApply = vi.fn();

    const view = render(
      <MentionMenu
        state={state}
        selectedIndex={0}
        hasExplicitSelection={false}
        onApply={onApply}
      />,
    );

    expect(
      screen
        .getByText("alpha-seo")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBe("true");
    expect(
      screen
        .getByText("beta-seo")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBe("true");

    view.rerender(
      <MentionMenu
        state={state}
        selectedIndex={1}
        hasExplicitSelection={true}
        onApply={onApply}
      />,
    );

    expect(
      screen
        .getByText("alpha-seo")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBeNull();
    expect(
      screen
        .getByText("beta-seo")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBeNull();
    expect(
      screen
        .getByText("gamma-seo")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBe("true");

    fireEvent.mouseDown(screen.getByText("gamma-seo").closest("button")!);

    expect(onApply).toHaveBeenCalledWith(skillC);
    expect(
      screen
        .getByText("gamma-seo")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBeNull();
  });

  it("clears passive first row after 600ms dwell without prematurely clearing during rapid typing", () => {
    const now = 2_000_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);

    const transientSkill: ProviderCommandSuggestion = {
      kind: "command",
      name: "intermediate-skill",
      source: "skill",
      origin: "user",
      description: "Intermediate",
      argumentHint: null,
      installedAt: now - 60_000,
    };

    const targetSkill: ProviderCommandSuggestion = {
      kind: "command",
      name: "target-skill",
      source: "skill",
      origin: "user",
      description: "Target",
      argumentHint: null,
      installedAt: now - 60_000,
    };

    const view = render(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [transientSkill] },
        }}
        selectedIndex={0}
        hasExplicitSelection={false}
        onApply={vi.fn()}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(300);
    });

    view.rerender(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [targetSkill] },
        }}
        selectedIndex={0}
        hasExplicitSelection={false}
        onApply={vi.fn()}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(400);
    });

    expect(
      screen
        .getByText("target-skill")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBe("true");

    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(
      screen
        .getByText("target-skill")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBeNull();

    view.rerender(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [transientSkill] },
        }}
        selectedIndex={0}
        hasExplicitSelection={false}
        onApply={vi.fn()}
      />,
    );

    expect(
      screen
        .getByText("intermediate-skill")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBe("true");
  });

  it("does not infinite-loop with advancing Date.now when explicit soft-selection marks recent skills seen", () => {
    let tick = 2_000_000_000_000;

    vi.spyOn(Date, "now").mockImplementation(() => {
      tick += 5;

      return tick;
    });

    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const firstRecent: ProviderCommandSuggestion = {
      kind: "command",
      name: "seo-roast",
      source: "skill",
      origin: "user",
      description: "Roast",
      argumentHint: null,
      installedAt: 2_000_000_000_000 - 60_000,
    };

    const secondRecent: ProviderCommandSuggestion = {
      kind: "command",
      name: "blitz-seo",
      source: "skill",
      origin: "user",
      description: "Blitz",
      argumentHint: null,
      installedAt: 2_000_000_000_000 - 60_000,
    };

    const oldSkill: ProviderCommandSuggestion = {
      kind: "command",
      name: "ahrefs-research",
      source: "skill",
      origin: "user",
      description: "Ahrefs",
      argumentHint: null,
      installedAt: 2_000_000_000_000 - RECENT_SKILL_WINDOW_MS - 60_000,
    };

    const state = {
      trigger: "command" as const,
      state: {
        kind: "results" as const,
        suggestions: [firstRecent, secondRecent, oldSkill],
      },
    };

    render(
      <MentionMenu
        state={state}
        selectedIndex={1}
        hasExplicitSelection={true}
        onApply={vi.fn()}
      />,
    );

    expect(
      screen
        .getByText("blitz-seo")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBeNull();

    expect(
      screen
        .getByText("seo-roast")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBe("true");

    expect(
      screen
        .getByText("ahrefs-research")
        .closest("button")!
        .getAttribute("data-recent-unseen"),
    ).toBeNull();

    expect(setItemSpy).toHaveBeenCalledTimes(1);

    const stored = JSON.parse(
      window.localStorage.getItem("omnyo.seen-recent-skills.v1")!,
    ) as Record<string, number>;

    expect(Object.keys(stored)).toEqual(["user:blitz-seo"]);
  });

  it("opens Find skills on mousedown without double-firing on click", () => {
    const open = vi.fn();

    render(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [] },
        }}
        commandQuery="deploy"
        selectedIndex={-1}
        findSkills={{ selected: true, open }}
        onApply={vi.fn()}
      />,
    );

    expect(
      screen.getByText("No installed skills matching “deploy”"),
    ).toBeTruthy();

    const button = screen.getByRole("button", { name: "Find skills" });

    const mouseDownEvent = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });

    const allowed = button.dispatchEvent(mouseDownEvent);

    expect(allowed).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);

    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("shows empty command state when Find skills is available with blank query", () => {
    render(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [] },
        }}
        commandQuery=""
        selectedIndex={-1}
        findSkills={{ selected: true, open: vi.fn() }}
        onApply={vi.fn()}
      />,
    );

    expect(screen.getByText("No installed commands or skills")).toBeTruthy();
  });

  it("highlights the active option with system accent tokens and calls onSelect on mouse pointerMove", () => {
    const first: ProviderCommandSuggestion = {
      kind: "command",
      name: "plan",
      source: "command",
      origin: "builtin",
      description: "Plan work",
      argumentHint: null,
    };

    const second: ProviderCommandSuggestion = {
      kind: "command",
      name: "review",
      source: "skill",
      origin: "user",
      description: "Review diff",
      argumentHint: null,
    };

    const onSelect = vi.fn();

    render(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [first, second] },
        }}
        selectedIndex={0}
        onSelect={onSelect}
        onApply={vi.fn()}
      />,
    );

    const firstButton = screen.getByRole("option", { name: /plan/ });
    const secondButton = screen.getByRole("option", { name: /review/ });

    expect(firstButton.getAttribute("aria-selected")).toBe("true");
    expect(firstButton.getAttribute("data-selected")).toBe("true");
    expect(firstButton.className).toContain("bg-(--system-accent)");
    expect(firstButton.className).toContain(
      "text-(--system-accent-foreground)",
    );
    expect(firstButton.className).not.toContain("bg-state-active");
    expect(secondButton.getAttribute("data-selected")).toBeNull();

    fireEvent.pointerMove(secondButton, { pointerType: "touch" });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.pointerMove(firstButton, { pointerType: "mouse" });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.pointerMove(secondButton, { pointerType: "mouse" });
    expect(onSelect).toHaveBeenCalledWith(second);
  });

  it("highlights Find skills with system accent tokens and fires onSelect on mouse pointerMove", () => {
    const onSelect = vi.fn();

    const { rerender } = render(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [] },
        }}
        commandQuery=""
        selectedIndex={-1}
        findSkills={{ selected: false, open: vi.fn(), onSelect }}
        onApply={vi.fn()}
      />,
    );

    const button = screen.getByRole("button", { name: "Find skills" });
    expect(button.getAttribute("data-selected")).toBeNull();

    fireEvent.pointerMove(button, { pointerType: "touch" });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.pointerMove(button, { pointerType: "mouse" });
    expect(onSelect).toHaveBeenCalledTimes(1);

    rerender(
      <MentionMenu
        state={{
          trigger: "command",
          state: { kind: "results", suggestions: [] },
        }}
        commandQuery=""
        selectedIndex={-1}
        findSkills={{ selected: true, open: vi.fn(), onSelect }}
        onApply={vi.fn()}
      />,
    );

    expect(button.getAttribute("data-selected")).toBe("true");
    expect(button.className).toContain("bg-(--system-accent)");
    expect(button.className).toContain("text-(--system-accent-foreground)");
  });
});
