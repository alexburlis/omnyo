import {
  act,
  cleanup,
  fireEvent,
  isInaccessible,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadPluginApp,
  renderSlot,
  type CapturedPluginApp,
  type PluginRpcTestHandlers,
  type PluginSdkTestFakes,
} from "@omnyo/plugin-sdk/testing/app";
import {
  definePluginApp,
  useComposer,
  useSdk,
  experimental_useAppNavigate,
  type ExperimentalThreadCompanionPlacement,
  type PluginSidebarThread,
  type PluginSdkApp,
} from "@omnyo/plugin-sdk/app";
import { setupGlance } from "../app";
import { cardPresentation } from "../components/presentation";
import { finishedSubtitles } from "../components/subtitles";
import { viewsFromSnapshot } from "../components/inbox-views";
import { GlanceCard } from "../components/card";
import {
  cardSchema,
  realtimeChannel,
  type CardDiff,
  type CardIndexEntry,
  type CardView,
  type GlanceRpcContract,
} from "../contract";
import { useState } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  READINESS_ENDED_EVENT,
  READINESS_EVENT,
  READINESS_REQUEST_EVENT,
  useNotReadyAction,
} from "../components/readiness";

function tidyApp(initial: { threadIds: string[]; revision: number; stale?: boolean }) {
  let current = initial;
  const send = () => window.dispatchEvent(new CustomEvent(READINESS_EVENT, { detail: current }));
  window.addEventListener(READINESS_REQUEST_EVENT, send);

  return {
    mark(next: { threadIds: string[]; revision: number; stale?: boolean }) {
      current = next;
      send();
    },
    unload() {
      window.removeEventListener(READINESS_REQUEST_EVENT, send);
      window.dispatchEvent(new Event(READINESS_ENDED_EVENT));
    },
  };
}

let app: CapturedPluginApp;

let phoneViewport = false;

beforeAll(async () => {
  app = await loadPluginApp(() => import("../app"));
});

