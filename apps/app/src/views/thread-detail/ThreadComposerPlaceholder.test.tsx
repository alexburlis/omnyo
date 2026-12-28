// @vitest-environment jsdom

import { emptyPromptDraftState } from "@omnyo/client-core";
import {
  makeThreadWithRuntime,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ComposerPanel,
  ComposerPanelsProvider,
} from "@/components/promptbox/ComposerPanels";
import { sharingVisibilityQueryKey } from "@/hooks/cache-owners/sharing-cache-owner";
import {
  rememberComposerBoxHeight,
  rememberReadOnlyFooterHeight,
  resetComposerFooterHeightMemoryForTest,
} from "@/lib/composer-footer-height-memory";
import { ThreadComposerPlaceholder } from "./ThreadComposerPlaceholder";

const thread = makeThreadWithRuntime({ id: "thr_open" });

const empty = emptyPromptDraftState();

const props = {
  threadId: thread.id,
  hasComposer: true,
  isCompactViewport: true,
  isCoarsePointer: true,
  isRoomyPane: true,
  includePanelsSlot: true,
};

const reply = {
  thread,
  hasTeam: false,
  draft: {
    getCurrent: () => empty,
    subscribe: () => () => {},
  },
};

afterEach(() => {
  cleanup();
  resetComposerFooterHeightMemoryForTest();
});

describe("ThreadComposerPlaceholder", () => {
  it("shows a non-interactive hint immediately and uses the same status wording as the editor", () => {
    const client = new QueryClient();

    const view = render(
      <QueryClientProvider client={client}>
        <ThreadComposerPlaceholder {...props} reply={reply} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Ask a follow-up")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    view.rerender(
      <QueryClientProvider client={client}>
        <ThreadComposerPlaceholder
          {...props}
          isCompactViewport={false}
          reply={{ ...reply, thread: { ...thread, status: "stopping" } }}
        />
      </QueryClientProvider>,
    );

    expect(
      screen.getByText("Queue a message to run after the stop"),
    ).toBeTruthy();
  });

  it("does not paint an empty-editor hint over a draft or an archive suggestion", () => {
    const client = new QueryClient();
    const saved = { ...empty, text: "my unfinished reply" };

    const view = render(
      <QueryClientProvider client={client}>
        <ThreadComposerPlaceholder
          {...props}
          reply={{
            ...reply,
            draft: { ...reply.draft, getCurrent: () => saved },
          }}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("status").textContent).toBe("");

    const work = makeThreadWorkSummary({
      primary: {
        label: "ready-to-archive",
        reason: { code: "complete", text: "Done" },
      },
      archive: { eligible: true, recommended: true, reason: "Done" },
    });

    view.rerender(
      <QueryClientProvider client={client}>
        <ThreadComposerPlaceholder
          {...props}
          reply={{ ...reply, thread: { ...thread, work } }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("only hints for shared chats with known write access, without starting requests", () => {
    const client = new QueryClient();

    const shell = () => (
      <QueryClientProvider client={client}>
        <ThreadComposerPlaceholder
          {...props}
          reply={{ ...reply, hasTeam: true }}
        />
      </QueryClientProvider>
    );

    const view = render(shell());
    expect(screen.getByRole("status").textContent).toBe("");
    expect(client.getQueryCache().getAll()).toHaveLength(0);

    const key = sharingVisibilityQueryKey("thread", thread.id);
    client.setQueryData(key, { effectivePermission: "comment" });
    view.rerender(shell());
    expect(screen.getByRole("status").textContent).toBe("");
    client.setQueryData(key, { effectivePermission: "edit" });
    view.rerender(shell());
    expect(screen.getByText("Ask a follow-up")).toBeTruthy();
  });

  it("reserves the remembered compact height around the shared panel strip and keeps archived controls separate", () => {
    const bucket = { compact: true, coarse: true, roomy: true };
    rememberComposerBoxHeight(thread.id, bucket, 144);
    rememberReadOnlyFooterHeight(thread.id, bucket, 51);

    const view = render(
      <ComposerPanelsProvider>
        <ComposerPanel title="Goal" icon={null}>
          Progress
        </ComposerPanel>
        <ThreadComposerPlaceholder {...props} />
      </ComposerPanelsProvider>,
    );

    const shell = view.container.querySelector<HTMLElement>(
      "[data-composer-prompt-placeholder]",
    );

    expect(shell?.style.minHeight).toBe("144px");
    expect(screen.getByRole("status").style.minHeight).toBe("");
    const toggle = screen.getByRole("button", { name: "Goal" });
    expect(toggle.closest("[data-composer-placeholder-strip]")).toBeTruthy();

    view.rerender(<ThreadComposerPlaceholder {...props} hasComposer={false} />);

    const controls = screen.getByRole("status", {
      name: "Loading chat controls",
    });

    expect(controls.style.minHeight).toBe("51px");
    expect(
      view.container.querySelector("[data-composer-prompt-placeholder]"),
    ).toBeNull();
  });
});
