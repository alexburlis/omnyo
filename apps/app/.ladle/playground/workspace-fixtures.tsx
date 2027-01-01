import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  PERSONAL_PROJECT_ID,
  type InboxEntry,
  type InboxSnapshot,
} from "@omnyo/domain";
import type { ThreadConversationOutlineResponse } from "@omnyo/server-contract";
import { INBOX_SNAPSHOT_QUERY_KEY } from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import {
  archivedThreadsListQueryKey,
  shelvedThreadsListQueryKey,
  sidebarNavigationQueryKey,
  threadConversationOutlineQueryKey,
  threadDetailBootstrapQueryKey,
  threadQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { getThreadRoutePath } from "@/lib/route-paths";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { SHELL_STORY_NAVIGATION } from "../sidebar-shell-fixtures";
import { makeThreadListEntry } from "../story-fixtures";
import { installStoryApiResponses } from "../story-shell-stubs";
import { inboxProjects, sampleRunMs, type Chat } from "./inbox";
import { Recording } from "./reply";

const start = Date.now();

const recordingLanguage = "playground-recording";

export function workspaceId(chat: Pick<Chat, "id">) {
  return `thr_workspace_${chat.id}`;
}

export function projectId(name: string) {
  return name === "No project"
    ? PERSONAL_PROJECT_ID
    : `proj_${name.toLowerCase().replace(/\W+/g, "_")}`;
}

export function workspacePath(chat: Chat) {
  return getThreadRoutePath({
    projectId: projectId(chat.project),
    threadId: workspaceId(chat),
  });
}

function activityAt(chat: Chat) {
  const age = Number.parseInt(chat.time, 10) || 0;

  const minutes = chat.time.endsWith("h")
    ? age * 60
    : chat.time.endsWith("d")
      ? age * 1440
      : age;

  return start - minutes * 60_000 + (chat.flow?.messages.length ?? 0);
}

export function listEntry(chat: Chat) {
  const at = activityAt(chat);
  const phase = chat.flow?.phase;

  const status =
    phase === "Working" ? "active" : phase === "Failed" ? "error" : "idle";

  return makeThreadListEntry({
    id: workspaceId(chat),
    title: chat.title,
    titleFallback: chat.title,
    projectId: projectId(chat.project),
    parentThreadId:
      chat.parent === undefined ? null : workspaceId({ id: chat.parent }),
    archivedAt: chat.archived ? at : null,
    shelvedAt: chat.flow?.shelf ? at : null,
    pinnedAt: chat.pinned ? at : null,
    hasPendingInteraction: phase === "Needs you",
    latestAttentionAt: at,
    lastMessageAt: at,
    lastReadAt: chat.flow?.unread ? at - 1 : at,
    updatedAt: at,
    createdAt: at - 60_000,
    queuedWork: phase === "Waiting" ? "waiting" : "none",
    status,
    runtime: { displayStatus: status },
  });
}

function inboxSnapshot(threads: Chat[]): InboxSnapshot {
  const snapshot: InboxSnapshot = {
    revision: "workspace",
    generatedAt: start,
    lastMove: null,
    inbox: [],
    running: [],
    waiting: [],
    shelf: [],
    counts: {
      needsYou: 0,
      questions: 0,
      running: 0,
      waiting: 0,
      inbox: 0,
      nextBackAt: null,
      onYou: [],
    },
  };

  for (const chat of threads) {
    const { flow } = chat;

    if (!flow || chat.archived) continue;
    const threadId = workspaceId(chat);
    const failed = flow.phase === "Failed";
    const optional = flow.request === "optional";
    const question = flow.phase === "Needs you";

    const view =
      flow.phase === "Working"
        ? "running"
        : flow.phase === "Waiting"
          ? "waiting"
          : "inbox";

    const state = question
      ? "needs-you"
      : failed
        ? "failed"
        : view === "running"
          ? "working"
          : view === "waiting"
            ? "waiting"
            : "finished";

    const shelved = Boolean(flow.shelf && !question && !failed);

    const item: InboxEntry = {
      threadId,
      title: chat.title,
      projectId: projectId(chat.project),
      automationId: flow.bot ? "automation_" + threadId : null,
      state,
      view,
      shelved,
      sortAt: activityAt(chat),
      reason: {
        kind: failed ? "failure" : question ? "question" : "recap",
        text: flow.summary,
        threadId,
      },
      recap: flow.summary,
      archiveReady: false,
      optionalQuestion: optional
        ? { id: "screenshots", label: flow.summary, threadId }
        : null,
      pendingResults: 0,
      card: null,
      waiting: null,
      running:
        view === "running" ? { label: flow.summary, progress: null } : null,
      incident: null,
      runs: null,
      latch: "workspace_" + threadId,
    };

    snapshot[shelved ? "shelf" : view].push(item);

    if (!shelved) snapshot.counts[view]++;

    if (question || failed || (optional && !shelved))
      snapshot.counts.needsYou++;

    if (question) snapshot.counts.questions++;
  }

  return snapshot;
}

function timeline(chat: Chat) {
  const threadId = workspaceId(chat);
  const rows: ReturnType<typeof conversationRow>[] = [];
  let turn = 0;

  const lastMessage = chat.flow?.messages.length
    ? "run-" + (chat.flow.messages.length - 1)
    : "u-main";

  function add(
    id: string,
    role: "user" | "assistant",
    text: string,
    files?: string[],
  ) {
    if (!text && !files?.length) return;

    if (role === "user") turn++;
    const seq = rows.length + 1;

    const at =
      id === lastMessage && chat.flow?.finishAt
        ? chat.flow.finishAt - sampleRunMs
        : start - 60_000 + seq;

    rows.push(
      conversationRow({
        id,
        threadId,
        role,
        seq,
        text,
        startedAt: at,
        createdAt: at,
        turnId: threadId + ":turn:" + turn,
        attachments: files?.length
          ? {
              webImages: 0,
              localImages: 0,
              localFiles: files.length,
              imageUrls: [],
              localImagePaths: [],
              localFilePaths: files,
              localFileDetails: files.map((name) => ({
                name,
                path: name,
                sizeBytes: null,
              })),
            }
          : null,
      }),
    );
  }

  add("u-main", "user", chat.prompt, chat.attachments);

  add("a-main", "assistant", chat.reply);

  if (chat.flow && chat.id === 2 && !chat.attachments) {
    add(
      "pilot-card",
      "assistant",
      "```" + recordingLanguage + "\npreview\n```",
    );
    add("u-screen", "user", "What happens on smaller screens?");
    add(
      "a-screen",
      "assistant",
      "```playground-sizes\nsizes\n```\n\n**The waveform shrinks first.** The timer and both buttons keep their size. At 390 px, the overlay still has 16 px of clearance on each side.\n\nYou can pause the preview to see how the waveform settles.",
    );
  }

  chat.sent.forEach((text, index) => add("u-sent-" + index, "user", text));
  chat.flow?.messages.forEach(({ from, text }, index, messages) => {
    if (
      from === "assistant" &&
      !chat.archived &&
      (chat.flow?.phase === "Needs you" || chat.flow?.request === "optional") &&
      index === messages.length - 1
    )
      return;
    add("run-" + index, from, text);
  });

  return makeThreadTimelineResponse({
    rows,
    maxSeq: rows.length,
    timelinePage: { returnedSegmentCount: turn },
  });
}

type Responses = Record<string, unknown>;

function seedTimeline(client: QueryClient, responses: Responses, chat: Chat) {
  const id = workspaceId(chat);
  const data = timeline(chat);
  responses["/api/v1/threads/" + id + "/timeline"] = data;
  client.setQueryData(threadTimelineQueryKey(id), data);

  for (const role of ["user", "assistant"] as const) {
    const outline: ThreadConversationOutlineResponse = {
      maxSeq: data.maxSeq,
      items: data.rows.flatMap((row) =>
        row.kind === "conversation" &&
        row.role === role &&
        row.id !== "pilot-card"
          ? [
              {
                id: row.id,
                role,
                preview: row.text,
                attachmentSummary: row.attachments
                  ? { imageCount: 0, fileCount: row.attachments.localFiles }
                  : null,
              },
            ]
          : [],
      ),
    };

    client.setQueryData(threadConversationOutlineQueryKey(id, role), outline);
  }
}

function sameRecord(a: Chat, b: Chat | undefined) {
  return (
    b &&
    a.id === b.id &&
    a.archived === b.archived &&
    a.title === b.title &&
    a.project === b.project &&
    a.time === b.time &&
    a.parent === b.parent &&
    a.pinned === b.pinned &&
    a.flow === b.flow &&
    a.queue === b.queue &&
    a.attachments === b.attachments &&
    a.sent === b.sent &&
    a.reply === b.reply &&
    a.prompt === b.prompt
  );
}

function seed(
  client: QueryClient,
  responses: Responses,
  threads: Chat[],
  previous: Chat[],
) {
  const entries = threads.map(listEntry);
  const byId = new Map(previous.map((chat) => [chat.id, chat]));

  const projects = new Set([
    ...inboxProjects,
    ...threads.map((chat) => chat.project),
  ]);

  projects.delete("No project");
  const open = entries.filter((item) => item.archivedAt === null);

  const inProject = (id: string) =>
    open.filter((item) => item.projectId === id);

  const navigation = makeSidebarBootstrapResponse({
    projects: Array.from(projects, (name) => {
      const id = projectId(name);

      const project = SHELL_STORY_NAVIGATION.projects.find(
        (item) => item.id === id,
      );

      return makeProjectWithThreadsResponse({
        ...project,
        id,
        name,
        threads: inProject(id),
      });
    }),
    personalProject: {
      ...SHELL_STORY_NAVIGATION.personalProject,
      threads: inProject(PERSONAL_PROJECT_ID),
    },
  });

  const inbox = inboxSnapshot(threads);
  responses["/api/v1/sidebar-bootstrap"] = navigation;
  responses["/api/v1/inbox"] = inbox;
  client.setQueryData(sidebarNavigationQueryKey(), navigation);
  client.setQueryData(INBOX_SNAPSHOT_QUERY_KEY, inbox);
  client.setQueryData(archivedThreadsListQueryKey({}), {
    pages: [entries.filter((item) => item.archivedAt !== null)],
    pageParams: [0],
  });
  client.setQueryData(shelvedThreadsListQueryKey(), {
    pages: [open.filter((item) => item.shelvedAt !== null)],
    pageParams: [0],
  });

  for (const [index, chat] of threads.entries()) {
    const old = byId.get(chat.id);

    if (sameRecord(chat, old)) continue;
    const id = workspaceId(chat);
    const base = "/api/v1/threads/" + id;

    const thread = makeThreadResponse({
      ...entries[index]!,
      canSpawnChild: false,
      queuedMessageCount: chat.queue?.length ?? 0,
    });

    responses[base] = thread;
    responses[base + "/tabs"] = {
      revision: 1,
      tabs: [{ id: "thread-info:thread-info:none", kind: "thread-info" }],
    };
    responses[base + "/waits"] = { waitingChatIds: [], waits: [] };
    responses[base + "/default-execution-options"] = null;

    for (const key of ["interactions", "queued-messages", "prompt-history"])
      responses[base + "/" + key] = [];
    client.setQueryData(threadQueryKey(id), thread);
    client.setQueryData(threadDetailBootstrapQueryKey(id), thread);

    if (
      !old ||
      old.archived !== chat.archived ||
      old.prompt !== chat.prompt ||
      old.reply !== chat.reply ||
      old.attachments !== chat.attachments ||
      old.sent !== chat.sent ||
      old.flow?.messages !== chat.flow?.messages
    )
      seedTimeline(client, responses, chat);
  }
}

export function WorkspaceFixtures({
  threads,
  children,
}: {
  threads: Chat[];
  children: ReactNode;
}) {
  const client = useQueryClient();
  const [responses] = useState<Responses>(() => ({}));
  const [ready, setReady] = useState(false);
  const previous = useRef<Chat[] | null>(null);

  const pilot = threads.find(
    (chat) => chat.id === 2 && chat.flow && !chat.attachments,
  );

  const [initialPilot] = useState(pilot);

  useLayoutEffect(() => {
    if (!initialPilot) return;

    function Sizes() {
      return (
        <details className="text-[13px] text-muted-foreground">
          <summary className="cursor-pointer">Checked 3 window sizes</summary>
          <p className="mt-1 border-l pl-3">
            Desktop · 1440 × 900
            <br />
            Compact · 1024 × 768
            <br />
            Narrow · 390 × 844
          </p>
        </details>
      );
    }

    function Pilot() {
      return initialPilot ? <Recording chat={initialPilot} /> : null;
    }

    setPluginSlotRegistrations(
      recordingLanguage,
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "sizes", languages: ["playground-sizes"], component: Sizes },
          { id: "recording", languages: [recordingLanguage], component: Pilot },
        ],
      }),
    );

    return () => removePluginSlotRegistrations(recordingLanguage);
  }, [initialPilot]);

  useLayoutEffect(() => installStoryApiResponses(responses), [responses]);
  useLayoutEffect(() => {
    const old = previous.current;

    if (
      old &&
      old.length === threads.length &&
      threads.every((chat, index) => sameRecord(chat, old[index]))
    )
      return;
    seed(client, responses, threads, old ?? []);
    previous.current = threads;
    setReady(true);
  }, [client, responses, threads]);

  return ready ? children : null;
}