beforeEach(() => {
  phoneViewport = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: phoneViewport && query === "(max-width: 767px)",
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function placeToolbarPill(pill: HTMLElement) {
  // INVARIANT: Detached triggers must hide the card. JSDOM has no layout.
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1024);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(768);
  vi.spyOn(pill, "getBoundingClientRect").mockReturnValue(new DOMRect(80, 8, 96, 24));
}

interface FixtureData {
  view: CardView | null;
  conversationSeq: number;
  diff: CardDiff;
  cards: CardIndexEntry[];
  indexFails: boolean;
}

function fixtures() {
  const card = cardSchema.parse({
    goal: "Ship the redesigned preview",
    headline: "Ready to review the preview",
    status: "needs-you",
    phase: "test",
    facts: [{ label: "Checks", value: "12 passed", tone: "positive" }],
    deliverables: [
      {
        title: "Preview [desktop]",
        href: "/Users/me/Preview One.html",
        meta: "Desktop and narrow layouts",
      },
    ],
    proof: [
      { kind: "reproduced", claim: "The preview renders", command: "pnpm test", eventSeq: 42 },
      { kind: "inspected", claim: "The layout is compact", ref: "components/card.tsx" },
    ],
    next: "Sam selects the release scope",
  });

  const view: CardView = {
    threadId: "thr_one",
    revision: 2,
    updatedAt: Date.now(),
    source: "cli",
    staleSince: null,
    card,
    proofs: [
      {
        index: 0,
        linked: true,
        eventSeq: 42,
        command: "pnpm test",
        status: "completed",
        exitCode: 0,
        cwd: "/workspace",
        excerpt: "12 tests passed",
        excerptUnavailable: false,
      },
    ],
  };

  const diff: CardDiff = {
    seenRevision: 1,
    revision: 2,
    conversationSeq: 55,
    changes: [
      {
        field: "headline",
        label: "Headline",
        before: "Checking the preview",
        after: card.headline,
      },
    ],
    newReplies: 3,
    moreActivity: false,
  };

  const entry: CardIndexEntry = {
    threadId: view.threadId,
    revision: view.revision,
    updatedAt: view.updatedAt,
    status: card.status,
    phase: card.phase,
    goal: card.goal ?? null,
    headline: card.headline,
    sidebarSummary: null,
    blocker: null,
    next: card.next ?? null,
    facts: card.facts,
    visuals: [],
    stale: false,
    unseen: true,
  };

  const data: FixtureData = {
    view,
    conversationSeq: 55,
    diff,
    cards: [entry],
    indexFails: false,
  };

  const rpc: PluginRpcTestHandlers<GlanceRpcContract> = {
    "servers.index": () => ({ shelves: [] }),
    "servers.remember": () => ({ active: [], recent: null }),
    "servers.read": () => ({ active: [], recent: null }),
    "servers.restart": () => ({ active: [], recent: null }),
    "card.read": () => ({ view: data.view }),
    "card.get": () => ({ view: data.view, conversationSeq: data.conversationSeq }),
    "card.diff": () => ({ ...data.diff, conversationSeq: data.conversationSeq }),
    "card.markSeen": () => ({ ok: true }),
    "cards.index": () => {
      if (data.indexFails) throw new Error("Disconnected");

      return { cards: data.cards };
    },
  };

  return { data, rpc, view, entry };
}

function companion() {
  const registration = app.threadCompanions[0];

  if (registration === undefined) throw new Error("Glance thread companion is not registered");

  return registration;
}

function composerReadiness() {
  const registration = app.composerCustomizations
    .find((entry) => entry.id === "glance-ready")
    ?.banners?.find((entry) => entry.id === "ready");

  if (registration === undefined) throw new Error("Composer readiness badge is not registered");

  return registration;
}

function companionProps(placement: ExperimentalThreadCompanionPlacement) {
  return { threadId: "thr_one", projectId: "proj_one", placement };
}

function InlineCompanion() {
  const composer = useComposer();
  const Companion = companion().component;

  if (composer.scope.kind !== "thread") return null;

  return <Companion threadId={composer.scope.threadId} projectId="proj_one" placement="inline" />;
}

function inlineCard() {
  return { component: InlineCompanion };
}

function GlanceStatusSurfaces({ showComposer = true }: { showComposer?: boolean }) {
  const ComposerBanner = composerReadiness().component;

  return (
    <div data-app-composer="">
      <style>{readFileSync(resolve(process.cwd(), "components/glance.css"), "utf8")}</style>
      <InlineCompanion />
      {showComposer ? <ComposerBanner /> : null}
    </div>
  );
}

function ComposerWithPanel({ compact = false }: { compact?: boolean }) {
  const Companion = companion().component;
  const Banner = composerReadiness().component;

  const [open, setOpen] = useState(false);

  return (
    <div data-app-composer="">
      <style>{readFileSync(resolve(process.cwd(), "components/glance.css"), "utf8")}</style>
      <Companion
        {...companionProps("inline")}
        experimental_panel={({ title, status, summary, children }) => (
          <div data-composer-panels="" data-composer-panels-compact={compact || undefined}>
            {open ? <section aria-label={title}>{children}</section> : null}
            <button
              type="button"
              aria-label={title}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {status}
              <span data-panel-summary="" hidden={compact}>
                {summary}
              </span>
            </button>
          </div>
        )}
      />
      <Banner />
    </div>
  );
}

function cardToggle() {
  return screen.getByRole("button", { name: "Chat card" });
}

function minimize() {
  expect(cardToggle().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(cardToggle());
}

const foreignRowStatus = { icon: "Server", label: "Resources job", tone: "running" } as const;

interface TidyState {
  ids: string[];
  fails: boolean;
}

function tidy(state: TidyState): PluginSdkTestFakes {
  return {
    plugins: {
      async callRpc(args) {
        if (state.fails) throw new Error("Tidy is unavailable");
        expect({ pluginId: args.pluginId, method: args.method }).toEqual({
          pluginId: "tidy",
          method: "ready_ids",
        });

        return args.outputSchema.parse({ threadIds: state.ids, revision: 1 });
      },
    },
  };
}

type GlanceRpc = PluginRpcTestHandlers<GlanceRpcContract>;

type SlotExtra = Omit<NonNullable<Parameters<typeof renderSlot>[2]>, "rpc">;

function renderInline(rpc: GlanceRpc, extra: SlotExtra = {}, threadId = "thr_one") {
  return renderSlot(
    inlineCard(),
    {},
    { rpc, composer: { scope: { kind: "thread", threadId } }, ...extra },
  );
}

function renderCard(
  rpc: GlanceRpc,
  live: PluginSidebarThread | PluginSidebarThread[],
  extra: SlotExtra = {},
  threadId = Array.isArray(live) ? (live[0]?.id ?? "thr_one") : live.id,
) {
  return renderSlot(
    { component: GlanceCard },
    { threadId },
    { rpc, sidebarThreads: { threads: Array.isArray(live) ? live : [live] }, ...extra },
  );
}

function renderOverview(
  rpc: GlanceRpc,
  threads: PluginSidebarThread | PluginSidebarThread[] = thread("thr_one"),
  extra: SlotExtra = {},
) {
  return renderSlot(
    page(),
    { subPath: "" },
    { rpc, sidebarThreads: { threads: Array.isArray(threads) ? threads : [threads] }, ...extra },
  );
}

function renderPlacement(
  placement: ExperimentalThreadCompanionPlacement,
  rpc: GlanceRpc,
  extra: SlotExtra = {},
) {
  return renderSlot(companion(), companionProps(placement), { rpc, ...extra });
}

async function withSubtitleObserver(
  run: (
    subtitles: Array<string | null>,
    overlay: NonNullable<CapturedPluginApp["appOverlays"][0]>,
  ) => Promise<void>,
) {
  const script = app.contentScripts[0];
  const overlay = app.appOverlays[0];

  if (script === undefined || overlay === undefined) throw new Error("Subtitle lifecycle missing");
  const subtitles: Array<string | null> = [];

  const dispose = await script.mount({
    pluginId: "glance",
    generation: 1,
    signal: new AbortController().signal,
    experimental_setThreadRowSubtitle: (_threadId: string, subtitle: { text: string } | null) =>
      subtitles.push(subtitle?.text ?? null),
  });

  try {
    await run(subtitles, overlay);
  } finally {
    if (dispose !== undefined) await dispose();
  }
}

function page() {
  const registration = app.navPanels[0];

  if (registration === undefined) throw new Error("Glance page is not registered");

  return registration;
}

type ServerWork = NonNullable<PluginSidebarThread["experimental_work"]>;

function serverWork(
  label: ServerWork["primary"]["label"],
  reason: string,
  next: string[] = [],
): ServerWork {
  return {
    revision: "work-1",
    basis: "basis-1",
    primary: { label, reason: { code: "test", text: reason } },
    activity: [],
    requiredInput: [],
    optionalInput: [],
    failures: [],
    waits: [],
    nextActors: next.map((actor) => ({ kind: "unknown", id: null, label: actor })),
    assessment: {
      availability: "missing",
      reason: "No completion assessment has been prepared.",
      sourceSeq: null,
      suggestion: "unavailable",
      noSuggestionReason: null,
      waitingOn: null,
      ask: null,
      recap: null,
    },
    postponement: null,
    archive: { eligible: false, recommended: false, reason: "The chat is not finished." },
  };
}

function thread(id: string): PluginSidebarThread {
  return {
    id,
    projectId: "proj_one",
    title: id,
    titleFallback: null,
    experimental_subtitle: null,
    experimental_shelvedAt: null,
    experimental_shelfSortKey: null,
    displayTitle: `Chat ${id}`,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    indicator: "open",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/proj_one/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: null,
    lastMessageAt: null,
    latestAttentionAt: 1,
  };
}

describe("Glance user journeys", () => {
  function completedFixture() {
    const fixture = fixtures();
    fixture.data.view = {
      ...fixture.view,
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline: "The completed result is delivered",
        sidebarSummary: "Completed result delivered",
      }),
    };
    fixture.data.diff = { ...fixture.data.diff, changes: [], newReplies: 0 };

    return fixture;
  }

  function completionSdk(): PluginSdkTestFakes {
    return {
      plugins: {
        async callRpc(args) {
          expect(args.pluginId).toBe("tidy");
          expect(args.method).toBe("ready_ids");

          return args.outputSchema.parse({ threadIds: ["thr_one"], revision: 1 });
        },
      },
    };
  }

  function coreArchive(run: () => Promise<void>) {
    return () => [
      {
        key: "omnyo--core/archive",
        pluginId: "omnyo--core",
        group: "lifecycle",
        action: { label: "Archive", icon: "Archive" as const, run },
      },
    ];
  }

  it("completion card hands off to Omnyo's optimistic archive once", async () => {
    const { rpc } = completedFixture();
    const archive = vi.fn(async () => {});

    const slot = renderCard(rpc, [thread("thr_one"), thread("thr_next")], {
      sdk: completionSdk(),
      composer: { scope: { kind: "thread", threadId: "thr_one" } },
      threadActions: coreArchive(archive),
    });

    const button = await screen.findByRole("button", { name: "Archive" });

    expect(cardToggle().contains(button)).toBe(false);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(archive).toHaveBeenCalledTimes(1);
    expect(slot.inspection.navigateCalls).toEqual([]);
    expect(document.querySelector("[data-glance-archived]")).toBeNull();
  });

  it("puts archive actions on the one-line phone card instead of a second readiness row", async () => {
    phoneViewport = true;
    const { rpc } = completedFixture();
    const archive = vi.fn(async () => {});

    function PhoneStack() {
      const Readiness = composerReadiness().component;

      return (
        <>
          <InlineCompanion />
          <Readiness />
        </>
      );
    }

    renderSlot(
      { component: PhoneStack },
      {},
      {
        pluginId: "glance",
        rpc,
        sdk: completionSdk(),
        composer: { scope: { kind: "thread", threadId: "thr_one" } },
        sidebarThreads: { threads: [thread("thr_one")] },
        experimental_threadWork: {
          thr_one: serverWork("ready-to-archive", "The completed result is verified."),
        },
        threadActions: coreArchive(archive),
      },
    );

    const button = await screen.findByRole("button", { name: "Archive" });

    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "Ready to archive" })).toBeNull();
    expect(screen.queryByText("The completed result is verified.")).toBeNull();
    expect(screen.queryByText("The completed result is delivered")).toBeNull();
    expect(cardToggle().contains(button)).toBe(false);
    fireEvent.click(button);
    expect(archive).toHaveBeenCalledTimes(1);
  });

  it("preserves a short Inbox question beside the Open label", async () => {
    const { rpc } = completedFixture();
    const snapshot = statusSnapshot("finished", "Open?");
    snapshot.inbox[0]!.reason.kind = "ask";
    renderCard(rpc, thread("thr_one"), {
      inboxSnapshot: { snapshot },
      sdk: completionSdk(),
    });

    await waitFor(() => expect(cardToggle().textContent).toBe("Open · Open?"));
  });

  it("keeps a fresh result visible when the only Inbox reason is open", async () => {
    const { rpc } = completedFixture();
    const snapshot = statusSnapshot("finished", "open");
    snapshot.inbox[0]!.reason.kind = "recap";
    renderCard(rpc, thread("thr_one"), {
      inboxSnapshot: { snapshot },
      sdk: completionSdk(),
    });

    await waitFor(() =>
      expect(cardToggle().textContent).toBe("Open · The completed result is delivered"),
    );
    fireEvent.click(cardToggle());
    expect(screen.getByText("The completed result is delivered")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Last reported" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("shows Open and the fresh result once when the only Inbox reason is open", async () => {
    const { rpc } = completedFixture();
    const snapshot = statusSnapshot("finished", "open");
    snapshot.inbox[0]!.reason.kind = "recap";
    renderSlot(
      { component: ComposerWithPanel },
      {},
      {
        pluginId: "glance",
        rpc,
        composer: { scope: { kind: "thread", threadId: "thr_one" } },
        sidebarThreads: { threads: [thread("thr_one")] },
        inboxSnapshot: { snapshot },
        sdk: completionSdk(),
      },
    );

    const toggle = () => screen.getByRole("button", { name: "Glance" });

    const visible = (text: string) =>
      screen.queryAllByText(text, { exact: false }).filter((node) => !isInaccessible(node));

    const check = () => {
      expect(visible("Open")).toHaveLength(1);
      expect(visible("The completed result is delivered")).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    };

    await waitFor(check);
    fireEvent.click(toggle());
    expect(screen.getByRole("region", { name: "Glance" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Last reported" })).toBeNull();
    check();
    fireEvent.click(toggle());
    expect(screen.queryByRole("region", { name: "Glance" })).toBeNull();
    check();
  });

  it("shows Open once without a saved result", async () => {
    const { data, rpc } = fixtures();
    data.view = null;
    renderCard(rpc, thread("thr_one"), {
      experimental_threadWork: { thr_one: serverWork("open", " OPEN. ") },
    });

    await waitFor(() => expect(cardToggle().textContent).toBe("Open"));
  });

  it.each([
    ["recap", "Open"],
    ["unassessed", "Unassessed"],
  ] as const)(
    "shows %s instead of a saved completion and its stale archive action",
    async (kind, label) => {
      const { rpc } = completedFixture();
      const snapshot = statusSnapshot("finished", "Review the latest check");
      snapshot.inbox[0]!.reason.kind = kind;
      renderCard(rpc, thread("thr_one"), {
        sdk: completionSdk(),
        inboxSnapshot: { snapshot },
      });
      await waitFor(() =>
        expect(cardToggle().textContent).toBe(`${label} · Review the latest check`),
      );
      expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    },
  );

  it("completion card disappears as soon as new work invalidates readiness", async () => {
    const { rpc } = completedFixture();
    const owner = tidyApp({ threadIds: ["thr_one"], revision: 2 });
    const live = thread("thr_one");

    const slot = renderInline(rpc, {
      sdk: tidy({ ids: [], fails: true }),
      sidebarThreads: { threads: [live] },
    });

    try {
      await screen.findByText("Completed result delivered");
      expect(await screen.findByRole("button", { name: "Archive" })).toBeTruthy();
      live.status = "active";
      live.runtimeStatus = "active";
      slot.rerender(<GlanceCard threadId="thr_one" />);
      expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
      expect(document.querySelector("[data-glance-complete]")).toBeNull();
      expect(cardToggle().getAttribute("data-glance-status")).toBe("working");
      expect(cardToggle().textContent).toBe("Working");
      expect(screen.queryByText("Completed result delivered")).toBeNull();
    } finally {
      cleanup();
      owner.unload();
    }
  });

  it("completion card rejects stale completion and leaves normal expansion intact", async () => {
    const { data, rpc, view } = completedFixture();

    if (data.view === null) throw new Error("Completed fixture is missing");
    data.view = { ...data.view, staleSince: view.updatedAt };
    renderInline(rpc, {
      pluginId: "glance",
      sdk: completionSdk(),
      sidebarThreads: { threads: [thread("thr_one")] },
    });
    await screen.findByText("Completed result delivered");
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    fireEvent.click(cardToggle());
    expect(screen.getByText("The completed result is delivered")).toBeTruthy();
  });

  it.each([
    ["needs-you", null],
    ["blocked", null],
    ["needs-you", "needs-input"],
    ["needs-you", "error"],
    ["needs-you", "unavailable"],
  ] as const)(
    "shows a %s card waiting on %s as muted Waiting across the card and overview without a card revision",
    async (savedStatus, sourceState) => {
      const { data, rpc, view, entry } = fixtures();
      const live = thread("thr_one");
      live.queuedWork = sourceState === null ? "waiting" : "none";
      live.experimental_attention = {
        kind: sourceState === null ? "none" : "dependency-failed",
        requiredCount: 0,
        optionalCount: 0,
        callback:
          sourceState === null
            ? null
            : {
                id: "wait_one",
                threadId: live.id,
                sourceThreadId: "thr_source",
                sourceTitle: "Resources review",
                reason: "Wait for the reviewed result",
                createdAt: 1,
                afterSeq: 0,
                matchText: "review-result",
                sourceState,
              },
      };
      const saved = { ...view.card, status: savedStatus };

      if (savedStatus === "blocked") saved.blocker = "Sam approves the old report";
      data.view = { ...view, card: cardSchema.parse(saved) };
      data.cards = [
        {
          ...entry,
          status: savedStatus,
          blocker: savedStatus === "blocked" ? "Sam approves the old report" : null,
        },
      ];

      const composer = renderInline(rpc, { sidebarThreads: { threads: [live] } });

      await waitFor(() =>
        expect(
          within(composer.container)
            .getByRole("button", { name: "Chat card" })
            .getAttribute("data-glance-status"),
        ).toBe("waiting"),
      );
      expect(within(composer.container).getByText("Waiting").className).toContain(
        "text-muted-foreground",
      );
      fireEvent.click(within(composer.container).getByRole("button", { name: "Chat card" }));
      expect(within(composer.container).queryByText("Sam selects the release scope")).toBeNull();
      expect(within(composer.container).queryByText("Sam approves the old report")).toBeNull();

      const overview = renderOverview(rpc, live);

      await within(overview.container).findByRole("region", { name: "Waiting" });
      expect(within(overview.container).queryByRole("region", { name: "Blocked" })).toBeNull();
      expect(within(overview.container).queryByRole("region", { name: "Needs you" })).toBeNull();
    },
  );

  it.each(["required", "optional"] as const)(
    "keeps independent work active and recognizes its own %s question while a dependency needs input",
    async (mode) => {
      const { rpc } = fixtures();
      const live = thread("thr_one");
      live.runtimeStatus = "active";
      live.status = "active";
      live.experimental_attention = {
        kind: "dependency-failed",
        requiredCount: 0,
        optionalCount: 0,
        callback: {
          id: "wait_one",
          threadId: live.id,
          sourceThreadId: "thr_source",
          sourceTitle: "Resources review",
          reason: "Wait for the reviewed result",
          createdAt: 1,
          afterSeq: 0,
          matchText: "review-result",
          sourceState: "needs-input",
        },
      };

      const slot = renderCard(rpc, live);

      await waitFor(() => expect(cardToggle().getAttribute("data-glance-status")).toBe("working"));
      live.runtimeStatus = "idle";
      live.status = "idle";
      slot.rerender(<GlanceCard threadId="thr_one" />);
      expect(cardToggle().getAttribute("data-glance-status")).toBe("waiting");
      live.experimental_attention = {
        ...live.experimental_attention,
        requiredCount: mode === "required" ? 1 : 0,
        optionalCount: mode === "optional" ? 1 : 0,
      };
      slot.rerender(<GlanceCard threadId="thr_one" />);
      expect(cardToggle().getAttribute("data-glance-status")).toBe("needs-you");
      expect(screen.getByText("A question is open in this chat")).toBeTruthy();
    },
  );

  it("keeps a stale blocker retired after queued work runs and returns idle without a card revision", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      staleSince: view.updatedAt + 1,
      card: cardSchema.parse({
        ...view.card,
        status: "blocked",
        blocker: "Sam approves the old report",
      }),
    };
    const live = thread("thr_one");
    live.queuedWork = "waiting";

    const slot = renderCard(rpc, live);

    await waitFor(() => expect(cardToggle().getAttribute("data-glance-status")).toBe("waiting"));
    const reads = slot.inspection.rpcCalls.length;
    live.runtimeStatus = "active";
    live.status = "active";
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("working");
    live.runtimeStatus = "idle";
    live.status = "idle";
    live.queuedWork = "none";
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("idle");
    expect(screen.queryByText("Sam approves the old report")).toBeNull();
    expect(screen.queryByText("Sam selects the release scope")).toBeNull();
    expect(slot.inspection.rpcCalls).toHaveLength(reads);
  });

  it("follows native answer, queue, activity and failure changes without waiting for another card revision", async () => {
    const { rpc } = fixtures();
    const live = thread("thr_one");
    live.queuedWork = "waiting";
    live.experimental_attention = {
      kind: "required-answer",
      requiredCount: 1,
      optionalCount: 0,
      callback: null,
    };

    const slot = renderCard(rpc, live);

    await waitFor(() => expect(cardToggle().getAttribute("data-glance-status")).toBe("needs-you"));
    const reads = slot.inspection.rpcCalls.length;
    live.experimental_attention = {
      ...live.experimental_attention,
      kind: "none",
      requiredCount: 0,
    };
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("waiting");
    expect(screen.queryByText("Sam selects the release scope")).toBeNull();
    live.runtimeStatus = "active";
    live.status = "active";
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("working");
    live.runtimeStatus = "waiting-for-host";
    live.activity.goals = 1;
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("waiting");
    live.activity.goals = 0;
    live.runtimeStatus = "idle";
    live.status = "idle";
    live.queuedWork = "failed";
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("failed");
    live.experimental_attention = {
      ...live.experimental_attention,
      kind: "required-answer",
      requiredCount: 1,
    };
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("failed");
    live.queuedWork = "none";
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("needs-you");
    expect(screen.queryByText("Sam selects the release scope")).toBeNull();
    live.experimental_attention = {
      ...live.experimental_attention,
      kind: "none",
      requiredCount: 0,
    };
    slot.rerender(<GlanceCard threadId="thr_one" />);
    expect(cardToggle().getAttribute("data-glance-status")).toBe("idle");
    expect(slot.inspection.rpcCalls).toHaveLength(reads);
  });

  it("keeps attention status without a second decision form or composer writes", async () => {
    const { rpc } = fixtures();

    const slot = renderInline(rpc, {
      composer: { scope: { kind: "thread", threadId: "thr_one" }, text: "Existing draft" },
    });

    await screen.findAllByText("Ready to review the preview");
    expect(screen.queryByRole("region", { name: "Your decision" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Web only|All clients/u })).toBeNull();
    minimize();
    fireEvent.click(cardToggle());
    expect(screen.queryByRole("region", { name: "Your decision" })).toBeNull();
    expect(slot.inspection.composer.submits).toEqual([]);
    expect(slot.inspection.composer.text).toBe("Existing draft");
    expect(slot.inspection.composer.inputLocked).toBe(false);
  });

  it("hides a stale needs-you banner and restores a freshly updated status", async () => {
    const { data, rpc, view } = fixtures();

    const slot = renderInline(rpc);

    await screen.findAllByText("Ready to review the preview");
    data.view = { ...view, staleSince: Date.now() };
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 2 });
    await waitFor(() =>
      expect(screen.queryAllByText("Ready to review the preview")).toHaveLength(0),
    );
    data.view = { ...view, revision: 3 };
    data.diff = { ...data.diff, revision: 3 };
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 3 });
    await screen.findAllByText("Ready to review the preview");
  });

  it("keeps a stale card in the overview without claiming a native answer is required", async () => {
    const { data, rpc, entry } = fixtures();
    data.cards = [{ ...entry, stale: true }];
    renderOverview(rpc);
    await screen.findByRole("region", { name: "Idle" });
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  });

  it("loads the route card before the composer mounts and shares the completed read", async () => {
    const { rpc } = fixtures();
    const overlay = app.appOverlays[0];

    if (!overlay) throw new Error("Missing app overlay");

    const early = renderSlot(
      overlay,
      {},
      { rpc, context: { projectId: null, threadId: "early-chat" } },
    );

    await waitFor(() =>
      expect(early.inspection.rpcCalls.some((call) => call.method === "card.read")).toBe(true),
    );
    await act(async () => {});

    const composer = renderInline(rpc, {}, "early-chat");

    expect(screen.getAllByText("Ready to review the preview").length).toBeGreaterThan(0);
    expect(screen.queryByText("Loading Glance…")).toBeNull();
    expect(composer.inspection.rpcCalls.some((call) => call.method === "card.read")).toBe(false);
  });

  it("opens a ready chat's card in its final shape without refetching Tidy readiness", async () => {
    const { data, rpc } = fixtures();
    data.view = {
      ...data.view!,
      threadId: "thr_two",
      card: cardSchema.parse({ status: "done", phase: "done", headline: "Delivered" }),
    };

    let readyCalls = 0;

    const sdk: PluginSdkTestFakes = {
      plugins: {
        async callRpc(args) {
          readyCalls += 1;

          return args.outputSchema.parse({ threadIds: ["thr_one", "thr_two"], revision: 1 });
        },
      },
    };

    const threads = { threads: [thread("thr_one"), thread("thr_two")] };
    const overlay = app.appOverlays[0];

    if (!overlay) throw new Error("Missing app overlay");

    renderSlot(
      overlay,
      {},
      { rpc, sdk, sidebarThreads: threads, context: { projectId: null, threadId: null } },
    );
    await waitFor(() => expect(readyCalls).toBe(1));
    await act(async () => {});

    renderSlot(
      inlineCard(),
      {},
      {
        rpc,
        sdk,
        sidebarThreads: threads,
        composer: { scope: { kind: "thread", threadId: "thr_two" } },
      },
    );

    const layouts: (string | null)[] = [];
    await waitFor(() => {
      const card = document.querySelector("[data-glance-card]");
      layouts.push(card === null ? null : card.getAttribute("data-glance-complete"));
      expect(card).not.toBeNull();
    });
    expect(layouts.filter((layout) => layout !== null)).toEqual(["true"]);
    expect(readyCalls).toBe(1);
  });

  it("shows a listed ready chat's completion card while its fresh read is still pending", async () => {
    const { data, rpc, entry } = fixtures();
    data.cards = [
      {
        ...entry,
        threadId: "thr_three",
        status: "done",
        phase: "done",
        headline: "Delivered",
        next: null,
      },
    ];

    const pendingRpc: PluginRpcTestHandlers<GlanceRpcContract> = {
      ...rpc,
      "card.read": () => new Promise<never>(() => {}),
    };

    const threads = { threads: [thread("thr_three")] };

    const sdk: PluginSdkTestFakes = {
      plugins: {
        async callRpc(args) {
          return args.outputSchema.parse({ threadIds: ["thr_three"], revision: 1 });
        },
      },
    };

    renderSlot(page(), { subPath: "" }, { rpc: pendingRpc, sdk, sidebarThreads: threads });
    await screen.findAllByText("Delivered");
    cleanup();

    const overlay = app.appOverlays[0];

    if (!overlay) throw new Error("Missing app overlay");

    renderSlot(
      overlay,
      {},
      {
        rpc: pendingRpc,
        sdk,
        sidebarThreads: threads,
        context: { projectId: null, threadId: null },
      },
    );
    await act(async () => {});
    renderSlot(
      inlineCard(),
      {},
      {
        rpc: pendingRpc,
        sdk,
        sidebarThreads: threads,
        composer: { scope: { kind: "thread", threadId: "thr_three" } },
      },
    );

    expect(document.querySelector("[data-glance-card]")?.getAttribute("data-glance-complete")).toBe(
      "true",
    );
    expect(screen.getByRole("status").textContent).toBe("Last loaded card · checking for updates…");
  });

  it("keeps a foreign-project image in the real card through readiness updates and releases it on unmount", async () => {
    const { data, rpc, view } = fixtures();

    const preview = {
      kind: "project-image",
      projectId: "project-other",
      path: "uploads/result.png",
      mimeType: "image/png",
      alt: "Updated narrow layout",
    };

    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const read = vi.fn(
      async (_input: { projectId: string; path: string; signal?: AbortSignal }) => ({
        bytes,
        sizeBytes: bytes.length,
        mimeType: preview.mimeType,
      }),
    );

    const create = vi.fn(() => "blob:http://localhost/card-result");
    const revoke = vi.fn();

    class ImageURL extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    }

    vi.stubGlobal("URL", ImageURL);
    vi.stubGlobal("IntersectionObserver", undefined);
    data.view = {
      ...view,
      card: cardSchema.parse({
        ...view.card,
        status: "done",
        phase: "done",
        deliverables: [{ title: "Result image", href: "https://example.com/report", preview }],
      }),
    };
    data.diff = { ...data.diff, changes: [], newReplies: 0 };
    const owner = tidyApp({ threadIds: [view.threadId], revision: 1 });

    try {
      const slot = renderInline(rpc, {
        pluginId: "glance",
        sdk: { projects: { attachments: { read } } },
        composer: { scope: { kind: "thread", threadId: view.threadId }, text: "Existing draft" },
        sidebarThreads: { threads: [thread(view.threadId)] },
      });

      const draft = structuredClone(slot.composer.draft);

      await waitFor(() =>
        expect(cardToggle().getAttribute("data-glance-kind")).toBe("ready-to-archive"),
      );
      expect(read).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "View image" })).toBeNull();
      fireEvent.click(cardToggle());
      expect(read).not.toHaveBeenCalled();
      const imageButton = screen.getByRole("button", { name: "View image" });

      expect(imageButton.closest("a")).toBeNull();
      fireEvent.click(imageButton);
      const image = await screen.findByRole("img", { name: preview.alt });

      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "project-other", path: "uploads/result.png" }),
      );
      expect(image.getAttribute("src")).toBe("blob:http://localhost/card-result");
      act(() => owner.mark({ threadIds: [], revision: 2 }));
      await waitFor(() => expect(screen.queryAllByText("Ready to archive")).toHaveLength(0));
      expect(screen.getByRole("img", { name: preview.alt })).toBe(image);
      act(() => owner.mark({ threadIds: [view.threadId], revision: 3 }));
      await screen.findAllByText("Ready to archive");
      expect(read).toHaveBeenCalledTimes(1);
      expect(slot.composer.draft).toEqual(draft);
      expect(slot.inspection.composer.submits).toEqual([]);
      const signal = read.mock.calls[0]?.[0]?.signal;

      slot.unmount();
      expect(signal?.aborted).toBe(true);
      expect(create).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith("blob:http://localhost/card-result");
    } finally {
      cleanup();
      owner.unload();
      vi.unstubAllGlobals();
    }
  });

  it("keeps a full result above two files and discloses the rest separately from evidence", async () => {
    const { data, rpc, view } = fixtures();

    const headline =
      "Reviewed the retained workspaces and found why the scheduled cleanup was skipped. The report lists each check, its impact and the remaining space.";

    const deliverables = Array.from({ length: 5 }, (_, n) => ({
      title: "report-" + "a".repeat(75) + n + ".txt",
      href: "/report-" + n + ".txt",
      meta: "Report number " + (n + 1),
    }));

    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline,
        deliverables,
        proof: view.card.proof,
      }),
    };
    renderPlacement("aside", rpc);
    const result = await screen.findByText(headline);
    const files = screen.getByRole("region", { name: "Deliverables" });
    expect(result.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(files).getByText("Report number 2").closest("details")).toBeNull();
    const extra = within(files).getByText("Report number 3").closest("details");
    expect(extra?.open).toBe(false);
    fireEvent.click(within(files).getByText("3 more files"));
    expect(extra?.open).toBe(true);
    expect(within(files).getByText("Report number 5")).toBeTruthy();
    expect(screen.getByText("Evidence").closest("details")?.open).toBe(false);
    fireEvent.click(within(files).getByText("Show fewer files"));
    expect(extra?.open).toBe(false);
  });

  it("keeps a generic running turn to one status and retires the previous completion", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline: "Previous diagnosis",
        facts: [{ label: "Storage", value: "21 GiB" }],
      }),
    };
    renderPlacement("aside", rpc, {
      experimental_threadWork: {
        thr_one: serverWork("working", "The agent is working.", ["Agent"]),
      },
    });
    const card = await screen.findByRole("region", { name: "Chat card" });
    await within(card).findByText("Working");
    expect(within(card).queryByText("Done")).toBeNull();
    expect(within(card).queryByText("Agent")).toBeNull();
    expect(within(card).queryByText("The agent is working.")).toBeNull();
    expect(within(card).getByText("Previous diagnosis").closest("details")?.open).toBe(false);
    expect(within(card).getByText("21 GiB").closest("details")?.open).toBe(false);
  });

  it("shows attention status and proof without submitting a choice", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { data, rpc } = fixtures();
    data.diff.changes.push(
      { field: "facts", label: "Checks", before: "8 passed", after: "12 passed" },
      { field: "facts", label: "Delivery", before: "Prepared", after: "Pending" },
    );

    const slot = renderInline(rpc, {
      pluginId: "glance",
      composer: { scope: { kind: "thread", threadId: "thr_one" }, text: "Existing draft" },
    });

    await screen.findAllByText("Ready to review the preview");
    expect(screen.getAllByText("Ready to review the preview").length).toBeGreaterThan(0);
    expect(screen.getByText("Ship the redesigned preview")).toBeTruthy();
    expect(screen.getByText("Sam selects the release scope")).toBeTruthy();
    expect(screen.getByText("Needs you")).toBeTruthy();
    expect(screen.queryByText(/step 3 of 4/iu)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Details/u })).toBeNull();
    expect(within(screen.getByLabelText("Facts")).getByText("12 passed")).toBeTruthy();
    expect(slot.inspection.composer.submits).toEqual([]);
    expect(slot.inspection.composer.text).toBe("Existing draft");
    const evidence = screen.getByRole("region", { name: "Evidence" });
    expect(evidence.querySelector("details")?.open).toBe(false);
    fireEvent.click(within(evidence).getByText("Evidence"));
    expect(evidence.querySelector("details")?.open).toBe(true);
    const command = within(evidence).getByText("Command and output");
    expect(command.closest("details")?.open).toBe(false);
    fireEvent.click(command);
    expect(command.closest("details")?.open).toBe(true);
    expect(within(evidence).getByText("12 tests passed")).toBeTruthy();
    expect(within(evidence).getByText("pnpm test")).toBeTruthy();
    expect(within(evidence).getByText("components/card.tsx")).toBeTruthy();
    expect(screen.getByText("Event 42 · completed · Exit 0")).toBeTruthy();
    expect(screen.queryByText("Not linked")).toBeNull();
    expect(screen.getByText("[Preview \\[desktop\\]](</Users/me/Preview One.html>)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
    minimize();
    expect(screen.queryByRole("region", { name: "Your decision" })).toBeNull();
    fireEvent.click(cardToggle());
    expect(slot.inspection.composer.submits).toEqual([]);
    expect
      .soft(
        errors.mock.calls.some((args) =>
          args.some((message) => String(message).includes("same key")),
        ),
      )
      .toBe(false);
  });

  it("keeps completed recaps compact and opens a new attention status even after a manual collapse", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline: "Checks complete",
        facts: [{ label: "Result", value: "Passed" }],
      }),
    };

    const slot = renderInline(rpc);

    await screen.findByText("Checks complete");
    expect(screen.queryByText("Passed")).toBeNull();
    fireEvent.click(cardToggle());
    expect(await screen.findByText("Archive status unavailable")).toBeTruthy();
    expect(screen.getByText("Passed")).toBeTruthy();
    minimize();
    expect(screen.queryByText("Passed")).toBeNull();
    data.view = { ...view, revision: 3 };
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 3 });
    expect(await screen.findAllByText("Ready to review the preview")).toBeTruthy();
  });

  async function openDoneCardWhenTidyFails(status: number) {
    const { data, rpc, view } = fixtures();

    const callRpc = vi.fn(async () => {
      throw Object.assign(new Error(`HTTP ${status}`), { status });
    });

    data.view = {
      ...view,
      card: cardSchema.parse({ status: "done", phase: "done", headline: "Checks complete" }),
    };
    renderInline(rpc, { sdk: { plugins: { callRpc } } });
    await screen.findByText("Checks complete");
    fireEvent.click(cardToggle());
    await waitFor(() => expect(callRpc).toHaveBeenCalled());
    await act(async () => {});
  }

  it("leaves the archive line out of a done card when Tidy is not installed", async () => {
    await openDoneCardWhenTidyFails(404);
    expect(screen.queryByText("Archive status unavailable")).toBeNull();
    expect(screen.queryByText("Not marked ready to archive yet")).toBeNull();
  });

  it("says archive status is unavailable when an installed Tidy cannot answer", async () => {
    await openDoneCardWhenTidyFails(503);
    expect(await screen.findByText("Archive status unavailable")).toBeTruthy();
  });

  it("working card with idle thread uses unknown when current activity is unavailable", () => {
    const presentation = cardPresentation(
      {
        status: "working",
        stale: false,
        headline: "Checking the preview",
        next: "Check the result",
      },
      undefined,
    );

    expect(presentation).toMatchObject({
      status: "unknown",
      headline: "Current activity is unavailable",
      lastReported: { headline: "Checking the preview", next: "Check the result" },
    });
  });

  it.each([false, true])(
    "working card with idle thread is idle and retains last report (stale=%s)",
    async (stale) => {
      const { data, rpc, view } = fixtures();
      data.view = {
        ...view,
        staleSince: stale ? view.updatedAt + 1 : null,
        card: cardSchema.parse({
          status: "working",
          phase: "test",
          headline: "Checking the preview",
          next: "The agent checks the result",
        }),
      };
      const live = thread("thr_one");
      live.activity.goals = 1;
      live.activity.planMode = 1;
      renderCard(rpc, live);
      await waitFor(() => expect(cardToggle().getAttribute("data-glance-status")).toBe("idle"));
      fireEvent.click(cardToggle());
      const report = screen.getByRole("region", { name: "Last reported" });
      expect(within(report).getByText("Checking the preview")).toBeTruthy();
      expect(within(report).getByText("The agent checks the result")).toBeTruthy();
    },
  );

  it("working card with idle thread shares its projection with the overview", async () => {
    const { data, rpc, entry } = fixtures();
    data.cards = [
      { ...entry, status: "working", headline: "Checking the preview", next: "Verify the result" },
    ];
    const live = thread("thr_one");

    const overview = renderOverview(rpc, live);

    await within(overview.container).findByRole("region", { name: "Idle" });
    fireEvent.click(within(overview.container).getByRole("button", { name: "Cards" }));
    const report = within(overview.container).getByRole("region", { name: "Last reported" });
    expect(within(report).getByText("Checking the preview")).toBeTruthy();
    expect(within(report).getByText("Verify the result")).toBeTruthy();
  });

  it("keeps routine updates compact, remembers an explicit expansion, and shows blockers immediately", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "working",
        phase: "test",
        headline: "Checking the preview",
        next: "The agent checks the result",
        facts: [{ label: "Checks", value: "Passing" }],
      }),
    };

    const slot = renderInline(rpc);

    await screen.findByText("Current activity is unavailable");
    expect(cardToggle().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("The agent checks the result")).toBeNull();
    fireEvent.click(cardToggle());
    expect(screen.getAllByText("The agent checks the result")).toHaveLength(1);
    data.view = { ...data.view!, revision: 3 };
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 3 });
    expect(cardToggle().getAttribute("aria-expanded")).toBe("true");
    minimize();
    data.view = {
      ...view,
      revision: 4,
      card: cardSchema.parse({
        status: "blocked",
        phase: "ship",
        headline: "An owner action is required",
        blocker: "Sam must accept the provider agreement",
      }),
    };
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 4 });
    expect(screen.getAllByText("Sam must accept the provider agreement")).toHaveLength(1);
    minimize();
    expect(screen.queryByText("Sam must accept the provider agreement")).toBeNull();
    expect(screen.getByText("An owner action is required")).toBeTruthy();
  });

  it("reads the current session expansion without importing obsolete preferences", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "working",
        phase: "test",
        headline: "Checking the preview",
      }),
    };
    const raw = '{"revision":2,"open":true,"future":{"order":[2,1]}}';
    sessionStorage.setItem("omnyo:glance:expansion:thr_one", raw);
    sessionStorage.setItem("bb:glance:expansion:thr_one", "{bad");
    renderInline(rpc, { pluginId: "glance" });
    await screen.findByText("Current activity is unavailable");
    expect(cardToggle().getAttribute("aria-expanded")).toBe("true");
    expect(sessionStorage.getItem("omnyo:glance:expansion:thr_one")).toBe(raw);
    expect(sessionStorage.getItem("bb:glance:expansion:thr_one")).toBe("{bad");
    fireEvent.click(cardToggle());
    expect(JSON.parse(sessionStorage.getItem("omnyo:glance:expansion:thr_one") ?? "null")).toEqual({
      revision: 2,
      open: false,
      future: { order: [2, 1] },
    });
    expect(sessionStorage.getItem("bb:glance:expansion:thr_one")).toBe("{bad");
  });

  it("minimizes an open blocker to one line until a new revision arrives", async () => {
    const { data, rpc, view } = fixtures();

    const blocked = (revision: number): CardView => ({
      ...view,
      revision,
      card: cardSchema.parse({
        status: "blocked",
        phase: "ship",
        headline: "Delivery waits for the provider agreement",
        blocker: "The provider refuses new deployments until the agreement is accepted",
        next: "Sam accepts the agreement in the provider console",
        facts: [{ label: "Production", value: "Unchanged" }],
      }),
    });

    data.view = blocked(2);
    const options = { rpc, composer: { scope: { kind: "thread" as const, threadId: "thr_one" } } };
    const first = renderSlot(inlineCard(), {}, options);

    await screen.findByText("Delivery waits for the provider agreement");
    expect(cardToggle().getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByText("The provider refuses new deployments until the agreement is accepted"),
    ).toBeTruthy();
    expect(screen.getByText("Sam accepts the agreement in the provider console")).toBeTruthy();
    expect(screen.getByText("Unchanged")).toBeTruthy();
    minimize();
    expect(cardToggle().getAttribute("aria-expanded")).toBe("false");

    for (const hidden of [
      "The provider refuses new deployments until the agreement is accepted",
      "Sam accepts the agreement in the provider console",
      "Unchanged",
    ])
      expect(screen.queryByText(hidden)).toBeNull();

    const line = screen.getByText("Delivery waits for the provider agreement");
    expect(line.hasAttribute("data-glance-fade")).toBe(true);
    expect(line.className).toContain("mask-image:linear-gradient");
    expect(cardToggle().contains(line)).toBe(true);
    first.unmount();
    const second = renderSlot(inlineCard(), {}, options);

    await screen.findByText("Delivery waits for the provider agreement");
    expect(cardToggle().getAttribute("aria-expanded")).toBe("false");
    data.view = blocked(3);
    await second.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 3 });
    await waitFor(() => expect(cardToggle().getAttribute("aria-expanded")).toBe("true"));
    expect(
      screen.getByText("The provider refuses new deployments until the agreement is accepted"),
    ).toBeTruthy();
  });

  it("puts a completed card's sidebar summary on the minimized line", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline: "Private .52 is installed on every requested target",
        sidebarSummary: "Private .52 installed · all targets",
      }),
    };

    renderInline(rpc);

    await screen.findByText("Private .52 installed · all targets");
    expect(screen.queryByText("Private .52 is installed on every requested target")).toBeNull();
    fireEvent.click(cardToggle());
    expect(screen.queryByText("Result")).toBeNull();
    expect(screen.getByText("Private .52 is installed on every requested target")).toBeTruthy();
    expect(screen.queryByText("Private .52 installed · all targets")).toBeNull();
  });

  it("answers goal, status and what is next from Tidy's own readiness, even when another plugin owns the row", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      threadId: "thr_ready",
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline: "The new card is live in every chat",
        sidebarSummary: "New Glance card live",
        next: "The agent marks the chat ready",
      }),
    };
    data.diff = { ...data.diff, changes: [], newReplies: 0 };
    const state: TidyState = { ids: ["thr_ready"], fails: false };

    const slot = renderSlot(
      inlineCard(),
      {},
      {
        rpc,
        sdk: tidy(state),
        composer: { scope: { kind: "thread", threadId: "thr_ready" } },
        sidebarThreads: { threads: [thread("thr_ready")] },
        sidebarRowStatuses: { thr_ready: foreignRowStatus },
      },
    );

    await screen.findByText("New Glance card live");
    await waitFor(() =>
      expect(cardToggle().getAttribute("data-glance-kind")).toBe("ready-to-archive"),
    );
    expect(slot.inspection.sdkCalls.map((call) => call.method)).toContain("plugins.callRpc");

    const description = (cardToggle().getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");

    expect(description).toContain("New Glance card live");
    expect(description).toContain("Ready to archive");
    expect(within(cardToggle()).queryByText("The new card is live in every chat")).toBeNull();
    fireEvent.click(cardToggle());
    expect(screen.getByText("The new card is live in every chat")).toBeTruthy();
    expect(screen.getByText("Chat thr_ready")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(1);
    expect(screen.queryByText("The agent marks the chat ready")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Details/u })).toBeNull();
    state.ids = [];
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByText("The agent marks the chat ready");
    expect(screen.queryByRole("group", { name: "Ready to archive" })).toBeNull();
  });

  function renderMarked(entry: PluginSidebarThread) {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      threadId: entry.id,
      card: cardSchema.parse({ status: "done", phase: "done", headline: "Report delivered" }),
    };
    data.diff = { ...data.diff, changes: [], newReplies: 0 };
    sessionStorage.setItem(
      `omnyo:glance:expansion:${entry.id}`,
      JSON.stringify({ revision: 2, open: true }),
    );

    renderSlot(
      inlineCard(),
      {},
      {
        pluginId: "glance",
        rpc,
        sdk: tidy({ ids: [entry.id], fails: false }),
        composer: { scope: { kind: "thread", threadId: entry.id } },
        sidebarThreads: { threads: [entry] },
      },
    );
  }

  it("hides Tidy's mark during an active turn", async () => {
    renderMarked({ ...thread("thr_busy"), status: "active", runtimeStatus: "active" });
    await waitFor(() => expect(cardToggle().getAttribute("data-glance-status")).toBe("working"));
    await act(async () => {});
    expect(screen.queryByText("Ready to archive")).toBeNull();
  });

  const openWork: Array<[string, (base: PluginSidebarThread) => PluginSidebarThread, string]> = [
    [
      "a background command",
      (base) => ({ ...base, activity: { ...base.activity, backgroundCommands: 1 } }),
      "working",
    ],
    ["an open question", (base) => ({ ...base, hasPendingInteraction: true }), "needs-you"],
    ["a waiting send", (base) => ({ ...base, queuedWork: "waiting" }), "waiting"],
    [
      "a chat that has not started",
      (base) => ({ ...base, status: "pending", runtimeStatus: "pending" }),
      "waiting",
    ],
  ];

  for (const [name, open, status] of openWork) {
    it(`hides Tidy's mark while the chat has ${name}`, async () => {
      renderMarked(open(thread("thr_open")));
      await waitFor(() => expect(cardToggle().getAttribute("data-glance-status")).toBe(status));
      await act(async () => {});
      expect(screen.queryByText("Ready to archive")).toBeNull();
    });
  }

  it("applies the same rule on the Glance page", async () => {
    const { data, rpc, entry } = fixtures();
    data.cards.push({ ...entry, threadId: "thr_turn", status: "done", phase: "done", next: null });
    data.cards.push({ ...entry, threadId: "thr_asks", status: "done", phase: "done", next: null });

    renderOverview(rpc, [thread("thr_turn"), thread("thr_asks")], {
      sdk: tidy({ ids: ["thr_turn", "thr_asks"], fails: false }),
      sidebarThreads: {
        threads: [
          { ...thread("thr_turn"), status: "active", runtimeStatus: "active" },
          { ...thread("thr_asks"), hasPendingInteraction: true },
        ],
      },
    });

    const group = (threadId: string) =>
      document
        .querySelector(`[data-glance-thread="${threadId}"]`)
        ?.closest("section")
        ?.getAttribute("aria-label");

    await waitFor(() => expect(group("thr_turn")).toBe("Working"));
    expect(group("thr_asks")).toBe("Needs you");
    await act(async () => {});
    expect(screen.queryByText("Ready to archive")).toBeNull();
  });

  it("updates Ready to archive live from Tidy's window events and clears when Tidy unloads", async () => {
    const tidySource = readFileSync(resolve(process.cwd(), "../tidy/readiness-store.ts"), "utf8");

    for (const name of [READINESS_EVENT, READINESS_REQUEST_EVENT, READINESS_ENDED_EVENT])
      expect(tidySource).toContain(`"${name}"`);

    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      threadId: "thr_live",
      card: cardSchema.parse({ status: "done", phase: "done", headline: "Report delivered" }),
    };
    data.diff = { ...data.diff, changes: [], newReplies: 0 };
    sessionStorage.setItem(
      "omnyo:glance:expansion:thr_live",
      JSON.stringify({ revision: 2, open: true }),
    );
    const tidyClient = tidyApp({ threadIds: [], revision: 7 });

    try {
      const slot = renderInline(
        rpc,
        {
          pluginId: "glance",
          sdk: tidy({ ids: [], fails: true }),
          sidebarThreads: { threads: [thread("thr_live")] },
        },
        "thr_live",
      );

      await screen.findByText("Report delivered");
      expect(screen.queryByText("Not marked ready to archive yet")).toBeNull();
      const reads = slot.inspection.sdkCalls.length;
      act(() => tidyClient.mark({ threadIds: ["thr_live"], revision: 8 }));
      expect(await screen.findByText("Ready to archive")).toBeTruthy();
      expect(slot.inspection.sdkCalls.length).toBe(reads);
      act(() => tidyClient.mark({ threadIds: ["thr_live"], revision: 9, stale: true }));
      expect(await screen.findByText("Archive status unavailable")).toBeTruthy();
      expect(screen.queryByText("Ready to archive")).toBeNull();
      act(() => tidyClient.mark({ threadIds: ["thr_live"], revision: 8 }));
      expect(screen.queryByText("Ready to archive")).toBeNull();
      act(() => tidyClient.mark({ threadIds: ["thr_live"], revision: 10, stale: false }));
      expect(await screen.findByText("Ready to archive")).toBeTruthy();
      act(() => tidyClient.unload());
      expect(await screen.findByText("Archive status unavailable")).toBeTruthy();
    } finally {
      act(() => tidyClient.unload());
    }
  });

  it("does not offer archive from Tidy's stale RPC result", async () => {
    const { rpc } = completedFixture();

    const sdk: PluginSdkTestFakes = {
      plugins: {
        async callRpc(args) {
          if (args.pluginId !== "tidy") throw new Error("not under test");

          return args.outputSchema.parse({ threadIds: ["thr_one"], revision: 2, stale: true });
        },
      },
    };

    renderInline(rpc, { sdk, sidebarThreads: { threads: [thread("thr_one")] } });

    await screen.findAllByText("Completed result delivered");
    fireEvent.click(cardToggle());
    await screen.findByText("Archive status unavailable");
    expect(screen.queryByRole("group", { name: "Ready to archive" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("shows facts immediately and keeps evidence behind its own disclosure", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      updatedAt: Date.now() - 40 * 60_000,
      staleSince: Date.now(),
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline: "Checkout works on iPhone again",
        facts: [{ label: "Orders", value: "None lost" }],
        proof: [{ kind: "inspected", claim: "The payment path is fixed", ref: "checkout.ts" }],
      }),
    };
    data.diff = {
      ...data.diff,
      newReplies: 0,
      changes: [
        {
          field: "headline",
          label: "Headline",
          before: "Fixing checkout",
          after: "Checkout works on iPhone again",
        },
        { field: "status", label: "Status", before: "working", after: "done" },
        { field: "phase", label: "Phase", before: "ship", after: "done" },
        { field: "next", label: "Next", before: "The agent tests checkout", after: null },
        { field: "facts", label: "Required gate", before: "70 typecheck tasks", after: null },
      ],
    };

    renderInline(rpc);

    await screen.findByText("Checkout works on iPhone again");
    expect(screen.queryByText("Chat moved on")).toBeNull();
    expect(screen.queryByText("None lost")).toBeNull();
    fireEvent.click(cardToggle());
    expect(screen.queryByText("Chat moved on")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Details/u })).toBeNull();
    expect(screen.getByText("None lost")).toBeTruthy();
    expect(screen.getByText("The payment path is fixed").closest("details")?.open).toBe(false);
  });

  it("renders nothing for a chat without a card", async () => {
    const { data, rpc } = fixtures();
    data.view = null;
    data.diff = { ...data.diff, revision: null, changes: [], newReplies: 0 };

    const slot = renderInline(rpc);

    await waitFor(() => expect(slot.inspection.rpcCalls.length).toBe(2));
    expect(slot.container.textContent).toBe("");
  });

  it("shows the server's chat status as the one-line bar when the chat has no card", async () => {
    const { data, rpc } = fixtures();
    data.view = null;
    data.diff = { ...data.diff, revision: null, changes: [], newReplies: 0 };

    const slot = renderInline(rpc, {
      experimental_threadWork: {
        thr_one: serverWork("waiting", "The release job is still running.", ["Release job"]),
      },
    });

    const toggle = await slot.findByRole("button", { name: "Chat card" });
    expect(toggle.getAttribute("data-glance-kind")).toBe("waiting");
    expect(toggle.textContent).toBe("The release job is still running.");
    expect(toggle.textContent).not.toContain("Waiting");
    fireEvent.click(toggle);
    expect(slot.getByText("Release job")).toBeTruthy();
  });

  it("labels the card with the server's status and reason instead of its own guess", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "working",
        phase: "build",
        headline: "Launcher logic is built and tested",
        next: "The agent builds the dock",
      }),
    };
    const live = thread("thr_one");
    live.runtimeStatus = "error";
    const reason = "The last agent run failed and needs recovery.";

    renderCard(rpc, live, {
      experimental_threadWork: { thr_one: serverWork("blocked", reason, ["Sam"]) },
    });

    await waitFor(() => expect(cardToggle().getAttribute("data-glance-kind")).toBe("blocked"));
    expect(cardToggle().getAttribute("data-glance-status")).not.toBe("failed");
    expect(screen.getAllByText(reason).length).toBeGreaterThan(0);
    expect(screen.getByText("Sam")).toBeTruthy();
    const report = screen.getByRole("region", { name: "Last reported" });
    expect(within(report).getByText("Launcher logic is built and tested")).toBeTruthy();
  });

  it("keeps the agent's headline on the one-line bar without duplicating Working text", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "working",
        phase: "build",
        headline: "Launcher logic is built and tested",
        next: "The agent builds the dock",
      }),
    };

    renderCard(rpc, thread("thr_one"), {
      experimental_threadWork: {
        thr_one: serverWork("working", "The agent is working.", ["Agent"]),
      },
    });

    await waitFor(() => expect(cardToggle().getAttribute("data-glance-kind")).toBe("working"));
    expect(cardToggle().textContent).toBe("Launcher logic is built and tested");
    expect(cardToggle().textContent).not.toContain("Working");
    expect(screen.queryByText("The agent is working.")).toBeNull();
  });

  it.each([
    ["done", false, "open"],
    ["blocked", false, "blocked"],
    ["blocked", true, "open"],
    ["working", false, "open"],
    ["needs-you", false, "open"],
  ] as const)(
    "keeps a %s card (stale=%s) as %s while the server sees an open chat",
    (status, stale, expected) => {
      const presentation = cardPresentation(
        { status, stale, headline: "Reported", next: null },
        undefined,
        serverWork("open", "Nothing is running."),
      );

      expect(presentation.status).toBe(expected);
    },
  );

  it("marks only the displayed revision and captured conversation cursor after two visible seconds", async () => {
    const { data, rpc } = fixtures();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    const slot = renderInline(rpc);

    await screen.findAllByText("Ready to review the preview");
    vi.useFakeTimers();
    data.conversationSeq = 99;
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(slot.inspection.rpcCalls.some((call) => call.method === "card.markSeen")).toBe(false);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(slot.inspection.rpcCalls.some((call) => call.method === "card.markSeen")).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(slot.inspection.rpcCalls.find((call) => call.method === "card.markSeen")?.input).toEqual(
      { threadId: "thr_one", revision: 2, conversationSeq: 55 },
    );
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 2 });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "card.markSeen").at(-1)?.input,
    ).toEqual({ threadId: "thr_one", revision: 2, conversationSeq: 99 });
  });

  it("refreshes on realtime and reconnect", async () => {
    const { data, rpc, view } = fixtures();

    const slot = renderInline(rpc);

    await screen.findAllByText("Ready to review the preview");
    data.diff = { ...data.diff, seenRevision: 2, changes: [], newReplies: 0 };
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 2 });
    data.view = {
      ...view,
      revision: 3,
      card: { ...view.card, headline: "The preview is verified" },
    };
    data.diff = {
      ...data.diff,
      revision: 3,
      changes: [
        {
          field: "headline",
          label: "Headline",
          before: view.card.headline,
          after: "The preview is verified",
        },
      ],
    };
    await slot.behavior.setRealtimeConnectionState("reconnecting");
    await slot.behavior.setRealtimeConnectionState("connected");
    expect(await screen.findAllByText("The preview is verified")).not.toHaveLength(0);
  });

  it("remounts read and expansion state when the composer switches from a high-revision chat", async () => {
    const { data, rpc, view } = fixtures();
    data.view = { ...view, revision: 20 };
    data.diff = { ...data.diff, revision: 20 };
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    const slot = renderInline(rpc);

    await screen.findAllByText("Ready to review the preview");
    vi.useFakeTimers();
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(slot.inspection.rpcCalls.find((call) => call.method === "card.markSeen")?.input).toEqual(
      { threadId: "thr_one", revision: 20, conversationSeq: 55 },
    );
    data.view = {
      ...view,
      threadId: "thr_two",
      revision: 1,
      card: { ...view.card, headline: "Second chat" },
    };
    data.diff = { ...data.diff, revision: 1, seenRevision: null, changes: [], newReplies: 0 };
    data.conversationSeq = 7;
    await slot.behavior.setComposerScope({ kind: "thread", threadId: "thr_two" });
    expect(screen.queryAllByText("Ready to review the preview")).toHaveLength(0);
    expect(screen.getByText("Second chat")).toBeTruthy();
    expect(cardToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("Checking the preview")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(
      slot.inspection.rpcCalls.filter((call) => call.method === "card.markSeen").at(-1)?.input,
    ).toEqual({ threadId: "thr_two", revision: 1, conversationSeq: 7 });
  });

  it("does not attach an earlier revision's diff to a mismatched fresh card", async () => {
    const { data, rpc, view } = fixtures();
    data.diff.changes.push({
      field: "facts",
      label: "Checks",
      before: "8 passed",
      after: "12 passed",
    });

    const slot = renderInline(rpc);

    await screen.findAllByText("Ready to review the preview");
    expect(document.querySelector(".bg-timeline-accent")).not.toBeNull();
    data.view = { ...view, revision: 3, card: { ...view.card, headline: "Third revision" } };
    data.diff = { ...data.diff, revision: 4 };
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 3 });
    await screen.findByText("Third revision");
    expect(screen.queryByText("Checking the preview")).toBeNull();
  });

  it("groups active cards, switches zoom and follows the real chat href without sending", async () => {
    const { data, rpc, entry } = fixtures();
    data.cards.push({
      ...entry,
      threadId: "thr_blocked",
      status: "blocked",
      headline: "Waiting for the build machine",
      blocker: "The machine is offline",
      next: "The machine reconnects",
    });
    data.cards.push({
      ...entry,
      threadId: "thr_done",
      status: "done",
      phase: "done",
      headline: "Report delivered",
      next: null,
    });

    const slot = renderOverview(
      rpc,
      [
        { ...thread("thr_one"), hasPendingInteraction: true },
        thread("thr_blocked"),
        thread("thr_done"),
        thread("thr_empty"),
      ],
      {
        sdk: tidy({ ids: ["thr_done"], fails: false }),
        sidebarRowStatuses: { thr_done: foreignRowStatus },
      },
    );

    await screen.findAllByText("A question is open in this chat");
    await waitFor(() =>
      expect(document.querySelector('[data-glance-thread="thr_done"]')?.textContent).toContain(
        "Ready to archive",
      ),
    );
    expect(document.querySelector('[data-glance-thread="thr_blocked"]')?.textContent).not.toContain(
      "Ready to archive",
    );
    expect(screen.getByRole("region", { name: "Needs you" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Blocked" })).toBeTruthy();
    expect(screen.getByText("1 active chat without a card")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cards" }));
    expect(screen.getAllByText("A question is open in this chat").length).toBeGreaterThan(0);
    expect(screen.getByText("The machine is offline")).toBeTruthy();
    const link = screen.getByRole("link", { name: /A question is open in this chat/u });
    expect(link.getAttribute("href")).toBe("/projects/proj_one/threads/thr_one");
    fireEvent.click(link);
    expect(slot.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_one" }]);
    expect(slot.inspection.composer.submits).toEqual([]);
    const snapshots = Object.fromEntries(slot.inspection.experimental_viewState);
    expect(snapshots["overview-zoom"]).toBe("cards");
    slot.lifecycle.unmount();
    renderOverview(rpc, thread("thr_one"), { experimental_viewState: snapshots });
    expect(
      (await screen.findByRole("button", { name: "Cards" })).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("shows loading and failures instead of claiming an empty healthy index", async () => {
    const { data, rpc } = fixtures();

    const slot = renderSlot(
      page(),
      { subPath: "" },
      { rpc, sidebarThreads: { status: "loading" } },
    );

    await waitFor(() => expect(slot.inspection.rpcCalls).toHaveLength(1));
    expect(screen.getByRole("status").textContent).toContain("Loading");
    expect(screen.queryByText(/active chats without a card/u)).toBeNull();
    data.indexFails = true;
    await slot.behavior.emitRealtime(realtimeChannel, { threadId: "thr_one", revision: 2 });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("No chat cards yet.")).toBeNull();
  });

  it("sets a finished chat's subtitle, clears it on unmount, and tolerates an older host without the setter", async () => {
    const { data, rpc } = fixtures();
    const script = app.contentScripts[0];
    const overlay = app.appOverlays[0];

    if (script === undefined || overlay === undefined)
      throw new Error("Subtitle lifecycle is not registered");

    let observed: Array<string | null> = [];

    await withSubtitleObserver(async (subtitles, slotOverlay) => {
      observed = subtitles;

      const slot = renderSlot(
        slotOverlay,
        {},
        {
          rpc,
          inboxSnapshot: { snapshot: statusSnapshot("finished", "Candidate review finished") },
        },
      );

      await waitFor(() => expect(subtitles).toEqual(["Candidate review finished"]));
      slot.unmount();
      await waitFor(() => expect(subtitles.at(-1)).toBeNull());
    });

    const olderContext = {
      pluginId: "glance",
      generation: 2,
      signal: new AbortController().signal,
    };

    expect(await script.mount(olderContext)).toBeUndefined();
    const priorCalls = observed.length;
    data.cards = [{ ...fixtures().entry, status: "blocked" }];
    const olderSlot = renderSlot(overlay, {}, { rpc });

    await waitFor(() => {
      const methods = olderSlot.inspection.rpcCalls.map((call) => call.method);
      expect(methods).toHaveLength(2);
      expect(methods).toEqual(expect.arrayContaining(["cards.index", "servers.index"]));
    });
    expect(observed).toHaveLength(priorCalls);
    expect(within(olderSlot.container).queryByRole("alert")).toBeNull();
  });

  it("registers the companion with composer readiness directly above the chatbox", () => {
    const registration = companion();

    expect({ id: registration.id, title: registration.title }).toEqual({
      id: "card",
      title: "Glance",
    });
    expect(app.icons.map((icon) => icon.name)).toContain(registration.icon);
    expect(composerReadiness()).toMatchObject({
      chrome: "bare",
      experimental_placement: "adjacent-to-composer",
    });
    expect(app.navPanels.map((panel) => panel.id)).toEqual(["glance"]);
    expect(app.appOverlays.map((overlay) => overlay.id)).toEqual(["subtitles"]);
    expect(app.contentScripts.map((script) => script.id)).toEqual(["subtitles"]);
  });

  it("composer readiness exposes the badge and core archive action without opening a card", async () => {
    const archive = vi.fn(async () => {});

    const slot = renderSlot(
      composerReadiness(),
      {},
      {
        pluginId: "glance",
        sdk: completionSdk(),
        composer: { scope: { kind: "thread", threadId: "thr_one" }, text: "Existing draft" },
        sidebarThreads: { threads: [thread("thr_one")] },
        experimental_threadWork: {
          thr_one: serverWork(
            "ready-to-archive",
            "The repair is deployed and verified; no further action is evident.",
          ),
        },
        threadActions: coreArchive(archive),
      },
    );

    expect(screen.queryByRole("group", { name: "Ready to archive" })).toBeNull();
    const row = await screen.findByRole("group", { name: "Ready to archive" });
    expect(row.textContent).toContain(
      "The repair is deployed and verified; no further action is evident.",
    );
    expect(within(row).getByText("Ready to archive")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Chat card" })).toBeNull();
    expect(slot.inspection.rpcCalls).toEqual([]);
    const button = screen.getByRole("button", { name: "Archive" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(archive).toHaveBeenCalledTimes(1);
    expect(slot.inspection.composer.text).toBe("Existing draft");
    expect(slot.inspection.composer.submits).toEqual([]);
  });

  it("keeps the not-ready action data stable across re-renders", async () => {
    const seen: ReturnType<typeof useNotReadyAction>[] = [];
    let rerender: () => void = () => {};

    renderSlot(
      {
        component: () => {
          const [, setTick] = useState(0);
          rerender = () => setTick((tick) => tick + 1);
          seen.push(useNotReadyAction());

          return null;
        },
      },
      {},
      {
        pluginId: "glance",
        sdk: completionSdk(),
        sidebarThreads: { threads: [thread("thr_one")] },
      },
    );

    await waitFor(() => expect(seen.at(-1)?.ready("thr_one")).toBe("ready"));
    const before = seen.at(-1);
    act(() => rerender());
    act(() => rerender());
    expect(seen.at(-1)).toBe(before);
  });

  it.each([false, true])(
    "dismisses readiness from the shared menu action, failure=%s",
    async (fails) => {
      const registration = app.threadActions.find((entry) => entry.id === "not-ready");

      if (registration === undefined) throw new Error("Not ready action missing");
      let ids = ["thr_one"];
      let revision = 1;
      const calls: string[] = [];

      const sdk: PluginSdkTestFakes = {
        plugins: {
          async callRpc(args) {
            calls.push(args.method);

            if (args.method === "dismiss") {
              if (fails) throw new Error("Dismissal failed");
              expect(args.input).toEqual({ threadId: "thr_one" });
              ids = [];
              revision += 1;

              return args.outputSchema.parse({ threadId: "thr_one", dismissed: true });
            }

            return args.outputSchema.parse({ threadIds: ids, revision });
          },
        },
      };

      let sdkClient: ReturnType<typeof useSdk>;
      let navigateClient: ReturnType<typeof experimental_useAppNavigate>;
      let actionData: unknown;
      const Badge = composerReadiness().component;

      const slot = renderSlot(
        {
          component: () => {
            sdkClient = useSdk();
            navigateClient = experimental_useAppNavigate();
            actionData = registration.useData?.({ threadIds: ["thr_one"] });

            return <Badge />;
          },
        },
        {},
        {
          pluginId: "glance",
          sdk,
          composer: { scope: { kind: "thread", threadId: "thr_one" }, text: "Keep this draft" },
          sidebarThreads: { threads: [thread("thr_one")] },
          threadActions: (target) => {
            const action = registration.item({
              thread: target,
              data: actionData,
              sdk: sdkClient,
              navigate: navigateClient,
            });

            return action === null
              ? []
              : [
                  {
                    key: "glance/not-ready",
                    pluginId: "glance",
                    group: "lifecycle",
                    action: {
                      ...action,
                      run: async () => {
                        await action.run({ requestRename: () => {} });
                      },
                    },
                  },
                ];
          },
        },
      );

      await screen.findByRole("button", { name: "Not ready to archive" });
      fireEvent.click(screen.getByRole("button", { name: "Not ready to archive" }));

      if (fails) {
        expect(await screen.findByRole("alert")).toHaveProperty(
          "textContent",
          "Could not dismiss archive suggestion. Try again.",
        );
        expect(screen.getByText("Ready to archive")).toBeTruthy();
        expect(ids).toEqual(["thr_one"]);
      } else {
        await waitFor(() => expect(screen.queryByText("Ready to archive")).toBeNull());
        expect(ids).toEqual([]);
      }

      expect(calls).toContain("dismiss");
      expect(slot.inspection.composer.text).toBe("Keep this draft");
      expect(slot.inspection.composer.submits).toEqual([]);
    },
  );

  it("composer readiness withdraws immediately for new work, archived chats and lost readiness", async () => {
    const owner = tidyApp({ threadIds: ["thr_one"], revision: 2 });
    const live = thread("thr_one");
    const registration = composerReadiness();
    const Badge = registration.component;

    const slot = renderSlot(
      registration,
      {},
      {
        sdk: tidy({ ids: [], fails: true }),
        composer: { scope: { kind: "thread", threadId: "thr_one" } },
        sidebarThreads: { threads: [live] },
      },
    );

    try {
      await screen.findByText("Ready to archive");
      live.status = "active";
      live.runtimeStatus = "active";
      slot.rerender(<Badge />);
      expect(screen.queryByText("Ready to archive")).toBeNull();
      live.status = "idle";
      live.runtimeStatus = "idle";
      slot.rerender(<Badge />);
      expect(screen.getByText("Ready to archive")).toBeTruthy();
      live.isArchived = true;
      slot.rerender(<Badge />);
      expect(screen.queryByText("Ready to archive")).toBeNull();
      live.isArchived = false;
      slot.rerender(<Badge />);
      act(() => owner.mark({ threadIds: [], revision: 3 }));
      expect(screen.queryByText("Ready to archive")).toBeNull();
      act(() => owner.mark({ threadIds: ["thr_one"], revision: 4 }));
      expect(screen.getByText("Ready to archive")).toBeTruthy();
      act(() => owner.unload());
      expect(screen.queryByText("Ready to archive")).toBeNull();
    } finally {
      cleanup();
      owner.unload();
    }
  });

  it("composer readiness follows the composer scope and needs no Glance card", async () => {
    const slot = renderSlot(
      composerReadiness(),
      {},
      {
        sdk: tidy({ ids: ["thr_one", "missing"], fails: false }),
        composer: { scope: { kind: "new-thread", projectId: "proj_one" } },
        sidebarThreads: { threads: [thread("thr_one"), thread("thr_two")] },
      },
    );

    expect(screen.queryByText("Ready to archive")).toBeNull();
    await slot.behavior.setComposerScope({ kind: "thread", threadId: "thr_one" });
    await screen.findByText("Ready to archive");
    await slot.behavior.setComposerScope({ kind: "thread", threadId: "thr_two" });
    expect(screen.queryByText("Ready to archive")).toBeNull();
    await slot.behavior.setComposerScope({ kind: "thread", threadId: "missing" });
    expect(screen.queryByText("Ready to archive")).toBeNull();
    await slot.behavior.setComposerScope({ kind: "new-thread", projectId: "proj_one" });
    expect(screen.queryByText("Ready to archive")).toBeNull();
    expect(slot.inspection.rpcCalls).toEqual([]);
  });

  it("keeps the composer card on hosts without the thread companion slot", async () => {
    const legacy = await loadPluginApp(
      definePluginApp((builder) =>
        setupGlance({
          ...builder,
          slots: { ...builder.slots, experimental_threadCompanion: undefined },
        }),
      ),
    );

    const registration = legacy.composerCustomizations.find((entry) => entry.id === "glance")
      ?.banners?.[0];

    if (registration === undefined) throw new Error("Glance composer banner is not registered");
    expect(legacy.composerCustomizations.map((entry) => entry.id)).toEqual([
      "glance-dev-servers",
      "glance",
    ]);
    expect(legacy.threadCompanions).toEqual([]);
    expect(legacy.navPanels.map((panel) => panel.id)).toEqual(["glance"]);
    const { rpc } = fixtures();

    renderSlot(
      registration,
      {},
      { rpc, composer: { scope: { kind: "thread", threadId: "thr_one" } } },
    );

    await screen.findAllByText("Ready to review the preview");
    expect(cardToggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("uses the composer disclosure for Glance without a second header or close control", async () => {
    const { rpc } = fixtures();
    const Companion = companion().component;
    renderSlot(
      {
        component: () => (
          <Companion
            {...companionProps("inline")}
            experimental_panel={({ title, status, summary, children }) => (
              <section aria-label={title}>
                <div data-testid="panel-meta">
                  <span data-testid="panel-status">{status}</span>
                  <span data-testid="panel-summary">{summary}</span>
                </div>
                {children}
              </section>
            )}
          />
        ),
      },
      {},
      { rpc, sidebarThreads: { threads: [thread("thr_one")] } },
    );
    const card = await screen.findByRole("region", { name: "Glance" });
    await within(card).findByText("Ship the redesigned preview");
    expect(within(card).getByTestId("panel-summary").textContent).toBe("Idle");
    expect(within(card).getAllByText("Ready to review the preview")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Close chat card" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Chat card" })).toBeNull();
  });

  it("passes live panel summary for loaded, work, and failed card states", async () => {
    const Companion = companion().component;

    const loadedFixtures = fixtures();
    const loadedView = { ...loadedFixtures.view, threadId: "thr_loaded" };

    const loadedRpc: PluginRpcTestHandlers<GlanceRpcContract> = {
      ...loadedFixtures.rpc,
      "card.read": () => ({ view: loadedView }),
      "card.get": () => ({
        view: loadedView,
        conversationSeq: loadedFixtures.data.conversationSeq,
      }),
    };

    const activeWork = serverWork("needs-you", "Ready to review the preview");
    const activeThread = { ...thread("thr_loaded"), experimental_work: activeWork };

    const loadedRender = renderSlot(
      {
        component: () => (
          <Companion
            {...companionProps("inline")}
            threadId="thr_loaded"
            experimental_panel={({ title, status, summary, children }) => (
              <section aria-label={title}>
                <span data-testid="panel-status">{status}</span>
                <span data-testid="panel-summary">{summary}</span>
                {children}
              </section>
            )}
          />
        ),
      },
      {},
      {
        rpc: loadedRpc,
        sidebarThreads: { threads: [activeThread] },
        experimental_threadWork: { thr_loaded: activeWork },
      },
    );

    const loadedCard = await screen.findByRole("region", { name: "Glance" });
    await within(loadedCard).findByText("Ship the redesigned preview");
    const loadedSummary = within(loadedCard).getByTestId("panel-summary").textContent;
    expect(loadedSummary).toContain("Needs you");
    expect(loadedSummary).toContain("Ready to review the preview");
    loadedRender.unmount();

    const workFixtures = fixtures();

    const workRpc: PluginRpcTestHandlers<GlanceRpcContract> = {
      ...workFixtures.rpc,
      "card.read": () => ({ view: null }),
    };

    const work = serverWork("working", "Running checks");
    const liveThread = { ...thread("thr_work"), experimental_work: work };

    const workView = renderSlot(
      {
        component: () => (
          <Companion
            {...companionProps("inline")}
            threadId="thr_work"
            experimental_panel={({ title, status, summary, children }) => (
              <section aria-label={title}>
                <span data-testid="panel-status">{status}</span>
                <span data-testid="panel-summary">{summary}</span>
                {children}
              </section>
            )}
          />
        ),
      },
      {},
      {
        rpc: workRpc,
        sidebarThreads: { threads: [liveThread] },
        experimental_threadWork: { thr_work: work },
      },
    );

    const workCard = await screen.findByRole("region", { name: "Glance" });
    expect(within(workCard).getByTestId("panel-summary").textContent).toContain("Running checks");
    expect(
      within(workCard).getByTestId("panel-status").querySelector("[data-tone='active']"),
    ).toBeNull();
    workView.unmount();

    const failFixtures = fixtures();

    const failRpc: PluginRpcTestHandlers<GlanceRpcContract> = {
      ...failFixtures.rpc,
      "card.read": () => Promise.reject(new Error("Card read failed")),
    };

    renderSlot(
      {
        component: () => (
          <Companion
            {...companionProps("inline")}
            threadId="thr_fail"
            experimental_panel={({ title, status, summary, children }) => (
              <section aria-label={title}>
                <span data-testid="panel-status">{status}</span>
                <span data-testid="panel-summary">{summary}</span>
                {children}
              </section>
            )}
          />
        ),
      },
      {},
      { rpc: failRpc, sidebarThreads: { threads: [thread("thr_fail")] } },
    );

    const failCard = await screen.findByRole("region", { name: "Glance" });
    await within(failCard).findByText("Card unavailable");
    expect(within(failCard).getByTestId("panel-summary").textContent).toBe("Card unavailable");
  });

  it("shows the redesigned dynamic view beside the chat and marks it seen after two visible seconds", async () => {
    const { rpc } = fixtures();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    const slot = renderPlacement("aside", rpc, {
      sidebarThreads: { threads: [thread("thr_one")] },
    });

    const card = await screen.findByRole("region", { name: "Chat card" });

    await within(card).findByText("Ship the redesigned preview");
    expect(within(card).getByText("Ready to review the preview")).toBeTruthy();
    expect(within(card).getByText("Sam selects the release scope")).toBeTruthy();
    expect(within(card).getByText("12 passed")).toBeTruthy();
    expect(within(card).queryByRole("img", { name: /step 3 of 4/iu })).toBeNull();
    expect(screen.queryByRole("button", { name: "Chat card" })).toBeNull();
    expect(within(card).queryByRole("button", { name: /^Details/u })).toBeNull();
    expect(within(card).getByText("12 tests passed").closest("details")?.open).toBe(false);
    vi.useFakeTimers();
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(slot.inspection.rpcCalls.some((call) => call.method === "card.markSeen")).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(slot.inspection.rpcCalls.find((call) => call.method === "card.markSeen")?.input).toEqual(
      { threadId: "thr_one", revision: 2, conversationSeq: 55 },
    );
  });

  it("collapses a side card and lets the user reopen it", async () => {
    const { rpc } = fixtures();
    renderPlacement("aside", rpc, { sidebarThreads: { threads: [thread("thr_one")] } });
    const card = await screen.findByRole("region", { name: "Chat card" });
    fireEvent.click(within(card).getByRole("button", { name: "Close chat card" }));
    expect(screen.queryByRole("region", { name: "Chat card" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Chat card" }));
    expect(screen.getByRole("region", { name: "Chat card" })).toBeTruthy();
  });

  it("shows a finished chat's completed view in the side card and leaves archive to the composer", async () => {
    const { rpc } = completedFixture();

    renderPlacement("aside", rpc, {
      pluginId: "glance",
      sdk: completionSdk(),
      sidebarThreads: { threads: [thread("thr_one"), thread("thr_next")] },
    });

    await screen.findByText("The completed result is delivered");
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.queryByText(/4 of 4/u)).toBeNull();
    expect(screen.queryByRole("group", { name: "Ready to archive" })).toBeNull();
  });

  it("keeps a single completed link directly below the result above folded evidence", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      card: cardSchema.parse({
        status: "done",
        phase: "done",
        headline: "Preview ready",
        deliverables: [{ title: "Preview", href: "/preview.html" }],
        proof: view.card.proof,
      }),
    };
    renderPlacement("aside", rpc);
    const result = await screen.findByText("Preview ready");
    const link = screen.getByRole("region", { name: "Deliverables" });
    expect(result.nextElementSibling).toBe(link);
    expect(screen.queryByRole("heading", { name: "Deliverables" })).toBeNull();
    expect(screen.getByText("12 tests passed").closest("details")?.open).toBe(false);
  });

  it("marks the title bar as running, done or failed", async () => {
    const cases = [
      [{ status: "working", phase: "build", headline: "Building the card" }, "active"],
      [
        { status: "done", phase: "done", headline: "Card shipped", sidebarSummary: "Card shipped" },
        "success",
      ],
      [
        {
          status: "blocked",
          phase: "ship",
          headline: "Release stopped",
          blocker: "Apple review rejected the build",
        },
        "error",
      ],
    ] as const;

    for (const [saved, tone] of cases) {
      const { data, rpc, view } = fixtures();
      data.view = { ...view, card: cardSchema.parse(saved) };

      const live: PluginSidebarThread = {
        ...thread("thr_one"),
        runtimeStatus: saved.status === "working" ? "active" : "idle",
      };

      const slot = renderPlacement("toolbar", rpc, { sidebarThreads: { threads: [live] } });

      const pill = await screen.findByRole("button", { name: "Chat card" });
      await waitFor(() => expect(pill.querySelector(`[data-tone="${tone}"]`)).not.toBeNull());
      fireEvent.click(pill);
      const popover = screen.getByRole("dialog", { name: "Chat card" });

      if (saved.status === "blocked") {
        const result = within(popover).getByText("Apple review rejected the build");
        expect(result.className).toContain("text-destructive");
      }

      slot.unmount();
    }
  });

  it("puts a status pill in the title bar and opens the corresponding card", async () => {
    const { rpc } = fixtures();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const slot = renderPlacement("toolbar", rpc);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Chat card" }).title).toBe(
        "Ready to review the preview",
      ),
    );

    const pill = screen.getByRole("button", { name: "Chat card" });
    expect(pill.querySelector("[aria-hidden=true].truncate")?.textContent).toBe("Needs you");
    expect(pill.className).toContain("bg-status-needs-you/16");
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen.getByText("Needs you. Ready to review the preview.", { exact: false }),
    ).toBeTruthy();
    expect(pill.querySelector('[data-tone="warning"]')).not.toBeNull();
    expect(screen.queryByText("Ship the redesigned preview")).toBeNull();
    vi.useFakeTimers();
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(slot.inspection.rpcCalls.some((call) => call.method === "card.markSeen")).toBe(false);

    placeToolbarPill(pill);
    fireEvent.click(pill);
    const popover = screen.getByRole("dialog", { name: "Chat card" });
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    expect(within(popover).getByText("Ship the redesigned preview")).toBeTruthy();
    expect(within(popover).getByText("Ready to review the preview")).toBeTruthy();
    expect(within(popover).getByText("Sam selects the release scope")).toBeTruthy();
    expect(within(popover).getByText("12 passed")).toBeTruthy();
    expect(within(popover).queryByRole("button", { name: /^Details/u })).toBeNull();
    expect(within(popover).getByText("12 tests passed").closest("details")?.open).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(slot.inspection.rpcCalls.find((call) => call.method === "card.markSeen")?.input).toEqual(
      { threadId: "thr_one", revision: 2, conversationSeq: 55 },
    );

    fireEvent.click(within(popover).getByRole("button", { name: "Close chat card" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pill);
    fireEvent.click(pill);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pill);
    fireEvent.click(pill);
    await act(() => vi.advanceTimersByTimeAsync(1));
    fireEvent.pointerDown(within(screen.getByRole("dialog")).getByText("Needs you"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.pointerDown(document.body, { button: 0 });
    await act(async () => {
      fireEvent.click(document.body);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(pill.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes the toolbar card when its clipped trigger leaves the visible pane", async () => {
    const intersections = new Map<Element, () => void>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          private readonly callback: (
            entries: Pick<IntersectionObserverEntry, "intersectionRatio" | "target">[],
          ) => void,
        ) {}

        observe(target: Element) {
          intersections.set(target, () => this.callback([{ target, intersectionRatio: 0 }]));
        }

        disconnect() {
          intersections.clear();
        }
      },
    );
    const { rpc } = fixtures();
    renderPlacement("toolbar", rpc);

    const pill = await screen.findByRole("button", { name: "Chat card" });
    fireEvent.click(pill);
    expect(screen.getByRole("dialog", { name: "Chat card" })).toBeTruthy();
    const clip = intersections.get(pill);
    expect(clip).toBeTypeOf("function");
    act(() => clip?.());

    expect(screen.queryByRole("dialog", { name: "Chat card" })).toBeNull();
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    expect(intersections.has(pill)).toBe(false);
  });

  it("marks a server-update wait with a progress bar in the quiet title-bar pill", async () => {
    const { data, rpc } = fixtures();
    data.view = null;
    data.diff = { ...data.diff, revision: null, changes: [], newReplies: 0 };

    const work = serverWork("waiting", "Finishing the Omnyo update", ["Server update"]);
    work.primary.reason.code = "external-wait";
    work.waits = [
      {
        id: "qmsg_update",
        reason: "Finishing the Omnyo update",
        actor: { kind: "external", id: null, label: "Server update" },
      },
    ];

    renderPlacement("toolbar", rpc, { experimental_threadWork: { thr_one: work } });

    const pill = await screen.findByRole("button", { name: "Chat card" });
    expect(pill.textContent).toContain("Finishing the Omnyo update");

    for (const className of ["rounded-full", "text-xs", "text-muted-foreground"])
      expect(pill.className).toContain(className);

    expect(pill.className).not.toContain("bg-status-needs-you");
    expect(pill.title).toBe("Finishing the Omnyo update");

    expect(pill.querySelector("[data-glance-update-progress]")).not.toBeNull();
    expect(pill.querySelector("[data-glance-update-progress] span")?.className).toContain(
      "animate-indeterminate-progress",
    );
  });

  it("shows other statuses as a short label without a progress bar", async () => {
    const { data, rpc } = fixtures();
    data.view = null;
    data.diff = { ...data.diff, revision: null, changes: [], newReplies: 0 };

    const work = serverWork("waiting", "The release job is still running.", ["Release job"]);
    work.primary.reason.code = "external-wait";
    work.waits = [
      {
        id: "wait_release",
        reason: "The release job is still running.",
        actor: { kind: "external", id: null, label: "Release job" },
      },
    ];

    renderPlacement("toolbar", rpc, { experimental_threadWork: { thr_one: work } });

    const pill = await screen.findByRole("button", { name: "Chat card" });
    expect(pill.textContent).toContain("The release job is still running.");
    expect(pill.querySelector("[aria-hidden=true].truncate")?.textContent).toBe("Waiting");
    expect(pill.className).not.toContain("bg-status-needs-you");
    expect(pill.querySelector("[data-glance-update-progress]")).toBeNull();
  });

  it("shows a recurring check in the title-bar pill and lets the card edit and stop it", async () => {
    const { rpc } = fixtures();

    let loop: { prompt: string; nextAtMs: number | null } | null = {
      prompt: "Check the soak",
      nextAtMs: Date.now() + 3 * 3_600_000,
    };

    const calls: { method: string; input: unknown }[] = [];

    const sdk: PluginSdkTestFakes = {
      plugins: {
        async callRpc(args) {
          if (args.pluginId !== "pursue") throw new Error("not under test");
          calls.push({ method: args.method, input: args.input });

          if (args.method === "pursue_clear_loop") loop = null;

          if (args.method === "pursue_edit_loop" && loop !== null)
            loop = { ...loop, prompt: "Check the soak again" };

          return args.outputSchema.parse({
            loop:
              loop === null
                ? null
                : { ...loop, intervalMs: 3_600_000, iterations: 1, maxIterations: null },
          });
        },
      },
    };

    renderPlacement("toolbar", rpc, { sdk });

    const pill = await screen.findByRole("button", { name: "Chat card" });
    await waitFor(() => expect(pill.querySelector("[data-glance-loop]")?.textContent).toBe("3h"));

    placeToolbarPill(pill);
    fireEvent.click(pill);
    const section = within(screen.getByRole("dialog")).getByRole("region", { name: "Loop" });
    expect(section.textContent).toContain("Next check in 3h · 1 check");
    expect(within(section).getByText("Check the soak")).toBeTruthy();

    fireEvent.click(within(section).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(section).getByRole("textbox", { name: "Loop prompt" }), {
      target: { value: "  Check the soak again " },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(section).getByText("Check the soak again")).toBeTruthy());
    expect(calls.find((call) => call.method === "pursue_edit_loop")?.input).toEqual({
      threadId: "thr_one",
      prompt: "Check the soak again",
    });

    fireEvent.click(within(section).getByRole("button", { name: "Stop loop" }));
    await waitFor(() => expect(pill.querySelector("[data-glance-loop]")).toBeNull());
    expect(screen.queryByRole("region", { name: "Loop" })).toBeNull();
  });

  it("shows the server's chat status in the side card and title bar when the chat has no card", async () => {
    const { data, rpc } = fixtures();
    data.view = null;
    data.diff = { ...data.diff, revision: null, changes: [], newReplies: 0 };

    const options = {
      rpc,
      experimental_threadWork: {
        thr_one: serverWork("waiting", "The release job is still running.", ["Release job"]),
      },
    };

    const aside = renderSlot(companion(), companionProps("aside"), options);
    const card = await aside.findByRole("region", { name: "Chat card" });

    expect(card.textContent).toContain("Waiting");
    expect(within(card).getByText("The release job is still running.")).toBeTruthy();
    expect(within(card).getByText("Release job")).toBeTruthy();
    aside.unmount();

    renderSlot(companion(), companionProps("toolbar"), options);
    const pill = await screen.findByRole("button", { name: "Chat card" });
    expect(pill.textContent).toContain("The release job is still running.");
    expect(pill.querySelector('[data-tone="pending"]')).not.toBeNull();
    fireEvent.click(pill);
    expect(
      within(screen.getByRole("dialog", { name: "Chat card" })).getByText("Release job"),
    ).toBeTruthy();
  });

  it("keeps a fresh working headline compact and discloses facts with an unlinked evidence count", async () => {
    const { data, rpc, view } = fixtures();
    data.view = {
      ...view,
      proofs: [],
      staleSince: null,
      card: cardSchema.parse({
        goal: "Build a crystal clear status card",
        status: "working",
        phase: "build",
        headline: "Wiring progress bars and proof rows",
        next: "Run plugin verification",
        facts: [
          { label: "Checks", value: "18/18" },
          { label: "Status", value: "Passing cleanly across targets" },
        ],
        proof: [{ kind: "reproduced", claim: "Glance renders cleanly", command: "pnpm test" }],
      }),
    };

    const live = {
      ...thread("thr_one"),
      status: "active" as const,
      runtimeStatus: "active" as const,
    };

    renderInline(rpc, {
      sidebarThreads: { threads: [live] },
      experimental_threadWork: {
        thr_one: serverWork("working", "The agent is working.", ["Agent"]),
      },
    });

    const toggle = await screen.findByRole("button", { name: "Chat card" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("data-glance-kind")).toBe("working");
    expect(toggle.textContent).toBe("Wiring progress bars and proof rows");
    expect(toggle.textContent).not.toContain("Working");
    expect(toggle.textContent).not.toContain("Chat moved on");
    expect(toggle.querySelector("[data-glance-mark='working']")).not.toBeNull();
    expect(toggle.querySelector("[data-glance-fade]")).not.toBeNull();

    fireEvent.click(toggle);
    expect(cardToggle().getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: /^Details/u })).toBeNull();
    expect(screen.getByText("Building")).toBeTruthy();
    expect(screen.getByText("1 unlinked")).toBeTruthy();
    expect(screen.getByText("Evidence").closest("details")?.open).toBe(false);
    fireEvent.click(screen.getByText("Evidence"));
    expect(screen.getByText("Build a crystal clear status card")).toBeTruthy();
    expect(screen.getByText("Run plugin verification")).toBeTruthy();
    expect(screen.getByText("18/18")).toBeTruthy();
    expect(screen.getByText("Glance renders cleanly")).toBeTruthy();
    expect(screen.getByText("Not linked")).toBeTruthy();
  });
});

type SharedInboxSnapshot = NonNullable<
  ReturnType<PluginSdkApp["experimental_useInboxSnapshot"]>["snapshot"]
>;

function statusSnapshot(
  state: "finished" | "needs-you" | "failed",
  reason: string,
): SharedInboxSnapshot {
  return {
    revision: "status-test",
    generatedAt: 0,
    waiting: [],
    running: [],
    shelf: [],
    lastMove: null,
    counts: {
      needsYou: state === "needs-you" ? 1 : 0,
      inbox: 1,
      questions: 0,
      running: 0,
      waiting: 0,
      onYou: [],
      nextBackAt: null,
    },
    inbox: [
      {
        threadId: "thr_one",
        projectId: "proj_one",
        title: "Fixture",
        shelved: false,
        automationId: null,
        state,
        reason: {
          kind: state === "finished" ? "unassessed" : "ask",
          text: reason,
          threadId: "thr_one",
        },
        recap: null,
        archiveReady: false,
        optionalQuestion: null,
        pendingResults: 0,
        view: "inbox",
        card: null,
        waiting: null,
        running: null,
        runs: null,
        incident: null,
        sortAt: 0,
        latch: "fixture",
      },
    ],
  };
}

describe("shared Inbox companion status", () => {
  for (const saved of [false, true]) {
    for (const placement of ["toolbar", "aside", "inline"] as const) {
      it.each([
        ["finished", "Unassessed", false],
        ["needs-you", "Needs you", false],
        ["failed", "Failed", false],
        ["finished", "Unassessed", true],
      ] as const)(
        `${placement} uses %s (%s, stale %s) (saved ${saved})`,
        async (state, label, stale) => {
          const { data, rpc } = fixtures();

          if (!saved) data.view = null;
          const work = serverWork("open", "No completion assessment is available.");
          const live = { ...thread("thr_one"), experimental_work: work };
          const reason = "Review the prepared candidate";
          renderPlacement(placement, rpc, {
            pluginId: "glance",
            sidebarThreads: { threads: [live] },
            experimental_threadWork: { thr_one: work },
            inboxSnapshot: {
              snapshot: statusSnapshot(state, reason),
              stale,
              status: stale ? "error" : "ready",
            },
          });
          await screen.findAllByText(reason, { exact: false }, { timeout: 500 });
          expect(document.body.textContent).toContain(label);
          expect(
            screen.queryByText("No completion assessment is available.", { exact: false }),
          ).toBeNull();

          if (stale) expect(await screen.findAllByText("Status stale")).not.toHaveLength(0);
          expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
        },
      );
    }
  }
});

describe("shared Inbox archive readiness", () => {
  for (const saved of [false, true]) {
    it.each([false, true])(
      `gates inline archive by both sources (saved ${saved}, server %s)`,
      async (archiveReady) => {
        const { data, rpc } = fixtures();

        if (!saved) data.view = null;
        const work = serverWork("ready-to-archive", "Candidate review finished");
        const live = { ...thread("thr_one"), experimental_work: work };
        const snapshot = statusSnapshot("finished", "Candidate review finished");
        snapshot.inbox[0]!.archiveReady = archiveReady;

        if (archiveReady) snapshot.inbox[0]!.reason.kind = "recap";
        renderPlacement("inline", rpc, {
          pluginId: "glance",
          sdk: tidy({ ids: ["thr_one"], fails: false }),
          sidebarThreads: { threads: [live] },
          experimental_threadWork: { thr_one: work },
          inboxSnapshot: { snapshot },
        });
        await screen.findAllByText("Candidate review finished", { exact: false });

        if (archiveReady)
          expect(await screen.findByRole("button", { name: "Archive" })).toBeTruthy();
        else expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
      },
    );
  }

  it.each([false, true])(
    "gates the composer archive badge by server readiness %s",
    async (archiveReady) => {
      const snapshot = statusSnapshot("finished", "Candidate review finished");
      snapshot.inbox[0]!.archiveReady = archiveReady;

      if (archiveReady) snapshot.inbox[0]!.reason.kind = "recap";
      renderSlot(
        composerReadiness(),
        {},
        {
          pluginId: "glance",
          sdk: tidy({ ids: ["thr_one"], fails: false }),
          composer: { scope: { kind: "thread", threadId: "thr_one" } },
          sidebarThreads: { threads: [thread("thr_one")] },
          inboxSnapshot: { snapshot },
        },
      );

      await act(async () => {});

      if (archiveReady)
        expect(await screen.findByRole("group", { name: "Ready to archive" })).toBeTruthy();
      else {
        await waitFor(() =>
          expect(screen.queryByRole("group", { name: "Ready to archive" })).toBeNull(),
        );
      }
    },
  );

  it.each(["live", "saved", "compact", "phone", "status only"] as const)(
    "shows one archive status and each available detail once in the %s composer",
    async (mode) => {
      phoneViewport = mode === "phone";
      const compact = mode === "compact";
      const saved = mode === "saved";
      const statusOnly = mode === "status only";
      const { data, rpc, view } = fixtures();
      const summary = "Updated the desktop player";
      const reason = "The shortcut and build match";
      data.view = saved
        ? {
            ...view,
            card: cardSchema.parse({
              status: "done",
              phase: "done",
              goal: view.card.goal,
              facts: view.card.facts,
              headline: reason,
            }),
          }
        : null;

      const work = serverWork(
        "ready-to-archive",
        statusOnly ? "Ready to archive" : reason + ". (reported by the agent)",
      );

      work.assessment.recap = statusOnly ? null : summary;
      const snapshot = statusSnapshot("finished", statusOnly ? "Ready to archive" : reason);
      snapshot.inbox[0]!.archiveReady = true;
      snapshot.inbox[0]!.reason.kind = "recap";
      renderSlot(
        { component: () => <ComposerWithPanel compact={compact} /> },
        {},
        {
          pluginId: "glance",
          rpc,
          sdk: tidy({ ids: ["thr_one"], fails: false }),
          composer: { scope: { kind: "thread", threadId: "thr_one" } },
          sidebarThreads: { threads: [thread("thr_one")] },
          experimental_threadWork: { thr_one: work },
          inboxSnapshot: { snapshot },
        },
      );
      const toggle = () => screen.getByRole("button", { name: "Glance" });

      const visible = (text: string) =>
        screen.queryAllByText(text, { exact: false }).filter((node) => !isInaccessible(node));

      const checkOverview = () => {
        const row = screen.queryByRole("group", { name: "Ready to archive" });
        expect(visible("Ready to archive")).toHaveLength(1);
        expect((compact ? row : toggle())?.contains(visible("Ready to archive")[0]!)).toBe(true);
        expect(visible(summary)).toHaveLength(statusOnly || phoneViewport ? 0 : 1);
        expect(visible(reason)).toHaveLength(statusOnly ? 0 : 1);

        if (phoneViewport) {
          expect(row).toBeNull();
        } else {
          expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(1);
        }
      };

      await waitFor(checkOverview);
      fireEvent.click(toggle());

      if (saved) await screen.findByText("12 passed");
      expect(screen.getByRole("region", { name: "Glance" })).toBeTruthy();
      checkOverview();
      fireEvent.click(toggle());
      checkOverview();
    },
  );

  it("shows cleaned chat recap and distinct archive reason in composer readiness without RPCs", async () => {
    const work = serverWork("ready-to-archive", "All checks passed (reported by the agent)");
    work.assessment.recap = "Shipped overview fixes for Ready to archive (reported by the agent)";
    const live = { ...thread("thr_one"), experimental_work: work };
    const snapshot = statusSnapshot("finished", "All checks passed");
    snapshot.inbox[0]!.archiveReady = true;
    snapshot.inbox[0]!.reason.kind = "recap";

    const slot = renderSlot(
      composerReadiness(),
      {},
      {
        pluginId: "glance",
        sdk: tidy({ ids: ["thr_one"], fails: false }),
        composer: { scope: { kind: "thread", threadId: "thr_one" } },
        sidebarThreads: { threads: [live] },
        experimental_threadWork: { thr_one: work },
        inboxSnapshot: { snapshot },
      },
    );

    const group = await screen.findByRole("group", { name: "Ready to archive" });
    expect(group.textContent).toContain("Shipped overview fixes for Ready to archive");
    expect(group.textContent).toContain("All checks passed");
    expect(group.textContent).not.toContain("(reported by the agent)");
    expect(slot.inspection.rpcCalls).toEqual([]);
  });

  it("falls back to inbox snapshot recap and avoids duplicate summary and reason text", async () => {
    const work = serverWork("ready-to-archive", "Shipped overview fixes (reported by the agent)");
    work.assessment.recap = null;
    const live = { ...thread("thr_one"), experimental_work: work };
    const snapshot = statusSnapshot("finished", "Shipped overview fixes");
    snapshot.inbox[0]!.archiveReady = true;
    snapshot.inbox[0]!.reason.kind = "recap";
    snapshot.inbox[0]!.recap = "Shipped overview fixes";

    renderSlot(
      composerReadiness(),
      {},
      {
        pluginId: "glance",
        sdk: tidy({ ids: ["thr_one"], fails: false }),
        composer: { scope: { kind: "thread", threadId: "thr_one" } },
        sidebarThreads: { threads: [live] },
        experimental_threadWork: { thr_one: work },
        inboxSnapshot: { snapshot },
      },
    );

    const group = await screen.findByRole("group", { name: "Ready to archive" });
    expect(group.textContent?.match(/Shipped overview fixes/g)).toHaveLength(1);
    expect(group.textContent).not.toContain("(reported by the agent)");
  });
});

describe("finished subtitles", () => {
  it.each([
    ["finished", false, "Candidate review finished"],
    ["finished", true, null],
    ["needs-you", false, null],
    ["failed", false, null],
  ] as const)("a %s chat (archive ready %s) gets %s", (state, archiveReady, expected) => {
    const { entry } = fixtures();
    const snapshot = statusSnapshot(state, "Candidate review finished");
    snapshot.inbox[0]!.archiveReady = archiveReady;

    if (archiveReady) snapshot.inbox[0]!.reason.kind = "recap";

    expect(finishedSubtitles([entry], [], viewsFromSnapshot(snapshot)).get("thr_one") ?? null).toBe(
      expected,
    );
  });

  it("keeps the open obligation visible over a saved result and removes it when live work resumes", () => {
    const { entry } = fixtures();
    const snapshot = statusSnapshot("finished", "Run the release check");
    snapshot.inbox[0]!.reason.kind = "recap";
    const cards = [{ ...entry, status: "done" as const }];
    const views = viewsFromSnapshot(snapshot);
    expect(finishedSubtitles(cards, [], views).get("thr_one")).toBe("Run the release check");
    expect(finishedSubtitles(cards, [{ ...thread("thr_one"), status: "active" }], views).size).toBe(
      0,
    );
  });

  it("clears a saved open subtitle when the current thread is ready", () => {
    const { entry } = fixtures();
    const snapshot = statusSnapshot("finished", "Open - Run the release check");
    const views = viewsFromSnapshot(snapshot);

    const ready = {
      ...thread("thr_one"),
      experimental_work: serverWork("ready-to-archive", "Delivered"),
    };

    expect(finishedSubtitles([entry], [], views).get("thr_one")).toBe("Run the release check");
    expect(finishedSubtitles([entry], [ready], views).size).toBe(0);
  });

  it("skips chats without a server view and bounds long single-token reasons", () => {
    const { entry } = fixtures();

    expect(finishedSubtitles([{ ...entry, status: "done" }], [], new Map()).size).toBe(0);

    const text = finishedSubtitles(
      [entry],
      [],
      viewsFromSnapshot(statusSnapshot("finished", "A".repeat(160))),
    ).get("thr_one");

    expect(text).toHaveLength(48);
    expect(text?.endsWith("…")).toBe(true);
  });

  it.each(["turn_1", null])(
    "renders a run failure without child redirect UI for turn %s",
    async (turnId) => {
      const { rpc } = fixtures();
      const retrySpy = vi.fn().mockResolvedValue({});
      const dismissSpy = vi.fn().mockResolvedValue({ acknowledged: true });

      const failedWork: ServerWork = {
        ...serverWork("failed", "Hardware key required", ["Next owner unconfirmed"]),
        failures: [
          {
            code: "run-failed",
            text: "Daybreak Blue hardware key required",
            sourceId: "thr_parent",
            failureId: "fail_1",
            turnId,
            next: "Re-authenticate and retry.",
          },
        ],
      };

      renderSlot(
        { component: GlanceStatusSurfaces },
        { showComposer: false },
        {
          pluginId: "glance",
          rpc,
          sdk: {
            experimental_inbox: { acknowledgeFailure: dismissSpy },
            threads: { experimental_continue: retrySpy },
          },
          composer: { scope: { kind: "thread", threadId: "thr_parent" } },
          sidebarThreads: { threads: [thread("thr_parent")] },
          experimental_threadWork: { thr_parent: failedWork },
        },
      );

      const toggle = await screen.findByRole("button", { name: "Chat card" });

      if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);

      const banner = await screen.findByRole("alert", { name: "Run failed" });
      expect(banner.textContent).toContain("Daybreak Blue hardware key required");
      expect(within(banner).queryByRole("button", { name: "Open chat" })).toBeNull();

      fireEvent.click(within(banner).getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(retrySpy).toHaveBeenCalledTimes(1));
      expect(retrySpy.mock.calls[0]?.[0]).toEqual({ threadId: "thr_parent", now: true });

      fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" }));
      await waitFor(() => expect(dismissSpy).toHaveBeenCalledTimes(1));

      expect(dismissSpy.mock.calls[0]?.[0]).toEqual({
        threadId: "thr_parent",
        failureId: "fail_1",
        turnId,
        reason: "Dismissed in Glance",
      });
    },
  );

  it("names a failed background job without chat actions that cannot reach it", async () => {
    const { rpc } = fixtures();

    const failedWork: ServerWork = {
      ...serverWork("failed", "Private release 1.0.323 stopped", ["You"]),
      failures: [
        {
          code: "private-release-failed",
          text: "Private release 1.0.323 (iOS build 132) stopped: the release commit left main.",
          sourceId: "1.0.323-ios-132",
        },
        {
          code: "private-release-failed",
          text: "Private release 1.0.321 (iOS build 131) stopped: Unexpected end of JSON input.",
          sourceId: "1.0.321-ios-131",
        },
        {
          code: "private-release-failed",
          text: "Private release 1.0.320 (iOS build 130) stopped: origin/main kept advancing.",
          sourceId: "1.0.320-ios-130",
        },
      ],
    };

    const slot = renderSlot(
      composerReadiness(),
      {},
      {
        pluginId: "glance",
        rpc,
        composer: { scope: { kind: "thread", threadId: "thr_release" } },
        sidebarThreads: { threads: [thread("thr_release")] },
        experimental_threadWork: { thr_release: failedWork },
      },
    );

    const banner = await screen.findByRole("alert", { name: "Background job failed" });
    expect(banner.textContent).toContain("stopped: the release commit left main.");
    expect(banner.textContent).not.toContain("Child");
    expect(banner.textContent).not.toContain("Next:");
    expect(banner.textContent).not.toContain("1.0.321");

    for (const name of ["Open chat", "Retry", "Dismiss"])
      expect(within(banner).queryByRole("button", { name })).toBeNull();

    fireEvent.click(within(banner).getByRole("button", { name: "+2 more" }));
    expect(banner.textContent).toContain("Unexpected end of JSON input.");
    expect(banner.textContent).toContain("origin/main kept advancing.");
    expect(within(banner).getByRole("button", { name: "Show less" })).toBeTruthy();
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("renders amber non-blocking warning banners for skipped notices and dismisses via noticeAction", async () => {
    const { rpc } = fixtures();

    const callRpc = vi.fn(async ({ method }: { method: string }) =>
      method === "ready_ids"
        ? { threadIds: [], revision: 1 }
        : { ok: true, value: { dismissedAt: 1234 } },
    );

    const noticeWork: ServerWork = {
      ...serverWork("waiting", "Watching for new errors · 1 skipped", ["Omnyo Sentry Auto-Solve"]),
      notices: [
        {
          id: "sm-skip:inv_1",
          severity: "warning",
          code: "step-skipped",
          title: "OMNYO-N · Replicate bug · try 1 skipped",
          text: "Hardware security key required to unlock Daybreak Blue.",
          sourceId: "thr_child_skip",
          next: "Approve the key prompt or dismiss this skipped step.",
          action: {
            pluginId: "state-machines",
            kind: "dismiss-skipped",
            refId: "ins_1:inv_1",
          },
        },
      ],
    };

    renderSlot(
      composerReadiness(),
      {},
      {
        pluginId: "glance",
        rpc,
        sdk: {
          plugins: {
            async callRpc(args) {
              return args.outputSchema.parse(await callRpc(args));
            },
          },
        },
        composer: { scope: { kind: "thread", threadId: "thr_home" } },
        sidebarThreads: { threads: [thread("thr_home")] },
        experimental_threadWork: { thr_home: noticeWork },
      },
    );

    const banner = await screen.findByRole("status", {
      name: "OMNYO-N · Replicate bug · try 1 skipped",
    });

    expect(banner.getAttribute("data-notice-tone")).toBe("warning");
    expect(banner.textContent).toContain("Hardware security key required to unlock Daybreak Blue.");

    fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(callRpc).toHaveBeenCalledWith(
        expect.objectContaining({
          pluginId: "state-machines",
          method: "sm_exception_dismiss",
          input: { instanceId: "ins_1", invocationId: "inv_1" },
        }),
      ),
    );
  });

  it("keeps one compact job failure banner without child redirect when the companion has no stored card", async () => {
    phoneViewport = true;
    const { data, rpc } = fixtures();
    data.view = null;

    const work: ServerWork = {
      ...serverWork("failed", "Background job failed"),
      failures: [
        {
          code: "job-failed",
          sourceId: "job_1",
          text: "Review the failed background job.",
        },
      ],
    };

    const slot = renderSlot(
      { component: GlanceStatusSurfaces },
      {},
      {
        rpc,
        composer: { scope: { kind: "thread", threadId: "thr_one" } },
        sidebarThreads: { threads: [thread("thr_one")] },
        experimental_threadWork: { thr_one: work },
      },
    );

    const inline = '[data-glance-status-surface="card"]';
    const composer = '[data-glance-status-surface="composer"]';
    await waitFor(() => expect(slot.container.querySelector(inline)).toBeTruthy());

    const failure = screen.getByRole("alert", { name: "Background job failed" });
    expect(failure.closest(composer)).toBeTruthy();
    expect(within(failure).queryByRole("button", { name: "Open chat" })).toBeNull();

    slot.rerender(<GlanceStatusSurfaces showComposer={false} />);
    expect(
      screen.getByRole("alert", { name: "Background job failed" }).closest(inline),
    ).toBeTruthy();
  });

  it("keeps a self failure in the expanded compact card and shows its shared notices once", async () => {
    phoneViewport = true;
    const { rpc } = fixtures();

    const work: ServerWork = {
      ...serverWork("failed", "This run stopped."),
      notices: ["First notice", "Second notice"].map((title) => ({
        id: title,
        code: "step-skipped",
        severity: "warning" as const,
        title,
        text: "A background step was skipped.",
        sourceId: "thr_child",
      })),
    };

    const slot = renderSlot(
      { component: GlanceStatusSurfaces },
      {},
      {
        rpc,
        composer: { scope: { kind: "thread", threadId: "thr_one" } },
        sidebarThreads: { threads: [thread("thr_one")] },
        experimental_threadWork: { thr_one: work },
      },
    );

    const toggle = await screen.findByRole("button", { name: "Chat card" });

    if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);

    const selfFailure = screen.getByRole("alert", { name: "Run failed" });
    expect(selfFailure.closest('[data-glance-status-surface="card"]')).toBeTruthy();
    expect(within(selfFailure).getByRole("button", { name: "Retry" })).toBeTruthy();

    for (const { title } of work.notices ?? []) {
      const notice = screen.getByRole("status", { name: title });
      expect(notice.closest('[data-glance-status-surface="composer"]')).toBeTruthy();
    }

    slot.rerender(<GlanceStatusSurfaces showComposer={false} />);

    for (const { title } of work.notices ?? []) {
      const notice = screen.getByRole("status", { name: title });
      expect(notice.closest('[data-glance-status-surface="card"]')).toBeTruthy();
    }
  });

  it("suppresses duplicate self-failure composer banners while keeping inline companion cards", async () => {
    phoneViewport = true;
    const { rpc } = fixtures();

    const unconfirmedWork = serverWork("failed", "The run stopped on a sandbox limit.", [
      "Next owner unconfirmed",
    ]);

    renderSlot(
      composerReadiness(),
      {},
      {
        pluginId: "glance",
        rpc,
        composer: { scope: { kind: "thread", threadId: "thr_phone" } },
        sidebarThreads: { threads: [thread("thr_phone")] },
        experimental_threadWork: { thr_phone: unconfirmedWork },
      },
    );

    await waitFor(() => expect(screen.queryByRole("alert", { name: "Run failed" })).toBeNull());

    cleanup();

    const slot = renderInline(
      {
        ...rpc,
        "card.read": () => ({ view: null }),
        "card.get": () => ({ view: null, conversationSeq: 0 }),
      },
      {
        sidebarThreads: { threads: [thread("thr_phone")] },
        experimental_threadWork: { thr_phone: unconfirmedWork },
      },
      "thr_phone",
    );

    const strip = await slot.findByRole("alert", { name: "Run failed" });
    expect(strip.textContent).toContain("The run stopped on a sandbox limit.");
    expect(strip.textContent).not.toContain("Next");
    expect(within(strip).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(strip).queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
});
