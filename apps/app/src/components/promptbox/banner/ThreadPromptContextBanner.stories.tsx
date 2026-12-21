import { useState, type ReactNode } from "react";
import {
  ThreadPromptContextBanner,
  type ThreadPromptArchivedSection,
  type ThreadPromptContextBannerExpandedSection,
  type ThreadPromptEnvironmentGoneSection,
  type ThreadPromptParentThreadSection,
} from "@/components/promptbox/banner/ThreadPromptContextBanner";
import { StoryCard, StoryRow } from "../../../../.ladle/story-card";

export default {
  title: "promptbox/banner/Context Banner",
};

const noop = () => {};

type PromptStageSize = "desktop" | "mobile";

function PromptStage({
  children,
  size,
}: {
  children: ReactNode;
  size: PromptStageSize;
}) {
  return (
    <div
      data-promptbox-shell=""
      className={size === "desktop" ? "min-w-0 flex-1" : "w-[20rem] shrink-0"}
    >
      {children}
    </div>
  );
}

const parentThreadFixture: ThreadPromptParentThreadSection = {
  parentThreadTitle: "Parent thread",
  href: "/projects/proj-1/threads/thr_parent_demo",
  relationship: "parent",
};

const forkedFromFixture: ThreadPromptParentThreadSection = {
  parentThreadTitle: "Investigate flaky test",
  href: "/projects/proj-1/threads/thr_source_demo",
  relationship: "fork",
};

interface RowConfig {
  archived?: ThreadPromptArchivedSection | null;
  environmentGone?: ThreadPromptEnvironmentGoneSection | null;
  parentThread?: ThreadPromptParentThreadSection | null;
  initiallyExpandedSection?: ThreadPromptContextBannerExpandedSection | null;
}

function ContextBannerPreview({
  archived = null,
  environmentGone = null,
  parentThread = null,
  initiallyExpandedSection = null,
  size,
}: RowConfig & { size: PromptStageSize }) {
  const [expandedSection, setExpandedSection] =
    useState<ThreadPromptContextBannerExpandedSection | null>(
      initiallyExpandedSection,
    );

  return (
    <PromptStage size={size}>
      <ThreadPromptContextBanner
        archivedSection={archived}
        environmentGoneSection={environmentGone}
        parentThreadSection={parentThread}
        continuedInSection={null}
        expandedSection={expandedSection}
        onToggleSection={(next) =>
          setExpandedSection((previous) => (previous === next ? null : next))
        }
      />
    </PromptStage>
  );
}

function Row(props: RowConfig) {
  return (
    <div className="flex w-full min-w-0 items-start gap-3 overflow-x-auto">
      <ContextBannerPreview {...props} size="desktop" />
      <ContextBannerPreview {...props} size="mobile" />
    </div>
  );
}

const archivedFixture: ThreadPromptArchivedSection = {
  archivedAt: 1_731_456_000_000,
  onUnarchive: noop,
};

const destroyedEnvironmentFixture: ThreadPromptEnvironmentGoneSection = {
  status: "destroyed",
};

const restorableEnvironmentFixture: ThreadPromptEnvironmentGoneSection = {
  status: "destroyed",
  onRestore: noop,
};

export function Overview() {
  return (
    <StoryCard>
      <StoryRow
        label="archived thread"
        hint="archive icon + 'Thread is archived' with a filled unarchive action pinned to the far right"
      >
        <Row archived={archivedFixture} />
      </StoryRow>
      <StoryRow
        label="archived + child thread"
        hint="archived row plus parent context; action is hidden because archived is not the only segment"
      >
        <Row archived={archivedFixture} parentThread={parentThreadFixture} />
      </StoryRow>
      <StoryRow
        label="environment archived"
        hint="the workspace is unavailable"
      >
        <Row environmentGone={destroyedEnvironmentFixture} />
      </StoryRow>
      <StoryRow
        label="environment archived (restorable)"
        hint="the workspace can be rebuilt on its branch, so a filled restore action is pinned to the far right"
      >
        <Row environmentGone={restorableEnvironmentFixture} />
      </StoryRow>
      <StoryRow
        label="environment archived + child thread"
        hint="archived-environment row plus parent context"
      >
        <Row
          environmentGone={destroyedEnvironmentFixture}
          parentThread={parentThreadFixture}
        />
      </StoryRow>
      <StoryRow label="child thread (alone)" hint="inline parent link">
        <Row parentThread={parentThreadFixture} />
      </StoryRow>
      <StoryRow
        label="forked thread (alone)"
        hint={'renders "Forked from …" instead of "Child of …"'}
      >
        <Row parentThread={forkedFromFixture} />
      </StoryRow>
    </StoryCard>
  );
}

export const MachineRemovalHistory = () => (
  <StoryCard>
    <StoryRow label="Machine removed">
      <Row environmentGone={{ status: "removed" }} />
    </StoryRow>
    <StoryRow label="Removal in progress">
      <Row environmentGone={{ status: "removing" }} />
    </StoryRow>
    <StoryRow label="Cleanup failed">
      <Row environmentGone={{ status: "cleanup-failed" }} />
    </StoryRow>
  </StoryCard>
);
