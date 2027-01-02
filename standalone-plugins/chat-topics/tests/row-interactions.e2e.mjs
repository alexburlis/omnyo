import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve, sep } from "node:path";
import { build } from "esbuild";
import { chromium, webkit } from "playwright-core";
import {
  createBrowserPluginModuleLoader,
  loadReactPluginRuntimeSources,
} from "../../test-harness/playwright-plugin-app.mjs";
import { work } from "./work-fixtures.ts";
import {
  card,
  question,
  entry as inboxEntry,
  snapshot as inboxSnapshot,
  waiting as inboxWaiting,
} from "./inbox-fixtures.ts";

const origin = "https://chat-topics-row.test";

const zodRoot = dirname(createRequire(import.meta.url).resolve("zod/package.json"));

const moduleSources = await loadReactPluginRuntimeSources(import.meta.url, {
  includeSonner: true,
});

const bundlePaths = process.argv.slice(2).filter((value) => !value.startsWith("--"));

const bundle = await readFile(resolve(bundlePaths[0] ?? "dist/app.js"), "utf8");

const css = await readFile(resolve(bundlePaths[1] ?? "dist/app.css"), "utf8");

const taskManagerOnly = process.argv.includes("--task-manager-only");

if (taskManagerOnly) {
  const ui = createRequire(createRequire(import.meta.url).resolve("@omnyo/shared-ui/popover"));

  const overlays = await build({
    stdin: {
      contents:
        'export * as popover from "@radix-ui/react-popover"; export * as contextMenu from "@radix-ui/react-context-menu";',
      resolveDir: dirname(ui.resolve("@omnyo/shared-ui/popover")),
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    external: ["react", "react-dom"],
  });

  moduleSources.overlays = overlays.outputFiles[0].text;
}

const shelfOnly = process.argv.includes("--shelf-only");

const summariesOnly = process.argv.includes("--summaries-only");

const descriptionAlignmentOnly = process.argv.includes("--description-alignment-only");

const waitingOnly = process.argv.includes("--waiting-only");

const needsYouOnly = process.argv.includes("--needs-you-only");

const runningTitleOnly = process.argv.includes("--running-title-only");

const conversationsOnly =
  process.argv.includes("--conversations-only") ||
  process.argv.includes("--conversation-rows-only");

if (runningTitleOnly || conversationsOnly) {
  const reactDom = dirname(createRequire(import.meta.url).resolve("react-dom/package.json"));
  moduleSources["react-dom/client"] = await readFile(
    resolve(reactDom, "cjs/react-dom-profiling.profiling.js"),
    "utf8",
  );
}

const inboxLoadingOnly = process.argv.includes("--inbox-loading-only");

const runningOnly = process.argv.includes("--running-only");

const projectAttentionOnly = process.argv.includes("--project-attention-only");

const headerOnly = runningOnly || projectAttentionOnly || process.argv.includes("--header-only");

const selectionOnly = process.argv.includes("--selection-only");

const groupsOnly = process.argv.includes("--groups-only");

const diagnosticsOnly = process.argv.includes("--diagnostics-only");

const subagentsOnly = process.argv.includes("--subagents-only");

const childToggleOnly = process.argv.includes("--child-toggle-only");

const hoverStabilityOnly = process.argv.includes("--hover-stability-only");

const childFailureOnly = process.argv.includes("--inbox-child-failure-only");

const runningFamily = process.argv.includes("--inbox-running-family-only");

const restingFamily = process.argv.includes("--inbox-resting-family-only");

const waitingFamily = process.argv.includes("--inbox-waiting-family-only");

const inboxFamilyOnly =
  runningFamily || restingFamily || waitingFamily || process.argv.includes("--inbox-family-only");

const browserServer =
  (taskManagerOnly ||
    conversationsOnly ||
    childToggleOnly ||
    subagentsOnly ||
    inboxFamilyOnly ||
    process.argv.includes("--spinner-only")) &&
  !process.argv.includes("--webkit")
    ? await chromium.launchServer({ channel: "chrome", headless: true, chromiumSandbox: true })
    : null;

const browser =
  browserServer !== null
    ? await chromium.connect(browserServer.wsEndpoint())
    : process.argv.includes("--webkit")
      ? await webkit.launch({ headless: true })
      : await chromium.launch({ channel: "chrome", headless: true });

const checks = [];

const motionEvidence = process.env.OMNYO_TEST_MOTION_EVIDENCE ?? null;

if (motionEvidence !== null) await mkdir(motionEvidence, { recursive: true });

try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    hasTouch: process.argv.includes("--touch"),
    deviceScaleFactor: process.argv.includes("--shared-spinners") ? 2 : 1,
  });

  if (childToggleOnly || subagentsOnly || inboxLoadingOnly)
    await page.emulateMedia({ reducedMotion: "reduce" });

  page.on("pageerror", (error) => console.error(error.message));
  page.setDefaultTimeout(5000);

  const toggleFeedChildren = async (parent) => {
    const main = parent.locator(":scope > .ctf-row-surface > .ctf-row-main");
    await main.hover();
    await main.locator(".ct-kids").click();
  };

  const expandRunning = async () => {
    const toggle = page.locator('[data-feed-running][aria-expanded="false"]');

    if ((await toggle.count()) > 0) await toggle.click();
  };

  const bundleDigest = () => createHash("sha256").update(bundle).digest("hex");

  const finishRun = async ({
    reportedChecks = checks,
    digest = false,
    closeServer = false,
  } = {}) => {
    await page.evaluate(() => globalThis.__rowInteractions.close());

    if (closeServer && browserServer !== null) await browserServer.kill();
    else await browser.close();

    const payload = { status: "passed", checks: reportedChecks, productionWrites: 0 };

    if (digest) payload.bundleSha256 = bundleDigest();
    console.log(JSON.stringify(payload));
    process.exit(0);
  };

  const setScope = (scope, active) =>
    page.evaluate(
      ([nextScope, nextActive]) => {
        const fixture = globalThis.__rowInteractions;

        if (nextActive !== undefined) fixture.active = nextActive;
        fixture.scope = nextScope;
        fixture.render();
      },
      [scope, active],
    );

  const patchThread = (id, value) =>
    page.evaluate(
      ([threadId, patch]) => globalThis.__rowInteractions.patch(threadId, patch),
      [id, value],
    );

  const setActive = (active) =>
    page.evaluate((next) => {
      const fixture = globalThis.__rowInteractions;

      fixture.active = next;
      fixture.render();
    }, active);

  const activeId = () => page.evaluate(() => globalThis.__rowInteractions.active);

  const resolveLastInbox = async (snapshot) => {
    await page.waitForFunction(() => globalThis.__rowInteractions.inboxRequests.length > 0);
    await page.evaluate(
      (next) => globalThis.__rowInteractions.inboxRequests.at(-1).resolve(next),
      snapshot,
    );
  };

  const needsYou = (id, title) =>
    inboxEntry(id, {
      title,
      card: { ...inboxEntry(id).card, kind: "question", questionMode: "required" },
    });

  const fixtureInbox = (change = {}) =>
    inboxSnapshot({
      inbox: [
        needsYou("human", "Needs input"),
        inboxEntry("error", { title: "Failed chat" }),
        inboxEntry("pinned", { title: "Pinned chat" }),
      ],
      running: [inboxEntry("active", { title: "Active chat", view: "running", card: null })],
      waiting: [inboxWaiting("callback", { group: "comes-back" })],
      ...change,
    });

  let suppliedInboxRevision = 0;

  const supplyInbox = async (change) => {
    suppliedInboxRevision += 1;
    const snapshot = { ...change, revision: `supplied-${suppliedInboxRevision}` };
    await page.waitForFunction(() =>
      globalThis.__rowInteractions.inboxRequests.some((request) => !request.settled),
    );
    await page.evaluate((snapshot) => {
      for (const request of globalThis.__rowInteractions.inboxRequests)
        if (!request.settled) request.resolve(snapshot);
    }, snapshot);
    await page.locator("[data-feed]").waitFor();
  };

  const spinnerArtwork = new Set();
  await page.route(`${origin}/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;

    if (pathname === "/__chat-topics-row-fixture.js")
      return route.fulfill({ contentType: "text/javascript", body: bundle });

    if (pathname === "/chat-spinner-dark.webp" || pathname === "/chat-spinner-light.webp") {
      spinnerArtwork.add(pathname);

      return route.fulfill({
        contentType: "image/webp",
        body: await readFile(new URL("../../../apps/app/src/assets" + pathname, import.meta.url)),
      });
    }

    if (pathname.startsWith("/__zod/")) {
      const target = resolve(zodRoot, pathname.slice("/__zod/".length));

      if (!target.startsWith(zodRoot + sep)) return route.abort();

      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(target, "utf8"),
      });
    }

    return route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><html><head></head><body></body></html>",
    });
  });
  await page.addInitScript(
    `globalThis.__createPluginModuleLoader = ${createBrowserPluginModuleLoader.toString()};`,
  );

  const runtimeSetup = [
    async ([sources, groupsOnly]) => {
      const load = globalThis.__createPluginModuleLoader()(sources);
      const zod = await import("/__zod/index.js");

      const react = load("react");
      const MenuState = react.createContext(null);
      const PopoverState = react.createContext(false);

      const noopComponent = ({ children }) => children ?? null;

      const forwardDiv = react.forwardRef(({ children, ...props }, ref) =>
        react.createElement("div", { ref, ...props }, children),
      );

      const renderItem =
        (onSelect) =>
        ({ children, onSelect: fn, disabled, ...props }) => {
          const menu = react.useContext(MenuState);

          return react.createElement(
            "div",
            {
              ...props,
              role: "menuitem",
              "data-disabled": disabled ? "" : undefined,
              onClick: () => {
                if (disabled) return;
                onSelect?.(props);
                fn?.(new Event("select"));
                menu.setOpen(false);
                menu.closeFocus.current?.({ preventDefault: () => {} });
              },
            },
            children,
          );
        };

      const contextMenu = groupsOnly
        ? {
            Root: ({ children }) => {
              const [open, setOpen] = react.useState(false);
              const closeFocus = react.useRef(null);

              return react.createElement(
                MenuState.Provider,
                { value: { open, setOpen, closeFocus } },
                children,
              );
            },
            Trigger: ({ children, disabled }) => {
              const menu = react.useContext(MenuState);

              return react.cloneElement(children, {
                onContextMenu: (event) => {
                  if (disabled) return;
                  event.preventDefault();
                  menu.setOpen(true);
                },
              });
            },
            Portal: ({ children }) => (react.useContext(MenuState).open ? children : null),
            Content: ({ children, className, onCloseAutoFocus, "aria-label": label }) => {
              react.useContext(MenuState).closeFocus.current = onCloseAutoFocus ?? null;

              return react.createElement(
                "div",
                { role: "menu", className, "aria-label": label },
                children,
              );
            },
            Item: renderItem(),
            CheckboxItem: ({ children, onCheckedChange, checked, disabled, ...props }) => {
              const menu = react.useContext(MenuState);

              return react.createElement(
                "div",
                {
                  ...props,
                  role: "menuitemcheckbox",
                  "aria-checked": Boolean(checked),
                  "data-disabled": disabled ? "" : undefined,
                  onClick: () => {
                    if (disabled) return;
                    onCheckedChange?.(!checked);
                    menu.setOpen(false);
                  },
                },
                children,
              );
            },
            ItemIndicator: ({ children }) => children,
            Label: ({ children, ...props }) => react.createElement("div", props, children),
            Separator: (props) => react.createElement("div", { role: "separator", ...props }),
            Sub: ({ children }) => children,
            SubTrigger: renderItem(),
            SubContent: ({ children, ...props }) => react.createElement("div", props, children),
            RadioGroup: ({ children, ...props }) => react.createElement("div", props, children),
            RadioItem: renderItem(),
          }
        : {
            Root: ({ children }) => children,
            Trigger: ({ children }) => children,
            Portal: () => null,
            Content: () => null,
            Item: () => null,
            CheckboxItem: () => null,
            ItemIndicator: () => null,
            Label: () => null,
            Separator: () => null,
            Sub: ({ children }) => children,
            SubTrigger: () => null,
            SubContent: () => null,
            RadioGroup: () => null,
            RadioItem: () => null,
          };

      const IconStub = ({ name, className, ...props }) =>
        react.createElement(
          "svg",
          { ...props, className, "data-icon": name, viewBox: "0 0 24 24" },
          name === "ChevronRight"
            ? react.createElement("path", {
                d: "M9 6L15 12L9 18",
                fill: "none",
                stroke: "currentColor",
                strokeWidth: 1.5,
              })
            : name === "MoreHorizontal"
              ? [5, 12, 19].map((cx) =>
                  react.createElement("circle", {
                    key: cx,
                    cx,
                    cy: 12,
                    r: 1.5,
                    fill: "currentColor",
                  }),
                )
              : react.createElement("circle", { cx: 6, cy: 6, r: 5 }),
        );

      const joinClasses = (...inputs) =>
        inputs
          .flat(Infinity)
          .filter(Boolean)
          .map((value) => String(value).trim())
          .filter(Boolean)
          .join(" ");

      globalThis.__omnyoPluginRuntime = {
        react,
        reactDom: load("react-dom"),
        reactDomClient: load("react-dom/client"),
        sonner: load("sonner"),
        jsxRuntime: load("react/jsx-runtime"),
        zod,
        clsx: { clsx: joinClasses, default: joinClasses },
        tailwindMerge: {
          extendTailwindMerge:
            () =>
            (...inputs) =>
              joinClasses(inputs),
        },
        classVarianceAuthority: {
          cva:
            (base = "") =>
            (options) =>
              joinClasses(base, options?.className, options?.class),
          cx: joinClasses,
        },
        sharedUiIcon: { Icon: IconStub },
        nativePresentation: {
          NativePresentationProvider: noopComponent,
          useNativePresentation: () => ({ haptic: () => {} }),
          useNativePresentationRequest: () => ({ error: null, retry: () => {} }),
        },
        nativeContextMenu: {
          ContextMenuShortcut: ({ children }) => react.createElement("span", null, children),
          NativeContextMenuContent: () => null,
          NativeContextMenuItem: () => null,
          NativeContextMenuLabel: () => null,
          NativeContextMenuRadioGroup: () => null,
          NativeContextMenuRoot: ({ children }) => children,
          NativeContextMenuSeparator: () => null,
          NativeContextMenuSub: ({ children }) => children,
          NativeContextMenuTrigger: ({ children }) => children,
          NativeMenuBridgeContext: react.createContext(null),
          NativeMenuRootContext: react.createContext(null),
        },
        pluginSdkApp: {
          experimental_Icon: IconStub,
          experimental_ProviderIcon: ({ providerKind, provider, className }) =>
            react.createElement("span", {
              className,
              "data-provider": providerKind + "/" + provider.id,
              "data-logo": provider.logoUrl,
            }),
          experimental_ResponsiveDrawerShell: ({ open, srLabel, children }) =>
            open
              ? react.createElement("div", { role: "dialog", "aria-label": srLabel }, children)
              : null,
          experimental_ProjectIcon: ({ className }) => react.createElement("span", { className }),
          experimental_ThreadAttention: () => null,
          experimental_ThreadStatusGlyph: IconStub,
          experimental_useWindowOpenItems: () => ({
            focusedThreadId: null,
            openThreadIds: new Set(),
          }),
          experimental_THREAD_ACTION_GROUPS: { organize: "organize" },
        },
        radixContextMenu: sources.overlays ? load("overlays").contextMenu : contextMenu,
        radixPopover: sources.overlays
          ? load("overlays").popover
          : {
              Root: ({ open, children }) =>
                react.createElement(PopoverState.Provider, { value: Boolean(open) }, children),
              Popover: ({ open, children }) =>
                react.createElement(PopoverState.Provider, { value: Boolean(open) }, children),
              Trigger: noopComponent,
              PopoverTrigger: noopComponent,
              Anchor: react.forwardRef(({ children }, _ref) => children ?? null),
              PopoverAnchor: react.forwardRef(({ children }, _ref) => children ?? null),
              Portal: ({ children }) => (react.useContext(PopoverState) ? children : null),
              PopoverPortal: ({ children }) => (react.useContext(PopoverState) ? children : null),
              Content: forwardDiv,
              PopoverContent: forwardDiv,
              Arrow: () => null,
              PopoverArrow: () => null,
              Close: () => null,
              PopoverClose: () => null,
              createPopoverScope: () => () => ({}),
            },
        radixDropdownMenu: {
          Root: noopComponent,
          DropdownMenu: noopComponent,
          Trigger: noopComponent,
          DropdownMenuTrigger: noopComponent,
          Portal: () => null,
          DropdownMenuPortal: () => null,
          Content: () => null,
          DropdownMenuContent: () => null,
          Group: noopComponent,
          DropdownMenuGroup: noopComponent,
          Item: () => null,
          DropdownMenuItem: () => null,
          CheckboxItem: () => null,
          DropdownMenuCheckboxItem: () => null,
          ItemIndicator: () => null,
          DropdownMenuItemIndicator: () => null,
          Label: () => null,
          DropdownMenuLabel: () => null,
          RadioGroup: noopComponent,
          DropdownMenuRadioGroup: noopComponent,
          RadioItem: () => null,
          DropdownMenuRadioItem: () => null,
          Separator: () => null,
          DropdownMenuSeparator: () => null,
          Sub: noopComponent,
          DropdownMenuSub: noopComponent,
          SubTrigger: () => null,
          DropdownMenuSubTrigger: () => null,
          SubContent: () => null,
          DropdownMenuSubContent: () => null,
          Arrow: () => null,
          DropdownMenuArrow: () => null,
          createDropdownMenuScope: () => () => ({}),
        },
        radixTooltip: {
          Provider: noopComponent,
          TooltipProvider: noopComponent,
          Root: noopComponent,
          Tooltip: noopComponent,
          Trigger: noopComponent,
          TooltipTrigger: noopComponent,
          Portal: () => null,
          TooltipPortal: () => null,
          Content: () => null,
          TooltipContent: () => null,
          Arrow: () => null,
          TooltipArrow: () => null,
          createTooltipScope: () => () => ({}),
        },
      };
    },
    [moduleSources, groupsOnly],
  ];

  const fixtureStyles = `
    *, ::before, ::after { box-sizing: border-box; }
    button, input { font: inherit; color: inherit; }
    button { border: 0; padding: 0; background: none; }
    a { color: inherit; text-decoration: none; }
    h3, p { margin: 0; }
    ${css}
  `;

  const mountFixture = async ({ sectionDragOnly, conversationsOnly }) => {
    const runtime = globalThis.__omnyoPluginRuntime;
    const react = runtime.react;

    const base = {
      projectId: "row-fixture-project",
      parentThreadId: null,
      lifecycleOwnerThreadId: null,
      sourceThreadId: null,
      sectionId: null,
      originKind: null,
      originPluginId: null,
      providerId: "row-fixture-provider",
      titleFallback: "Fixture chat",
      experimental_subtitle: "Existing draft subtitle",
      status: "active",
      runtimeStatus: "idle",
      queuedWork: "none",
      hasPendingInteraction: false,
      indicator: null,
      indicatorLabel: null,
      isUnread: false,
      isPinned: false,
      isArchived: false,
      archivedAt: null,
      pinnedAt: null,
      href: "#row-fixture",
      isHidden: false,
      environment: null,
      host: null,
      createdAt: 4,
      latestAttentionAt: 0,
      activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    };

    let state = {
      status: "ready",
      projects: [{ id: base.projectId, name: "Fixture project", isPersonal: false }],
      sections: [],
      experimental_groups: [],
      threads: [
        { ...base, id: "active", title: "Active chat", displayTitle: "Active chat" },
        {
          ...base,
          id: "callback",
          title: "Callback chat",
          displayTitle: "Callback chat",
          createdAt: 3,
          indicator: "callback-waiting",
        },
        {
          ...base,
          id: "human",
          title: "Needs input",
          displayTitle: "Needs input",
          createdAt: 2,
          hasPendingInteraction: true,
          indicator: "waiting-for-input",
          indicatorLabel: "Thread needs user input",
        },
        {
          ...base,
          id: "error",
          title: "Failed chat",
          displayTitle: "Failed chat",
          createdAt: 1,
          status: "error",
          indicator: "unread-error",
          indicatorLabel: "Unread thread failed",
        },
        {
          ...base,
          id: "pinned",
          title: "Pinned chat",
          displayTitle: "Pinned chat",
          createdAt: 5,
          status: "idle",
          isPinned: true,
          pinnedAt: 5,
        },
      ],
    };

    const working = ["active", "starting"];
    let readyIds = new Set();

    const workOf = (thread) => {
      const label =
        thread.hasPendingInteraction || thread.indicator === "waiting-for-input"
          ? "needs-you"
          : thread.status === "error" ||
              thread.indicator === "unread-error" ||
              thread.queuedWork === "failed"
            ? "blocked"
            : working.includes(thread.status) || working.includes(thread.runtimeStatus)
              ? "working"
              : thread.indicator === "callback-waiting" || thread.queuedWork === "waiting"
                ? "waiting"
                : readyIds.has(thread.id)
                  ? "ready-to-archive"
                  : "open";

      return {
        ...thread,
        experimental_work: {
          primary: {
            label,
            reason: {
              code: "fixture",
              text:
                thread.indicatorLabel ?? (label === "working" ? "Thread working" : "Recorded work"),
            },
          },
          activity: [],
          requiredInput: [],
          optionalInput: [],
          failures: [],
          waits: [],
          nextActors: [],
          archive: { eligible: false, recommended: false, reason: "Recorded work" },
          assessment: {
            availability: "available",
            reason: "Recorded assessment",
            sourceSeq: null,
            suggestion: "omitted",
            noSuggestionReason: null,
            waitingOn: null,
          },
        },
      };
    };

    state = { ...state, threads: state.threads.map(workOf) };

    const listeners = new Set();
    const selectionListeners = new Set();

    function emitThreads() {
      for (const listener of listeners) listener();
      markInboxDirty();
    }

    const fixture = {
      usageCalls: 0,
      usageFailed: false,
      usage: {
        hosts: [
          {
            hostId: "host",
            hostName: "Build Mac",
            system: {
              cpuPercent: 26,
              gpuPercent: 18,
              memoryUsedBytes: 8589934592,
              memoryTotalBytes: 17179869184,
            },
            coverage: "partial",
            threads: [
              {
                threadId: "active",
                cpuPercent: 12.5,
                memoryBytes: 33554432,
                tasks: [
                  { pid: 104, name: "compile-fixture", cpuPercent: 12.5, memoryBytes: 33554432 },
                ],
              },
              {
                threadId: "callback",
                cpuPercent: null,
                memoryBytes: 1048576,
                tasks: [
                  { pid: 238, name: "watch-fixture", cpuPercent: null, memoryBytes: 1048576 },
                ],
              },
            ],
          },
          {
            hostId: "second-machine",
            hostName: "Build PC",
            coverage: "unsupported",
            system: {
              cpuPercent: 7,
              gpuPercent: null,
              memoryUsedBytes: 1073741824,
              memoryTotalBytes: 8589934592,
            },
            threads: [],
          },
        ],
      },
      requests: [],
      shelfMoves: [],
      shelfRequests: 0,
      setShelfPages(pages) {
        state = { ...state, experimental_shelved: pages };
        emitThreads();
      },
      splitPointerDowns: [],
      shortcuts: {},
      diagnostics: [],
      mode: "success",
      release: null,
      active: "active",
      compact: false,
      tags: [],
      tagged: [],
      inboxRequests: [],
      inboxActions: [],
      readCalls: [],
      retries: [],
      glanceCards: [],
      questions: [],
      answers: [],
      nextInbox: null,
      deliverInbox(snapshot) {
        const pending = fixture.inboxRequests.filter((request) => !request.settled);

        if (pending.length === 0) fixture.nextInbox = snapshot;

        for (const request of pending) request.resolve(snapshot);
      },
      space: conversationsOnly ? "inbox" : undefined,
      scope: { kind: "project", projectId: base.projectId },
      hostSelection: [],
      selectionWrites: [],
      groupCalls: [],
      setHostSelection(ids) {
        fixture.hostSelection = ids;

        for (const listener of selectionListeners) listener();
      },
      setGroups(groups) {
        state = { ...state, experimental_groups: groups };
        emitThreads();
      },
      patch(id, patch) {
        state = {
          ...state,
          threads: state.threads.map((thread) =>
            thread.id !== id
              ? thread
              : "experimental_work" in patch
                ? { ...thread, ...patch }
                : workOf({ ...thread, ...patch }),
          ),
        };

        emitThreads();
      },
      append(count) {
        state = {
          ...state,
          threads: [
            ...state.threads,
            ...Array.from({ length: count }, (_, index) =>
              workOf({
                ...base,
                id: `extra-${index}`,
                title: `Extra chat ${index}`,
                displayTitle: `Extra chat ${index}`,
                status: "idle",
                createdAt: -index,
              }),
            ),
          ],
        };

        emitThreads();
      },
      ready(ids) {
        readyIds = new Set(ids);
        state = { ...state, threads: state.threads.map(workOf) };

        emitThreads();
        window.dispatchEvent(
          new CustomEvent("omnyo-tidy:readiness", {
            detail: { threadIds: ids, revision: Date.now() },
          }),
        );
      },
    };

    const update = (input) => {
      fixture.requests.push(input);

      const finish = () => {
        state = {
          ...state,
          threads: state.threads.map((thread) =>
            thread.id === input.threadId
              ? { ...thread, title: input.title, displayTitle: input.title }
              : thread,
          ),
        };

        emitThreads();
      };

      if (fixture.mode === "failure") return Promise.reject(new Error("Fixture save refusal"));

      if (fixture.mode === "hold")
        return new Promise((done) => {
          fixture.release = () => {
            finish();
            done();
          };
        });
      finish();

      return Promise.resolve();
    };

    const sdk = {
      experimental_attention: {
        snapshot: async () => ({ questions: fixture.questions }),
        command: async (input) => {
          fixture.answers.push(input);

          if (fixture.loseConfirmation) throw new Error("Unconfirmed");
        },
      },
      experimental_inbox: {
        act: async ({ request }) => {
          fixture.inboxActions.push(request);

          return { moveId: "fixture-move", entry: null };
        },
        undo: async ({ moveId }) => {
          fixture.inboxActions.push({ action: "undo", moveId });

          return { moveId: null, entry: null };
        },
        snapshot: ({ signal } = {}) =>
          new Promise((resolve, reject) => {
            const request = {
              signal,
              settled: false,
              resolve: (value) => {
                request.settled = true;
                resolve(value);
              },
              reject: (reason) => {
                request.settled = true;
                reject(reason);
              },
            };

            fixture.inboxRequests.push(request);

            if (fixture.nextInbox !== null) {
              const next = fixture.nextInbox;
              fixture.nextInbox = null;
              request.resolve(next);
            }

            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      },
      threads: {
        update,
        markRead: async ({ threadId }) => {
          fixture.readCalls.push({ action: "read", threadId });
          fixture.patch(threadId, { isUnread: false });
        },
        markUnread: async ({ threadId }) => {
          fixture.readCalls.push({ action: "unread", threadId });
          fixture.patch(threadId, { isUnread: true });
        },
        experimental_continue: async (input) => {
          fixture.retries.push(input);

          return fixture.blockRetry === input.threadId
            ? { outcome: "blocked", message: "Retry blocked" }
            : { outcome: "sent" };
        },
        experimental_reorderShelved: async (input) => {
          fixture.shelfMoves.push(input);
          fixture.patch(input.threadId, { experimental_shelfSortKey: "a0" });
        },
        experimental_listPluginMetadata: async ({ threadIds }) => ({
          threads: threadIds
            .filter((threadId) => fixture.tagged.includes(threadId))
            .map((threadId) => ({
              threadId,
              metadata: {
                tag: { v: 1, tagId: fixture.tags[0].id, source: "user", updatedAt: 1 },
              },
            })),
        }),
      },
      plugins: {
        callRpc: async ({ pluginId, method }) => {
          if (pluginId === "leftover-processes" && method === "usage") {
            fixture.usageCalls += 1;

            if (fixture.usageFailed) throw new Error("Usage unavailable");

            return fixture.usage;
          }

          return pluginId === "glance"
            ? { cards: fixture.glanceCards }
            : { threadIds: [], revision: 1 };
        },
      },
      subscribe: () => () => {},
    };

    const marks = new Map();

    const groupActions = {
      group: async (threadIds) => {
        fixture.groupCalls.push(["group", [...threadIds]]);
        fixture.setHostSelection([]);

        return null;
      },
      rename: async (groupId, name) => {
        fixture.groupCalls.push(["rename", groupId, name]);
        fixture.setGroups(
          state.experimental_groups.map((group) =>
            group.id === groupId ? { ...group, name } : group,
          ),
        );
      },
      ungroup: async (groupId) => {
        fixture.groupCalls.push(["ungroup", groupId]);
        state = {
          ...state,
          experimental_groups: state.experimental_groups.filter((group) => group.id !== groupId),
          threads: state.threads.map((thread) =>
            thread.experimental_groupId === groupId
              ? { ...thread, experimental_groupId: null }
              : thread,
          ),
        };
        emitThreads();
      },
      move: async (threadId, groupId) => {
        fixture.groupCalls.push(["move", threadId, groupId]);
      },
    };

    const rpc = {
      call: async (method, input) => {
        if (method === "tags.list") return { tags: fixture.tags };

        if (method === "inbox.preferences.get" && sectionDragOnly) {
          return new Promise((resolve) => {
            fixture.releasePreferences = resolve;
          });
        }

        if (method === "inbox.sections.set") {
          fixture.savedSections = input;

          return { sections: input };
        }

        if (method === "diagnostics.record") {
          fixture.diagnostics.push(structuredClone(input.trace));

          return { stored: true };
        }

        return null;
      },
    };

    const inboxListeners = new Set();
    let inboxStarted = false;
    let inboxFetching = false;
    let inboxDirtyTimer = null;
    let inboxRefetchAfterFetch = false;

    const publishInbox = (patch) => {
      inboxView = { ...inboxView, ...patch };

      for (const listener of inboxListeners) listener();
    };

    const fetchInbox = () => {
      inboxFetching = true;
      sdk.experimental_inbox.snapshot({ signal: new AbortController().signal }).then(
        (snapshot) => {
          inboxFetching = false;
          publishInbox({ snapshot, status: "ready", stale: false });
          finishInboxFetch();
        },
        () => {
          inboxFetching = false;
          publishInbox({ status: "error", stale: inboxView.snapshot !== null });
          finishInboxFetch();
        },
      );
    };

    const markInboxDirty = () => {
      if (inboxDirtyTimer !== null || inboxRefetchAfterFetch) return;
      inboxDirtyTimer = setTimeout(() => {
        inboxDirtyTimer = null;

        if (inboxFetching) {
          inboxRefetchAfterFetch = true;

          return;
        }

        fetchInbox();
      }, 250);
    };

    const finishInboxFetch = () => {
      if (!inboxRefetchAfterFetch) return;
      inboxRefetchAfterFetch = false;
      markInboxDirty();
    };

    let inboxView = {
      snapshot: null,
      status: "loading",
      stale: false,
      refresh: markInboxDirty,
    };

    const fakeSdk = {
      ...runtime.pluginSdkApp,
      ThreadChat: ({ threadId, variant }) =>
        react.createElement("section", null, threadId + " " + variant),
      Markdown: ({ content }) => react.createElement("div", null, content),
      experimental_useInboxSnapshot: () => {
        const view = react.useSyncExternalStore(
          (listener) => {
            inboxListeners.add(listener);

            return () => inboxListeners.delete(listener);
          },
          () => inboxView,
        );

        react.useEffect(() => {
          if (inboxStarted) return;
          inboxStarted = true;
          fetchInbox();
        }, []);

        return view;
      },
      experimental_useQuestionFormHost: () => ({
        shortcuts: new Map(),
        registerChoiceHandler: () => () => {},
      }),
      experimental_useProjectSidebarItems: () => [],
      experimental_useProviders: () => ({
        status: "ready",
        providers: [{ id: "codex", displayName: "Codex", logoUrl: "/codex.svg" }],
      }),
      definePluginApp: (setup) => setup,
      experimental_threadIndicators: {
        strongest: (values) => values.find((value) => value !== null) ?? null,
      },
      useSdk: () => sdk,
      useComposer: () => ({
        scope: { kind: "thread", threadId: fixture.active },
        focus: () => {
          fixture.focusedComposer = fixture.active;
        },
      }),
      experimental_useScope: () => ({
        projectId: fixture.scope.kind === "project" ? fixture.scope.projectId : null,
      }),
      experimental_useAppNavigate: () => ({
        toThread: (id) => {
          fixture.active = id;
          fixture.render();
        },
        toProject: () => {},
      }),
      useRpc: () => rpc,
      useRealtime: () => {},
      experimental_useSidebarThreads: () =>
        react.useSyncExternalStore(
          (listener) => {
            listeners.add(listener);

            return () => listeners.delete(listener);
          },
          () => state,
        ),
      experimental_useChatSelection: () =>
        react.useSyncExternalStore(
          (listener) => {
            selectionListeners.add(listener);

            return () => selectionListeners.delete(listener);
          },
          () => fixture.hostSelection,
        ),
      experimental_setChatSelection: (threadIds) => {
        fixture.selectionWrites.push([...threadIds]);
        fixture.setHostSelection([...threadIds]);
      },
      experimental_useThreadGroupActions: () => groupActions,
      useSidebarThreadRowStatus: () => null,
      useSidebarThreadRowStatuses: () => marks,
      useSidebarThreadDraft: (threadId) => ({ hasUnsubmittedDraft: threadId === "pinned" }),
      useSidebarThreadShortcut: (threadId) => fixture.shortcuts[threadId] ?? null,
      experimental_useSidebarThreadSplit: (threadId) => ({
        splitProps: {
          onPointerDown: (event) => {
            fixture.splitPointerDowns.push({
              threadId,
              tag: event.target instanceof Element ? event.target.tagName : null,
            });
          },
        },
      }),
      experimental_useWindowOpenItems: () => ({ focusedThreadId: null, openThreadIds: new Set() }),
      experimental_useThreadActions: () => [],
      experimental_ThreadActionsContextMenu: ({ children }) => children,
      experimental_ThreadActionsMenu: ({ trigger }) => {
        const [open, setOpen] = react.useState(false);

        return trigger({
          "aria-haspopup": "menu",
          "aria-expanded": open,
          "data-state": open ? "open" : "closed",
          onClick: () => setOpen((value) => !value),
        });
      },
    };

    globalThis.__omnyoPluginRuntime = { ...runtime, pluginSdkApp: fakeSdk };
    let plugin;

    try {
      plugin = await import("/__chat-topics-row-fixture.js");
    } finally {
      globalThis.__omnyoPluginRuntime = runtime;
    }

    let List;
    let TaskFooter;
    let Deck;
    let InboxNavSidebar;
    let InboxSettings;
    plugin.default({
      composer: { customize: () => {} },
      slots: {
        navPanel: ({ id, component, experimental_sidebar }) => {
          if (id === "inbox") {
            Deck = component;
            InboxNavSidebar = experimental_sidebar;
          }
        },
        settingsSection: ({ id, component }) => {
          if (id === "inbox-sections") InboxSettings = component;
        },
        experimental_threadList: ({ component }) => {
          List = component;
        },
        experimental_sidebarFooterCard: ({ id, component }) => {
          if (id === "tag-filter") TaskFooter = component;
        },
      },
    });
    const host = document.createElement("main");
    host.dataset.omnyoPlugin = "chat-topics";
    host.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;background:#17191e;color:#f2f2f7;display:flex;width:420px;height:740px;font:14px -apple-system,BlinkMacSystemFont,system-ui,sans-serif;--background:#17191e;--sidebar:#17191e;--foreground:#f2f2f7;--muted-foreground:#8e8e93;--success:#34c759;--attention:#ff9f0a;--destructive:#ff453a;--accent:#2c2c2e;--accent-foreground:#f2f2f7;--muted:#25262b;--border:#34353c;--ring:#0a84ff;--popover:#26272c;";

    const mount = document.createElement("div");
    mount.style.cssText = "width:360px;height:700px;display:block;";
    const outside = document.createElement("button");
    outside.id = "row-fixture-outside";
    outside.textContent = "Outside";
    host.append(mount, outside);
    document.body.append(host);
    const root = runtime.reactDomClient.createRoot(mount);
    let taskFooterTarget = null;
    fixture.showList = true;
    fixture.mountTaskFooter = () => {
      taskFooterTarget = document.createElement("footer");
      taskFooterTarget.dataset.footerRegion = "sidebar";
      document.body.append(taskFooterTarget);
      fixture.render();
    };

    fixture.publish = publishInbox;
    fixture.openDeck = () => {
      fixture.showList = false;
      fixture.showDeck = true;
      fixture.scope = { kind: "inbox" };
      host.style.width = "880px";
      mount.style.width = "860px";
      fixture.render();
    };

    fixture.openSettings = () => root.render(react.createElement(InboxSettings));
    fixture.unmount = () => root.render(null);
    fixture.render = () =>
      root.render(
        react.createElement(
          react.Profiler,
          { id: "sidebar", onRender: () => fixture.observeJob?.("commit") },
          taskFooterTarget === null
            ? null
            : runtime.reactDom.createPortal(
                react.createElement(TaskFooter, { experimental_placement: "footer" }),
                taskFooterTarget,
              ),
          fixture.showDeck
            ? react.createElement(
                "div",
                { style: { display: "flex", height: "100%", width: "100%" } },
                react.createElement(
                  "aside",
                  { style: { width: "260px", flexShrink: 0, overflow: "auto" } },
                  InboxNavSidebar
                    ? react.createElement(InboxNavSidebar, { subPath: "", onNavigate: () => {} })
                    : null,
                ),
                react.createElement(
                  "div",
                  { style: { flex: 1, minWidth: 0, height: "100%" } },
                  react.createElement(Deck),
                ),
              )
            : fixture.showList
              ? react.createElement(List, {
                  activeThreadId: fixture.active,
                  activeProjectId: base.projectId,
                  experimental_scope: fixture.scope,
                  experimental_conversationSpace: fixture.space,
                  experimental_localHostId: fixture.localHostId,
                  isCompactViewport: fixture.compact,
                  searchQuery: "",
                  onNavigate: () => {},
                })
              : null,
        ),
      );
    fixture.close = () => {
      root.unmount();
      host.remove();
      taskFooterTarget?.remove();
    };

    fixture.render();
    globalThis.__rowInteractions = fixture;
  };

  const setupPage = async () => {
    await page.evaluate(...runtimeSetup);
    await page.addStyleTag({ content: fixtureStyles });
    await page.evaluate(mountFixture, {
      sectionDragOnly: process.argv.includes("--section-drag-only"),
      conversationsOnly,
    });
  };

  await page.goto(origin);
  await setupPage();

  if (conversationsOnly) {
    const theme = await readFile(
      new URL("../../../apps/app/src/components/ui/theme.css", import.meta.url),
      "utf8",
    );

    await page.addStyleTag({ content: theme.replace(/^@import .*$/gm, "") });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.querySelector("main > div").style.width = "256px";
    });

    const data = (done) =>
      fixtureInbox({
        running: [
          inboxEntry("active", {
            view: "running",
            card: null,
            recap: "Checking the latest changes",
            running: { label: "Checking", progress: { done, total: 5 } },
          }),
        ],
        inbox: [inboxEntry("pinned", { recap: "Updated the sidebar" }), inboxEntry("error")],
      });

    await patchThread("pinned", { isUnread: true });
    await patchThread("callback", { status: "idle" });
    await resolveLastInbox(data(1));
    const results = page.locator(".op-feed-heading").filter({ hasText: "Results" });
    const working = page.locator(".op-feed-heading").filter({ hasText: "Working" });
    const active = page.locator('[data-sidebar-thread-id="active"]');
    const pinned = page.locator('[data-sidebar-thread-id="pinned"]');
    await pinned.locator(".ct-conversation-summary").waitFor();
    assert.equal(await results.locator(".op-group-count").count(), 0);
    await setActive("pinned");
    await pinned.hover();
    assert.match(await pinned.getAttribute("aria-label"), /Unread/);
    assert.match(
      await pinned.evaluate((el) => getComputedStyle(el).backgroundImage),
      /radial-gradient/,
    );
    assert.equal(await pinned.locator(".ct-conversation-unread").count(), 0);
    await results.click();
    assert.match(await results.innerText(), /1 unread\s*2/);
    await results.click();
    await working.click();
    assert.equal(await working.locator(".op-group-count").count(), 0);

    const rowOpacity = (link) =>
      link.evaluate((el) => getComputedStyle(el.closest(".op-thread")).opacity);

    assert.equal(await working.evaluate((el) => getComputedStyle(el).opacity), "1");
    assert.equal(await rowOpacity(pinned), "1");
    assert.equal(await rowOpacity(active), "0.5");
    await active.hover();
    assert.equal(await rowOpacity(active), "0.5");
    assert.equal(await active.locator(".ct-conversation-summary, [data-tone=active]").count(), 0);
    await active.locator(".ct-project-mark > .ctf-orbit").waitFor();
    assert.equal(
      await active.locator(".ct-project-icon").evaluate((el) => getComputedStyle(el).borderRadius),
      "50%",
    );
    assert.equal(
      await active.locator("time").evaluate((el) => getComputedStyle(el).fontSize),
      "11.4px",
    );
    const bar = active.getByRole("progressbar");
    assert.equal(await bar.getAttribute("aria-valuenow"), "1");
    assert.equal(await bar.getAttribute("aria-valuemax"), "5");

    const bounds = await active.evaluate((el) => {
      const box = (selector) => el.querySelector(selector).getBoundingClientRect().toJSON();

      return {
        title: box("[data-thread-title]"),
        time: box("time"),
        track: box('[role="progressbar"]'),
        bottom: el.getBoundingClientRect().bottom,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });

    const { title, time, track } = bounds;
    assert.equal(bounds.overflow, 0);
    assert.equal(track.left, title.left);
    assert.ok(track.top >= title.bottom && track.bottom <= bounds.bottom, JSON.stringify(bounds));
    assert.equal(track.right, title.right);
    assert.ok(track.right < time.left, JSON.stringify(bounds));
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      const row = document.querySelector('[data-sidebar-thread-id="active"]');
      const bar = row.querySelector('[role="progressbar"]');
      fixture.samples = [];
      fixture.observeJob = (source) => {
        fixture.samples.push({
          source,
          stable:
            row.isConnected && bar.isConnected && !row.querySelector(".ct-conversation-summary"),
          top: row.getBoundingClientRect().top,
          done: bar.getAttribute("aria-valuenow"),
        });
      };

      const frame = () => {
        if (!fixture.observeJob) return;
        fixture.observeJob("frame");
        requestAnimationFrame(frame);
      };

      frame();
      fixture.render();
    });
    await page.waitForFunction(() => {
      const fixture = globalThis.__rowInteractions;

      return (
        fixture.inboxRequests.some((r) => !r.settled) &&
        fixture.samples.some((s) => s.source === "commit")
      );
    });
    await resolveLastInbox(data(4));
    await active.locator('[aria-valuenow="4"]').waitFor();

    const samples = await page.evaluate(async () => {
      const fixture = globalThis.__rowInteractions;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      delete fixture.observeJob;

      return fixture.samples;
    });

    for (const source of ["commit", "frame"]) {
      const values = samples.filter((s) => s.source === source).map((s) => s.done);
      assert.deepEqual([...new Set(values)], ["1", "4"]);
    }

    assert.ok(samples.every((s) => s.stable && s.top === samples[0].top));

    if (process.env.OMNYO_TEST_SCREENSHOT) {
      await page.addStyleTag({ content: ".ct-project-icon { background: #45547b; }" });
      await patchThread("active", { isUnread: true });
      await results.click();
      await page.mouse.move(400, 400);
      await page
        .locator(".ct-conversations")
        .screenshot({ path: process.env.OMNYO_TEST_SCREENSHOT });
      await results.click();
    }

    await page.evaluate(
      (snapshot) => globalThis.__rowInteractions.publish({ snapshot }),
      fixtureInbox(),
    );
    const sweep = active.locator(".animate-indeterminate-progress");
    await sweep.waitFor();
    assert.equal(await bar.getAttribute("aria-valuenow"), null);
    const animation = (el) => getComputedStyle(el).animationName;
    assert.equal(await sweep.evaluate(animation), "indeterminate-progress");
    assert.equal(await active.locator(".ctf-orbit").evaluate(animation), "ct-status-spin");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await sweep.evaluate(animation), "none");
    assert.equal(await active.locator(".ctf-orbit").evaluate(animation), "none");
    await patchThread("pinned", { isUnread: false });
    await pinned.and(page.locator('[data-unread="false"]')).waitFor();
    assert.equal(await pinned.evaluate((el) => getComputedStyle(el).backgroundImage), "none");
    await page.evaluate(
      (snapshot) => globalThis.__rowInteractions.publish({ snapshot }),
      inboxSnapshot({
        running: [
          inboxEntry("pinned", { view: "running", card: null, recap: "Checking the update" }),
        ],
      }),
    );
    await pinned.getByRole("progressbar").waitFor();
    assert.equal(await rowOpacity(pinned), "0.5");
    await page.evaluate(
      (snapshot) => globalThis.__rowInteractions.publish({ snapshot }),
      inboxSnapshot({ inbox: [inboxEntry("pinned", { recap: "Update checked" })] }),
    );
    await pinned.getByText("Update checked").waitFor();
    assert.equal(await rowOpacity(pinned), "1");
    checks.push("Inbox fold counts, unread edge, project ring and stable agent progress");
    await finishRun({ closeServer: true });
  }

  if (process.argv.includes("--section-drag-only")) {
    await setScope({ kind: "inbox" }, "active");
    await supplyInbox(fixtureInbox());
    const groups = page.locator("[data-feed-group]");
    const order = () => groups.evaluateAll((items) => items.map((item) => item.dataset.feedGroup));
    const working = page.locator('[data-group-heading="run"]');

    await working.waitFor();
    assert.deepEqual(await order(), ["need", "run", "open", "waiting"]);

    const dragWorking = async (target, place, outside = false) => {
      const group = page.locator(`[data-feed-group="${target}"]`);
      const from = await working.boundingBox();
      const to = await group.boundingBox();
      assert.ok(from && to);
      const y = to.y + (place === "before" ? 4 : to.height - 4);

      await page.mouse.move(from.x + 20, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + 20, y, { steps: 12 });
      await page.mouse.move(to.x + 21, y);
      await page.locator(`[data-feed-group="${target}"][data-drop="${place}"]`).waitFor();

      if (outside) {
        await page.mouse.move(600, y, { steps: 4 });
        await page.mouse.move(601, y);
        await page.locator("[data-drop]").waitFor({ state: "detached" });
      } else {
        const bar = place === "before" ? to.y : to.y + to.height;
        await page.mouse.move(to.x + 21, bar);
        await page.mouse.move(to.x + 22, bar);
        assert.equal(await group.getAttribute("data-drop"), place);
      }

      await page.mouse.up();
      assert.equal(await page.locator("[data-drop]").count(), 0);
    };

    await dragWorking("open", "after", true);
    assert.deepEqual(await order(), ["need", "run", "open", "waiting"]);
    checks.push("Leaving the Inbox clears the bar and cancels the drop");
    await dragWorking("open", "after");
    assert.deepEqual(await order(), ["need", "open", "run", "waiting"]);

    const loadDefaults = () =>
      page.evaluate(async () => {
        globalThis.__rowInteractions.releasePreferences({
          sections: {
            order: ["need", "failed", "run", "finished", "ready", "waiting", "shelf"],
            hidden: [],
            showEmpty: false,
          },
          statusOrder: null,
        });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });

    await loadDefaults();
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.savedSections.order), [
      "need",
      "failed",
      "finished",
      "ready",
      "run",
      "waiting",
      "shelf",
    ]);
    assert.deepEqual(await order(), ["need", "open", "run", "waiting"]);
    checks.push("A late preference load cannot undo a saved drop");
    await page.reload();
    await setupPage();
    await setScope({ kind: "inbox" }, "active");
    await supplyInbox(fixtureInbox());
    await working.waitFor();
    assert.deepEqual(await order(), ["need", "open", "run", "waiting"]);
    checks.push("Working stays below Results after reloading the Inbox");
    await loadDefaults();
    assert.deepEqual(await order(), ["need", "run", "open", "waiting"]);
    checks.push("A fresh server order still applies when the user has not moved anything");
    await dragWorking("need", "before");
    assert.deepEqual(await order(), ["run", "need", "open", "waiting"]);
    await dragWorking("waiting", "after");
    assert.deepEqual(await order(), ["need", "open", "waiting", "run"]);
    checks.push("Working lands at the indicated position between groups and at either end");

    await page.evaluate(() => globalThis.__rowInteractions.openSettings());
    const button = (name) => page.getByRole("button", { name, exact: true });

    const settingsOrder = () =>
      page
        .locator("[data-inbox-group]")
        .evaluateAll((items) => items.map((item) => item.dataset.inboxGroup));

    const defaults = ["need", "failed", "run", "open", "waiting", "shelf"];
    const moved = ["need", "failed", "open", "run", "waiting", "shelf"];

    await button("Reset to default").click();
    assert.deepEqual(await settingsOrder(), defaults);
    assert.ok(await button("Move Needs you up").isDisabled());
    assert.ok(await button("Move Shelf down").isDisabled());
    await page.locator('[data-inbox-section="waiting"] input').uncheck();
    await page.getByLabel("Show empty groups").check();
    await button("Move Working down").click();
    assert.deepEqual(await settingsOrder(), moved);
    await button("Move Working up").click();
    assert.deepEqual(await settingsOrder(), defaults);
    await button("Move Results up").click();
    assert.deepEqual(await settingsOrder(), moved);
    await button("Move Ready to archive in Results up").click();
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.savedSections.order), [
      "need",
      "failed",
      "ready",
      "finished",
      "run",
      "waiting",
      "shelf",
    ]);
    const saved = await page.evaluate(() => globalThis.__rowInteractions.savedSections);

    assert.deepEqual(saved.hidden, ["waiting"]);
    assert.equal(saved.showEmpty, true);
    await button("Reset to default").click();
    assert.deepEqual(await settingsOrder(), defaults);
    assert.ok(await button("Reset to default").isDisabled());
    checks.push("Settings moves Working, Results and its members, respects boundaries and resets");
    await finishRun({ digest: true });
  }

  if (process.argv.includes("--sidebar-layout-only") && process.argv.includes("--touch")) {
    const link = page.locator('.ct-item[data-kind="chat"] .ct-row-link').first();
    await link.waitFor();
    assert.ok((await link.boundingBox()).height >= 40);
    assert.equal(await link.evaluate((node) => getComputedStyle(node).minHeight), "40px");
    checks.push("Touch chat links retain a 40px target");
    await finishRun();
  }

  if (process.argv.includes("--sidebar-layout-only")) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;

      Object.assign(document.documentElement.dataset, {
        interfaceDetail: "minimalist",
        chatStep: "false",
        chatAge: "true",
      });
      fixture.localHostId = "local";
      fixture.scope = { kind: "inbox" };
      fixture.append(4);
      fixture.patch("active", {
        displayTitle: "Verify sidebar alignment across platforms with a long title",
      });
      fixture.patch("extra-2", { parentThreadId: "active" });
      fixture.patch("extra-3", {
        parentThreadId: "active",
        status: "active",
        host: { id: "worker", name: "Worker", platform: "linux" },
      });
      fixture.patch("pinned", { experimental_shelvedAt: 10 });

      for (const [id, platform] of [
        ["active", "darwin"],
        ["extra-0", "linux"],
        ["extra-1", "win32"],
      ])
        fixture.patch(id, {
          status: "active",
          host: { id: platform, name: platform + " build machine", platform },
        });
      fixture.render();
    });
    await supplyInbox(
      inboxSnapshot({
        running: ["active", "extra-0", "extra-1"].map((id) =>
          inboxEntry(id, {
            title: "Verify sidebar alignment across platforms with a long title",
            view: "running",
            card: null,
          }),
        ),
        inbox: [inboxEntry("human", { title: "Release notes" })],
        waiting: [inboxWaiting("callback", { kind: "check", checkAt: Date.now() + 22 * 60000 })],
        shelf: [
          inboxEntry("pinned", {
            title: "Saved places",
            shelved: true,
            view: "resting",
            card: null,
          }),
        ],
      }),
    );
    const feed = page.locator("[data-feed]");

    const checkCounts = async (headers) => {
      const first = headers.first();
      const counts = headers.locator(".ct-count");
      await page.mouse.move(900, 760);
      assert.ok((await counts.count()) > 1);
      assert.equal(await headers.locator(".ct-count:visible").count(), 0);
      assert.match(await first.getAttribute("aria-label"), /\d+ chats?/);
      const before = await first.locator(".ct-section-name").boundingBox();
      await first.hover();
      assert.equal(await headers.locator(".ct-count:visible").count(), 1);
      assert.equal(await first.locator(".ct-count").isVisible(), true);
      assert.deepEqual(await first.locator(".ct-section-name").boundingBox(), before);
      await page.mouse.move(900, 760);
      assert.equal(await headers.locator(".ct-count:visible").count(), 0);
    };

    const headers = feed.locator(".ct-section");
    await checkCounts(headers);
    const waiting = headers.filter({ hasText: "Waiting" });
    const hint = waiting.locator(".ctf-wait-whisper");

    assert.deepEqual(await headers.locator(".ct-section-name").allTextContents(), [
      "Working",
      "Results",
      "Waiting",
      "Shelf",
    ]);
    assert.equal(await hint.innerText(), "next in 22m");

    for (const toggle of await headers.all())
      if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    assert.equal(await hint.isVisible(), false);
    assert.equal(
      await feed.locator('[data-feed-row="callback"] .ctf-title').innerText(),
      "callback",
    );
    await page.mouse.move(900, 760);
    const active = feed.locator('[data-feed-row="active"] .ctf-row-main').first();
    const machine = active.locator(".ct-remote-machine");
    const menu = active.locator(".cg-row-menu");
    const disclosure = active.locator(".ct-kids");
    assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
    await disclosure.click();
    await feed.locator('[data-sidebar-thread-id="extra-2"]').waitFor();
    await page.mouse.move(900, 760);
    await page.locator("#row-fixture-outside").focus();

    for (const width of [240, 320, 420]) {
      await page
        .locator("main > div")
        .first()
        .evaluate((panel, size) => {
          panel.parentElement.style.width = "520px";
          panel.style.width = size + "px";
        }, width);

      const titleBox = await active.locator(".ctf-title").boundingBox();
      const hostBox = await machine.boundingBox();
      assert.ok(
        titleBox.x + titleBox.width <= hostBox.x,
        JSON.stringify({ width, titleBox, hostBox }),
      );

      assert.ok(hostBox.x - titleBox.x - titleBox.width <= 7, "Title reaches the machine icon");
      const title = active.locator(".ctf-title");
      await active.locator(".ctf-title[data-overflow]").waitFor();
      assert.match(
        await title.evaluate((node) => getComputedStyle(node).maskImage),
        /linear-gradient/,
      );
      assert.equal(
        await feed
          .locator('[data-feed-row="callback"] .ctf-title')
          .evaluate((node) => getComputedStyle(node).maskImage),
        "none",
      );

      const geometry = () =>
        feed.evaluate((list) =>
          Array.from(
            list.querySelectorAll(
              ".ctf-title, .ctf-kid-title, .ct-section, .ct-remote-machine, .ct-kids",
            ),
            (element) => element.getBoundingClientRect().toJSON(),
          ),
        );

      const beforeSelection = await geometry();
      await setActive("extra-0");
      await feed.locator('[data-sidebar-thread-id="extra-0"][aria-current="page"]').waitFor();
      assert.deepEqual(
        await geometry(),
        beforeSelection,
        "Changing chats leaves all rows and controls in place",
      );
      await setActive("active");
      await active.locator('[aria-current="page"]').waitFor();
      assert.deepEqual(await geometry(), beforeSelection);

      const layout = await feed.evaluate((list) => {
        const panel = document.querySelector("main > div").getBoundingClientRect();

        const measure = (selector, property) =>
          Array.from(list.querySelectorAll(selector), (el) => {
            const box = el.getBoundingClientRect();

            if (property === "left") return box.left - panel.left;

            if (property === "right") return panel.right - box.right;

            return box.height;
          });

        return {
          counts: measure(".ct-section .ct-count", "right"),
          machines: measure(".ct-remote-machine", "right"),
          times: measure(".ct-age, .ctf-wait-time", "right"),
          labels: measure(".ct-section-name", "left"),
          titles: measure(".ctf-row-main:not(:has(> .ct-kids)) .ctf-title", "left"),
          parentTitles: measure(".ctf-row-main:has(> .ct-kids) .ctf-title", "left"),
          childTitles: measure(".ctf-kid-title", "left"),
          headings: measure(".ct-section"),
          rows: measure(".ctf-row-surface"),
        };
      });

      assert.deepEqual(
        layout,
        {
          counts: [16, 16, 16, 16],
          machines: [16, 16, 16, 16],
          times: [16, 16, 16, 16],
          labels: [16, 16, 16, 16],
          titles: [43, 43, 43, 43, 43],
          parentTitles: [53],
          childTitles: [79, 79],
          headings: [28, 28, 28, 28],
          rows: [34, 34, 34, 34, 34, 34],
        },
        JSON.stringify({ width, layout }),
      );
    }

    const before = await active.locator(".ctf-title").boundingBox();

    await active.hover();

    const menuInset = () =>
      menu
        .locator("svg")
        .evaluate(
          (el) =>
            el.closest("main > div").getBoundingClientRect().right -
            el.getBoundingClientRect().right,
        );

    assert.equal(await menuInset(), 16);
    assert.equal(await machine.isVisible(), false);
    assert.deepEqual(await active.locator(".ctf-title").boundingBox(), before);
    await menu.click();
    await page.mouse.move(900, 760);
    assert.equal(await menu.getAttribute("data-state"), "open");
    assert.equal(await machine.isVisible(), false);
    assert.equal(await menuInset(), 16);
    await menu.click();
    await page.mouse.move(900, 760);
    await machine.waitFor();
    await page.keyboard.press("Tab");
    await menu.focus();
    assert.equal(await machine.isVisible(), false);
    assert.equal(await menu.evaluate((el) => getComputedStyle(el).opacity), "1");
    assert.deepEqual(await active.locator(".ctf-title").boundingBox(), before);
    await page.locator("#row-fixture-outside").focus();
    await page
      .locator("main > div")
      .first()
      .evaluate((panel) => (panel.style.width = "320px"));

    const help = async (id, waiting) => {
      await patchThread(id, {
        status: waiting ? "idle" : "active",
        runtimeStatus: waiting ? "idle" : "active",
        experimental_work: work(waiting ? "waiting" : "working", {
          waits: waiting
            ? [
                {
                  id: "parent-question:" + id,
                  reason: "Waiting for parent",
                  actor: { kind: "thread", id: "active", label: "Parent chat" },
                },
              ]
            : [],
        }),
      });
    };

    const parent = feed.locator('[data-feed-row="active"] > .ctf-row-surface');
    await help("extra-2", true);
    await help("extra-3", true);
    await parent.getByText("Helping 2 sub-chats", { exact: true }).waitFor();
    assert.equal(await feed.getByText("Waiting for parent", { exact: true }).count(), 2);
    assert.equal(await feed.locator(".ctf-parent-clock").count(), 2);
    await disclosure.click();
    assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
    assert.equal(await feed.locator(".ctf-parent-clock").count(), 0);
    const statusBox = await parent.boundingBox();
    await setActive("extra-0");
    await feed.locator('[data-sidebar-thread-id="extra-0"][aria-current="page"]').waitFor();
    assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
    assert.deepEqual(await parent.boundingBox(), statusBox);
    await help("extra-2", false);
    await parent.getByText("Helping 1 sub-chat", { exact: true }).waitFor();
    assert.equal(await parent.locator(".ctf-orbit").count(), 1);
    await patchThread("active", {
      status: "idle",
      runtimeStatus: "idle",
      experimental_work: work("working"),
    });
    await help("extra-3", false);
    await parent.getByText("Waiting on 2 sub-chats", { exact: true }).waitFor();
    assert.equal(await parent.locator(".ctf-orbit").count(), 0);
    assert.deepEqual(await parent.boundingBox(), statusBox);
    assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
    checks.push("Simultaneous questions resolve individually with stable parent geometry");
    const selectedChild = feed.locator('[data-sidebar-thread-id="extra-2"][aria-current="page"]');
    await setActive("extra-2");
    await selectedChild.waitFor();
    await disclosure.click();
    await selectedChild.waitFor({ state: "detached" });
    await setActive("extra-0");
    await feed.locator('[data-sidebar-thread-id="extra-0"][aria-current="page"]').waitFor();
    await setActive("extra-2");
    await selectedChild.waitFor();
    checks.push("Returning to a folded subchat reveals its row");
    await patchThread("active", { status: "active", runtimeStatus: "running" });
    await setScope({ kind: "project", projectId: "row-fixture-project" }, "active");
    const project = page.locator('[data-sidebar-thread-id="active"]');

    await project.locator(".ct-remote-machine").waitFor();
    await checkCounts(page.locator(".ct-section"));

    const titleInset = (id) =>
      page
        .locator(`[data-sidebar-thread-id="${id}"] .ct-row-title`)
        .evaluate(
          (title) =>
            title.getBoundingClientRect().left -
            title.closest(".ct-list").getBoundingClientRect().left,
        );

    assert.equal(await titleInset("extra-0"), 34);
    assert.equal(await titleInset("human"), 16);
    checks.push("Only the hovered category shows a count, and plain chats align with the heading");

    const inset = (item) =>
      item.evaluate(
        (el) =>
          el.closest(".ct-list").getBoundingClientRect().right - el.getBoundingClientRect().right,
      );

    assert.equal(await inset(project.locator(".ct-remote-machine")), 16);

    for (const count of await page.locator(".ct-section .ct-count").all())
      assert.equal(await inset(count), 16);

    checks.push(
      "Across three widths, section counts, platform marks, timers and ages share the same inset and actions leave titles still",
    );
    await finishRun();
  }

  if (process.argv.includes("--decision-inbox-only")) {
    const deck = page.locator(".ct-decisions");
    const sidebar = page.locator(".ct-inbox-sidebar");
    const button = (name) => deck.getByRole("button", { name, exact: true });
    const primary = deck.locator(".ct-decision-primary");

    const topic = (ids) =>
      inboxEntry("human", {
        title: "Invoice export",
        projectId: "row-fixture-project",
        reason: { kind: "question", threadId: "human", text: "Export details" },
        card: question(ids[0], { questionIds: ids }),
      });

    const resume = inboxEntry("error", {
      title: "Failed export",
      state: "failed",
      card: card(
        { kind: "resume", targetThreadId: "child", targetTitle: "Upload" },
        { kind: "problem" },
      ),
    });

    const native = (id, revision = 1) => ({
      id,
      threadId: "human",
      revision,
      state: "open",
      createdAt: 1,
      question: {
        prompt: id === "format" ? "Choose a format" : "Which time zone?",
        context: null,
        options:
          id === "format"
            ? ["CSV", "Excel"].map((value) => ({ value, label: value, preview: value + " sample" }))
            : [],
        multiSelect: false,
        allowFreeText: true,
        additiveNotes: true,
      },
    });

    const update = (entries, questions, stale = false) =>
      page.evaluate(
        ([inbox, items, outdated]) => {
          const fixture = globalThis.__rowInteractions;

          fixture.questions = items;
          fixture.publish({ snapshot: inbox, status: "ready", stale: outdated });
        },
        [inboxSnapshot({ inbox: entries }), questions, stale],
      );

    const sent = () => page.evaluate(() => globalThis.__rowInteractions.answers);

    await page.evaluate(() => globalThis.__rowInteractions.openDeck());
    await deck.waitFor();
    await sidebar.waitFor();
    await update([topic(["format", "zone"]), resume], [native("format"), native("zone")]);
    await deck.getByText("CSV sample").waitFor();
    await button("CSV").click();
    await deck.getByPlaceholder("Your answer").fill("Berlin");
    assert.equal(await primary.count(), 1);
    assert.doesNotMatch(await deck.innerText(), /Demo|Simulate|Replay|More cases/);
    assert.equal(await deck.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    await button("View context for Invoice export").click();
    await page.getByText("human timeline").waitFor();
    await page.getByRole("button", { name: "Back to inbox" }).click();
    assert.equal(await deck.getByPlaceholder("Your answer").inputValue(), "Berlin");
    await sidebar.getByRole("button", { name: /Failed export/ }).click();
    await deck.getByRole("button", { name: "Retry turn", exact: true }).waitFor();
    await button("Previous item").click();
    await deck.getByText("CSV sample").waitFor();
    await update([resume, topic(["zone"])], [native("zone")]);
    await deck.getByText(/Only the remaining questions/).waitFor();
    assert.equal(await deck.getByPlaceholder("Your answer").inputValue(), "Berlin");
    assert.equal(await button("CSV").count(), 0);
    await page.evaluate(
      (q) => {
        globalThis.__rowInteractions.questions = [q];
      },
      native("zone", 2),
    );
    await button("Send answer").click();
    await deck.getByPlaceholder("Your answer").waitFor();
    await page.waitForFunction(
      () => document.querySelector(".ct-decisions textarea")?.value === "",
    );
    assert.deepEqual(await sent(), []);
    checks.push(
      "one-step deck, sidebar sync, draft continuity, partial resolution and revision guard",
    );
    await deck.getByPlaceholder("Your answer").fill("UTC");
    await button("Send answer").evaluate((el) => {
      el.click();
      el.click();
    });
    await deck.getByText("Answer sent.").waitFor();
    const commands = await sent();

    assert.equal(commands.length, 1);
    assert.equal(commands[0].threadId, "human");
    assert.deepEqual(commands[0].command.answers, [
      { id: "zone", revision: 2, answer: { selected: [], freeText: "UTC" } },
    ]);
    await update([resume], []);
    await button("Retry turn").click();
    await deck.getByText("Retry requested.").waitFor();
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.inboxActions), [
      {
        action: "resume",
        threadId: "error",
        targetThreadId: "child",
        latch: resume.latch,
        displayedReceiptIds: ["r1"],
      },
    ]);
    checks.push("one-step answer for new revision and latched recovery for failed child");

    const unreadDone = inboxEntry("callback", {
      title: "Knock Twice pilot",
      state: "finished",
      archiveReady: false,
      recap: "Mapped reusable tools.",
      card: card(
        { kind: "reply", waiterTitles: [] },
        {
          causes: [
            {
              receiptId: "r-turn",
              cause: "result",
              threadId: "callback",
              fromTitle: null,
              summary: "Turn finished",
              at: 1,
            },
          ],
        },
      ),
    });

    const readDone = inboxEntry("pinned", {
      title: "Already read chat",
      state: "finished",
      archiveReady: false,
      recap: "Old finished chat.",
      card: card({ kind: "ok", thenWaits: null }),
    });

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.patch("callback", { isUnread: true });
      fixture.patch("pinned", { isUnread: false });

      const cardData = {
        threadId: "callback",
        status: "done",
        phase: "done",
        headline: "Reuse plan ready for continuity testing.",
        sidebarSummary: "Reuse plan ready",
        blocker: null,
        next: null,
        facts: [{ label: "Production", value: "Paused", tone: "neutral" }],
        stale: false,
        unseen: false,
        updatedAt: 10,
      };

      fixture.glanceCards = [cardData];
      window.dispatchEvent(
        new CustomEvent("omnyo-glance:changed", {
          detail: { threadId: "callback", entry: cardData },
        }),
      );
    });
    await update([unreadDone, readDone], []);
    await deck.getByText("Reuse plan ready for continuity testing.").waitFor();
    assert.doesNotMatch(await deck.innerText(), /Turn finished/);
    assert.doesNotMatch(await sidebar.innerText(), /Already read chat/);
    await button("Mark read").click();
    await deck.getByText("Marked read.").waitFor();
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.readCalls), [
      { action: "read", threadId: "callback" },
    ]);
    await button("Undo").click();
    await page.waitForFunction(() => globalThis.__rowInteractions.readCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.readCalls[1]), {
      action: "unread",
      threadId: "callback",
    });
    await button("Snooze").click();
    await button("Tomorrow 09:00").click();
    await deck.getByText("Snoozed.").waitFor();
    checks.push(
      "strict read exclusion, Glance summary without Turn finished, mark read undo and inline snooze",
    );

    await update([topic(["zone"])], [native("zone", 3)]);
    const field = deck.getByPlaceholder("Your answer");
    await field.fill("Berlin");
    await update([], []);
    await deck.locator("h2", { hasText: "All caught up" }).waitFor();
    assert.equal(await button("Send answer").count(), 0);
    await update([topic(["zone"])], [native("zone", 4)]);
    await field.waitFor();
    await deck.getByText("This chat is back in your Inbox.").waitFor();
    assert.equal(await field.inputValue(), "");
    await field.fill("Zurich");
    await page.evaluate(() => {
      globalThis.__rowInteractions.loseConfirmation = true;
    });
    await button("Send answer").click();
    await button("Check chat").waitFor();
    await update([topic(["zone"])], [native("zone", 4)], true);
    await button("Refresh").waitFor();
    assert.equal(await button("Send answer").count(), 0);
    await update([topic(["zone"])], [native("zone", 4)]);
    await button("Check chat").click();
    assert.equal(await activeId(), "human");
    assert.equal((await sent()).length, 2);
    checks.push("withdrawn, reopened, stale and unconfirmed delivery do not resend");

    const archived = inboxEntry("archive", {
      title: "Completed design",
      card: card({ kind: "archive" }),
    });

    const result = inboxEntry("active", {
      title: "Export report",
      card: card({ kind: "ok", thenWaits: null }),
    });

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.patch("active", { isUnread: true });
    });
    await update([archived, result], []);
    const readyRow = sidebar.getByRole("button", { name: /Completed design/ });
    await readyRow.waitFor();
    assert.equal(await readyRow.locator(".ct-inbox-sidebar-sub").count(), 0);
    await button("Queue").click();
    await deck.getByRole("button", { name: /Completed design/ }).click();
    await button("Archive").click();
    await page.waitForFunction(() =>
      globalThis.__rowInteractions.inboxActions.some(
        (action) => action.action === "archive" && action.threadId === "archive",
      ),
    );
    await deck.getByText("Archived.").waitFor();
    await update([result], []);
    await button("Archive").click();
    await page.waitForFunction(() =>
      globalThis.__rowInteractions.inboxActions.some(
        (action) => action.action === "archive" && action.threadId === "active",
      ),
    );
    await deck.getByText("Archived.").waitFor();
    checks.push("context return, queue navigation, and direct archive actions");
    const secondFailure = { ...resume, threadId: "other-error", title: "Failed sync" };
    const failures = [resume, secondFailure];
    const rows = sidebar.locator("[data-inbox-sidebar-thread]");
    const rowIds = () => rows.evaluateAll((els) => els.map((el) => el.dataset.inboxSidebarThread));
    await update(failures, []);
    await rows.nth(1).waitFor();
    await rows.first().dispatchEvent("pointerenter", { pointerType: "mouse" });
    await update(failures, [], true);
    await sidebar.getByRole("alert").waitFor();
    await update(failures, []);
    await rows.nth(1).waitFor();
    assert.deepEqual(await rowIds(), ["error", "other-error"]);
    await update([secondFailure, resume], []);
    assert.deepEqual(await rowIds(), ["other-error", "error"], "reloaded Inbox follows live order");
    checks.push("stale Inbox releases the old navigation element's order freeze");
    await finishRun({ digest: true });
  }

  if (taskManagerOnly) {
    const toggle = page.getByRole("switch", { name: "Task Manager" });
    await toggle.waitFor();
    const sidebar = page.locator('main[data-omnyo-plugin="chat-topics"]');
    await sidebar.evaluate((element) => {
      element.style.width = "300px";
      element.style.zIndex = "0";
    });
    const projectTitle = page.locator('[data-sidebar-thread-id="active"] .ct-row-title');

    const titleWidth = await projectTitle.evaluate(
      (element) => element.getBoundingClientRect().width,
    );

    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.equal(await page.locator("[data-thread-usage]").count(), 0);
    assert.equal(await page.evaluate(() => globalThis.__rowInteractions.usageCalls), 0);
    assert.equal(await page.getByRole("group", { name: "Filter by tag" }).count(), 0);
    const popup = page.getByRole("dialog", { name: "Task Manager overview" });
    const beforeHover = await projectTitle.boundingBox();
    await toggle.hover();
    await popup.waitFor();
    const search = popup.getByRole("searchbox", { name: "Find chats or processes" });
    const compile = popup.locator(".ct-task-process").filter({ hasText: "compile-fixture" });
    await popup.locator("summary").first().waitFor();
    assert.equal(await compile.isVisible(), false);
    await search.fill("104");
    await compile.waitFor();
    assert.equal(await popup.locator("summary").count(), 1);
    await search.fill("no-such-task");
    await popup.getByText("No matching chats or processes.").waitFor();
    await search.fill("");
    const chat = popup.locator("details").filter({ hasText: "compile-fixture" });
    await chat.locator("summary").press("Enter");
    assert.ok(await compile.isVisible());
    assert.deepEqual(await projectTitle.boundingBox(), beforeHover);
    const sidebarPreference = popup.getByRole("switch", { name: "Show usage in sidebar" });
    await sidebarPreference.click();
    assert.equal(await sidebarPreference.getAttribute("aria-checked"), "true");
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await sidebarPreference.click();
    assert.equal(await sidebarPreference.getAttribute("aria-checked"), "false");
    assert.equal(
      await popup.locator(".ct-task-process").filter({ hasText: "watch-fixture" }).count(),
      1,
    );
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.equal(await page.locator("[data-thread-usage]").count(), 0);
    await popup.hover();
    assert.equal(await popup.isVisible(), true);
    const machine = popup.getByRole("combobox", { name: "Machine" });
    await machine.selectOption("second-machine");
    assert.equal(await popup.getByText("7%", { exact: true }).count(), 1);
    assert.equal(await popup.getByText("No chat-owned processes.", { exact: true }).count(), 0);
    assert.equal(
      await popup.locator(".ct-task-process").filter({ hasText: "compile-fixture" }).count(),
      0,
    );
    await machine.selectOption("host");
    await page.evaluate(() => {
      const system = globalThis.__rowInteractions.usage.hosts[0].system;
      system.cpuPercent = 42;
      system.gpuPercent = 28;
      system.memoryUsedBytes += 1073741824;
    });
    await page.waitForFunction(() => globalThis.__rowInteractions.usageCalls >= 2, null, {
      timeout: 7000,
    });

    assert.equal(await popup.locator("svg.ct-task-sparkline polyline").count(), 3);

    if (process.env.OMNYO_TEST_TASK_POPOVER)
      await popup.screenshot({ path: process.env.OMNYO_TEST_TASK_POPOVER });
    const callsBeforeClick = await page.evaluate(() => globalThis.__rowInteractions.usageCalls);
    await toggle.click();
    assert.deepEqual(
      await toggle.evaluate((element) => {
        const style = getComputedStyle(element);

        return { outline: style.outlineStyle, shadow: style.boxShadow };
      }),
      { outline: "none", shadow: "none" },
      "A pointer click selects Task Manager without drawing a line around the icon",
    );
    const activeUsage = page.locator('[data-thread-usage="active"]');
    await activeUsage.getByText("CPU 12.5%", { exact: true }).waitFor();
    assert.match(await activeUsage.textContent(), /RAM 32 MB/u);
    assert.equal(
      await projectTitle.evaluate((element) => element.getBoundingClientRect().width),
      titleWidth,
    );
    assert.doesNotMatch(await activeUsage.textContent(), /partial/u);
    assert.match(await activeUsage.getAttribute("title"), /Partial host measurement/u);
    assert.match(
      await page.locator('[data-thread-usage="human"]').getAttribute("aria-label"),
      /Usage unavailable/u,
    );
    await page.locator('[data-sidebar-thread-id="pinned"]').waitFor();
    assert.equal(await page.locator('[data-thread-usage="pinned"]').count(), 0);
    assert.equal(
      await page.evaluate(() => globalThis.__rowInteractions.usageCalls),
      callsBeforeClick,
    );
    await machine.focus();
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });

    await toggle.and(page.locator(":focus")).waitFor();
    assert.ok(await toggle.evaluate((el) => el === document.activeElement));
    assert.equal(await toggle.evaluate((el) => getComputedStyle(el).outlineStyle), "solid");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("chat-topics:task-manager")),
      "true",
    );
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.append(60);
      fixture.compact = true;
      fixture.render();
    });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    assert.ok(
      (await page.locator('[data-kind="chat"]').count()) < 60,
      "Project rows stay virtualized",
    );

    const layout = await page.locator(".ct-shell").evaluate((shell) => {
      const footer = shell.querySelector(".ct-task-footer");
      const list = shell.querySelector(".ct-list");
      const usage = shell.querySelector('[data-thread-usage="active"]');

      const title = usage.closest(".ct-row").querySelector(".ct-row-title").getBoundingClientRect();

      return {
        belowTitle: usage.getBoundingClientRect().top >= title.bottom - 1,
        aligned: Math.abs(usage.getBoundingClientRect().left - title.left) <= 1,
        nested: list.contains(footer),
        listBottom: list.getBoundingClientRect().bottom,
        footerTop: footer.getBoundingClientRect().top,
        usageRight: usage.getBoundingClientRect().right,
        listRight: list.getBoundingClientRect().right,
      };
    });

    assert.ok(layout.belowTitle && layout.aligned);
    assert.equal(layout.nested, false);
    assert.ok(layout.listBottom <= layout.footerTop + 1);
    assert.ok(layout.usageRight <= layout.listRight);
    await setScope({ kind: "inbox" });
    await supplyInbox(fixtureInbox());
    await page.locator('[data-feed-row="active"] [data-thread-usage="active"]').waitFor();

    const inboxGeometry = await page.locator('[data-feed-row="active"]').evaluate((row) => {
      const title = row.querySelector(".ctf-title").getBoundingClientRect();
      const usage = row.querySelector("[data-thread-usage] > span").getBoundingClientRect();

      return { below: usage.top >= title.bottom, aligned: Math.abs(usage.left - title.left) < 2 };
    });

    assert.ok(inboxGeometry.below && inboxGeometry.aligned);

    if (process.env.OMNYO_TEST_SCREENSHOT)
      await sidebar.screenshot({ path: process.env.OMNYO_TEST_SCREENSHOT });

    await page.evaluate(() => {
      globalThis.__rowInteractions.usage.hosts[0].threads = [];
    });
    await page.waitForFunction(
      () =>
        document.querySelector('[data-thread-usage="active"]')?.getAttribute("data-coverage") ===
        "unknown",
      null,
      { timeout: 7000 },
    );
    assert.equal(await activeUsage.textContent(), "Unavailable");
    await page.evaluate(() => {
      globalThis.__rowInteractions.patch("active", { status: "idle" });
    });
    await page.locator('[data-feed-row="active"]').waitFor();
    await activeUsage.waitFor({ state: "detached" });
    await page.evaluate(() => {
      globalThis.__rowInteractions.patch("active", { status: "active" });
    });
    await activeUsage.getByText("Unavailable", { exact: true }).waitFor();
    await toggle.click();
    assert.equal(await page.locator("[data-thread-usage]").count(), 0);
    await page.keyboard.press("Escape");
    await page.mouse.move(380, 20);
    await popup.waitFor({ state: "hidden" });
    const stoppedAt = await page.evaluate(() => globalThis.__rowInteractions.usageCalls);
    await page.waitForTimeout(5200);
    assert.equal(await page.evaluate(() => globalThis.__rowInteractions.usageCalls), stoppedAt);
    await page.evaluate(() => {
      globalThis.__rowInteractions.usageFailed = true;
    });
    await toggle.click();
    await page.waitForFunction(() =>
      document
        .querySelector('[data-thread-usage="active"]')
        ?.getAttribute("aria-label")
        ?.startsWith("Usage unavailable"),
    );
    assert.equal(await page.evaluate(() => globalThis.__rowInteractions.usageCalls), stoppedAt + 1);
    await toggle.click();
    assert.equal(
      await page.evaluate(() => localStorage.getItem("chat-topics:task-manager")),
      "false",
    );
    await page.evaluate(() => globalThis.__rowInteractions.mountTaskFooter());
    await page.locator('[data-footer-region="sidebar"] [role="switch"]').waitFor();
    assert.equal(await page.getByRole("switch", { name: "Task Manager" }).count(), 1);
    assert.equal(await page.locator(".ct-task-footer").count(), 0);
    await toggle.dispatchEvent("pointerdown", { pointerType: "touch", pointerId: 1 });
    await popup.waitFor();
    await toggle.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 1 });
    await toggle.dispatchEvent("click");
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await toggle.press("ArrowUp");
    await popup.waitFor();
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.showList = false;
      fixture.render();
    });
    await page.waitForFunction(() => document.querySelector('[role="switch"]') === null);
    checks.push(
      "Hover previews tasks without moving rows, machine selection changes the overview, clicking toggles persisted metrics, idle rows hide missing readings, and polling stops when both views close",
    );
    await finishRun();
  }

  const frame = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );

  if (process.argv.includes("--unread-only")) {
    const checkAgentBadge = async (id) => {
      const row = page.locator(`[data-sidebar-thread-id="${id}"]`);
      const badge = row.locator(".ct-agent-badge");
      const title = row.locator(".ct-row-title, .ctf-title, .ctf-kid-title");

      const geometry = () =>
        title.evaluate((el) => {
          const box = el.getBoundingClientRect();

          return [box.left, box.width, el.closest("a").getBoundingClientRect().height];
        });

      await frame();
      const before = await geometry();
      await patchThread(id, { experimental_agentLaunched: true });
      await badge.waitFor();
      await frame();
      assert.deepEqual(await geometry(), before, id);
      assert.equal(await badge.getAttribute("title"), "Started by an agent");
      assert.match(await row.getAttribute("aria-label"), /Started by an agent/u);

      await badge.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const link = el.closest("a");
        const bounds = link.getBoundingClientRect();
        const icon = link.querySelector(".ctf-row-project-icon")?.getBoundingClientRect();
        const mark = link.querySelector(".ct-speed, .ct-unread-dot")?.getBoundingClientRect();

        const text = link
          .querySelector(".ct-row-title, .ctf-title, .ctf-kid-title")
          .getBoundingClientRect();

        if (
          box.left < bounds.left ||
          box.right > text.left ||
          box.top < bounds.top ||
          box.bottom > bounds.bottom
        )
          throw new Error("Agent badge must fit before the title and inside the row");

        if (
          icon &&
          !(
            box.left < icon.right &&
            box.right > icon.right &&
            box.top < icon.top &&
            box.bottom > icon.top
          )
        )
          throw new Error("Agent badge must overlap the upper-right of the icon");

        if (mark && box.left < mark.right && box.right > mark.left && box.bottom > mark.top)
          throw new Error("Agent badge overlaps speed or unread marker");
      });
      await patchThread(id, { experimental_agentLaunched: false });
      await badge.waitFor({ state: "detached" });
    };

    const checkSpeed = async (id, tier) => {
      const row = page.locator(`[data-sidebar-thread-id="${id}"]`);
      const speed = row.locator(":scope > .ct-speed, :scope > .ctf-row-project > .ct-speed");

      if (tier === null) {
        await speed.waitFor({ state: "detached" });

        return;
      }

      await row.locator(`[data-speed-tier="${tier}"]`).waitFor();
      assert.equal(await speed.locator("path").count(), tier === "fast" ? 1 : 2);
      assert.equal(await row.locator(".ct-unread-dot").count(), 0);
      assert.ok(
        (await row.getAttribute("aria-label")).includes(
          tier === "fast" ? "Fast mode" : "Ultrafast mode",
        ),
      );
      assert.ok(
        await speed.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const link = el.parentElement;

          if (el.closest(".ctf-row-link")) {
            const icon = link.querySelector(".ctf-row-project-icon")?.getBoundingClientRect();

            return (
              icon !== undefined &&
              box.width === 7 &&
              box.left > icon.left &&
              box.left < icon.right &&
              box.top > icon.top &&
              box.top < icon.bottom &&
              box.right >= icon.right &&
              box.bottom >= icon.bottom
            );
          }

          const lead = link.querySelector(":scope > :not(.ct-speed)").getBoundingClientRect();

          return (
            box.width === 7 &&
            box.left >= link.getBoundingClientRect().left &&
            box.right <= lead.left
          );
        }),
        `${id}: speed overlaps the lower right of the project icon or fits the child gutter`,
      );
    };

    const check = async (id, unread) => {
      const row = page.locator(`[data-sidebar-thread-id="${id}"]`);
      await row.waitFor();
      const dot = row.locator(":scope > .ct-unread-dot");
      await dot.waitFor({ state: unread ? "visible" : "detached" });
      assert.equal(await row.getAttribute("data-unread"), String(unread), id);
      assert.equal(
        (await row.getAttribute("aria-label"))?.includes("Unread result") ?? false,
        unread,
        id,
      );
      const title = row.locator(".ct-row-title, .ctf-title, .ctf-kid-title");
      assert.equal(
        await title.evaluate((el) => getComputedStyle(el).fontWeight === "650"),
        unread,
        id,
      );

      if (unread) {
        assert.ok(
          await dot.evaluate((el) => {
            const box = el.getBoundingClientRect();

            const lead = el.parentElement
              .querySelector(".ctf-row-project-icon, .ct-row-title, .ctf-title, .ctf-kid-title")
              .getBoundingClientRect();

            return (
              box.width >= 6 &&
              box.right <= lead.left &&
              lead.left - box.right <= 8 &&
              box.left >= el.parentElement.getBoundingClientRect().left
            );
          }),
          `${id}: unread dot sits beside the project icon or title`,
        );
      }
    };

    await setActive(null);
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      document.querySelector("main[data-omnyo-plugin] > div").style.width = "240px";
      fixture.append(2);
      fixture.patch("extra-0", { isUnread: true });
      fixture.patch("active", { originKind: "handoff", sourceThreadId: "extra-0" });
      fixture.patch("extra-1", { experimental_shelvedAt: 10, isUnread: true });
      fixture.patch("callback", { status: "idle", isUnread: true });

      for (const id of ["active", "human", "error", "pinned"])
        fixture.patch(id, { isUnread: true });
    });

    const waiting = page.locator('.ct-section[data-section="waiting"]');

    if ((await waiting.getAttribute("aria-expanded")) === "false") await waiting.click();

    for (const id of ["human", "error", "callback", "pinned", "extra-1"]) await check(id, true);
    await check("active", false);
    await checkSpeed("active", null);

    for (const tier of ["fast", "ultrafast", "default", "fast"]) {
      await patchThread("active", { experimental_serviceTier: tier });
      await checkSpeed("active", tier === "default" ? null : tier);
    }

    await patchThread("human", { originPluginId: "automations" });
    await frame();
    assert.equal(await page.locator('[data-sidebar-thread-id="human"] .ct-agent-badge').count(), 0);
    await checkAgentBadge("active");
    await checkAgentBadge("human");
    await patchThread("human", { experimental_serviceTier: "fast" });
    await check("human", true);
    await checkSpeed("human", null);
    await patchThread("active", { status: "idle" });
    await check("active", true);
    await checkSpeed("active", null);
    await setActive("active");
    await patchThread("active", { isUnread: false });
    await check("active", false);
    await patchThread("active", { isUnread: true });
    await check("active", true);
    assert.equal(
      await page.locator('[data-sidebar-thread-id="active"]').getAttribute("aria-current"),
      "page",
    );
    await setActive(null);
    await patchThread("active", { status: "active" });
    await check("active", false);
    checks.push(
      "Project, pinned and Shelf chats show unread results, hidden during work and cleared on read",
    );

    await setScope({ kind: "inbox" });
    await supplyInbox(fixtureInbox());
    await expandRunning();

    for (const section of ["finished", "waiting"]) {
      const toggle = page.locator(
        `[data-feed-section="${section}"] .ctf-shelf-toggle[aria-expanded="false"]`,
      );

      if (await toggle.count()) await toggle.click();
    }

    await check("active", false);
    await checkSpeed("active", "fast");
    await patchThread("active", { experimental_serviceTier: "ultrafast" });
    await checkSpeed("active", "ultrafast");
    await patchThread("active", { experimental_serviceTier: "fast" });
    await checkSpeed("active", "fast");

    for (const width of [240, 300, 360]) {
      await page.locator("main[data-omnyo-plugin] > div").evaluate((root, w) => {
        root.style.width = w + "px";
      }, width);
      await checkAgentBadge("active");
      await checkAgentBadge("human");
    }

    for (const id of ["human", "callback", "pinned"]) await check(id, true);
    await toggleFeedChildren(page.locator('[data-feed-row="active"]'));
    await check("extra-0", true);
    await checkAgentBadge("extra-0");
    checks.push(
      "Agent badges preserve title space and row height alongside speed and unread marks",
    );
    await patchThread("extra-0", { isUnread: false });
    await check("extra-0", false);
    await patchThread("extra-0", { status: "active", experimental_serviceTier: "ultrafast" });
    await checkSpeed("extra-0", "ultrafast");
    await checkSpeed("active", "fast");
    checks.push(
      "Speed bolts sit on Inbox project icons and stay in the gutter for rows without icons",
    );
    await patchThread("human", { isUnread: false });
    await check("human", false);
    checks.push("Inbox and earlier chats follow each chat's own read state");
    await finishRun({ digest: true });
  }

  if (shelfOnly) {
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;

      for (const [id, key] of [
        ["callback", "a1"],
        ["pinned", "a2"],
      ])
        fixture.patch(id, {
          status: "idle",
          runtimeStatus: "idle",
          isPinned: false,
          experimental_shelvedAt: 10,
          experimental_shelfSortKey: key,
        });
    });

    const shelf = page.locator('.ct-section[data-section="shelf"]');

    if ((await shelf.getAttribute("aria-expanded")) === "false") await shelf.click();
    const rows = page.locator("[data-shelf-row]");
    const order = () => rows.evaluateAll((elements) => elements.map((row) => row.dataset.shelfRow));
    await rows.nth(1).waitFor({ timeout: 3000 });
    assert.deepEqual(await order(), ["callback", "pinned"]);
    const from = await rows.nth(1).boundingBox();
    const to = await rows.nth(0).boundingBox();
    assert.ok(from && to);
    await page.mouse.move(from.x + 45, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 45, to.y + to.height / 4, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => globalThis.__rowInteractions.shelfMoves.length === 1);
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.shelfMoves[0]), {
      threadId: "pinned",
      previousThreadId: null,
      nextThreadId: "callback",
    });
    assert.deepEqual(await order(), ["pinned", "callback"]);
    await shelf.click();
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;

      const pages = {
        status: "ready",
        hasNextPage: true,
        isFetchingNextPage: false,
        isFetchNextPageError: false,
        async fetchNextPage() {
          fixture.shelfRequests += 1;

          if (fixture.shelfRequests === 1) {
            fixture.setShelfPages({ ...pages, isFetchNextPageError: true });

            return;
          }

          fixture.setShelfPages({ ...pages, hasNextPage: false });
          fixture.patch("human", {
            status: "idle",
            indicator: null,
            hasPendingInteraction: false,
            experimental_shelvedAt: 12,
            experimental_shelfSortKey: "a3",
          });
        },
      };

      fixture.setShelfPages(pages);
    });
    await frame();
    const requests = () => page.evaluate(() => globalThis.__rowInteractions.shelfRequests);
    assert.equal(await requests(), 0);
    await shelf.click();
    const retry = page.getByRole("button", { name: "Retry loading" });
    await retry.waitFor({ timeout: 3000 });
    assert.equal(await requests(), 1);
    await retry.click();
    await page.mouse.move(1100, 720);
    await rows.nth(2).waitFor({ timeout: 3000 });
    assert.deepEqual(await order(), ["pinned", "callback", "human"]);
    assert.equal(await requests(), 2);
    await finishRun({
      reportedChecks: [
        "Opening Shelf loads the next page automatically and keeps failures retryable",
        "Dragging a Shelf row sends the expected neighbors and moves it above the target",
      ],
      digest: true,
    });
  }

  if (childFailureOnly) {
    const failures = [
      { threadId: "callback", title: "API audit", reason: "Service unavailable (HTTP 503)" },
      { threadId: "extra-0", title: "UI audit", reason: "UI request failed" },
      { threadId: "extra-1", title: "Docs audit", reason: "Docs request failed" },
    ];

    const parentSnapshot = (count) =>
      inboxSnapshot({
        revision: `failures-${count}`,
        inbox: [],
        waiting: [],
        running: [
          inboxEntry("active", {
            title: "Working parent",
            view: "running",
            card: null,
            affectedSubchats: count ? failures.slice(0, count) : undefined,
          }),
        ],
      });

    await page.evaluate(
      (failedWork) => {
        const fixture = globalThis.__rowInteractions;
        fixture.patch("callback", { parentThreadId: "active", experimental_work: failedWork });
        fixture.active = "pinned";
        fixture.scope = { kind: "inbox" };
        fixture.render();
      },
      work("failed", {
        failures: [{ code: "run-failed", text: "Child execution failed", sourceId: "callback" }],
      }),
    );
    await supplyInbox(parentSnapshot(1));
    await expandRunning();

    const finishedToggle = page.locator(
      '[data-feed-section="finished"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await finishedToggle.count()) > 0) await finishedToggle.click();

    const waitingToggle = page.locator(
      '[data-feed-section="waiting"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await waitingToggle.count()) > 0) await waitingToggle.click();
    const parent = page.locator('[data-feed-row="active"]');
    await parent.waitFor();
    assert.equal(await parent.getAttribute("data-state"), "run");
    assert.equal(await parent.getAttribute("data-inbox-row"), "running");
    const child = parent.locator('.ctf-kid-row:has([data-sidebar-thread-id="callback"])');
    assert.equal(await child.count(), 0);
    await toggleFeedChildren(parent);
    await child.waitFor();
    const single = parent.getByRole("button", { name: "1 subchat affected" });
    await single.waitFor();
    assert.equal(await single.getAttribute("aria-expanded"), "false");
    assert.equal(await child.getAttribute("data-state"), "failed");
    assert.equal(await parent.locator(":scope > .ctf-row-surface > .ctf-row-detail").count(), 0);
    assert.equal(await page.locator('[data-feed-section="failed"]').count(), 0);

    const updateFailures = async (count) => {
      const next = parentSnapshot(count);

      await page.evaluate((snapshot) => {
        const fixture = globalThis.__rowInteractions;
        fixture.deliverInbox(snapshot);
        fixture.patch("active", {});
      }, next);
    };

    await toggleFeedChildren(parent);
    await child.waitFor({ state: "detached" });
    await single.waitFor();
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.append(2);
      fixture.patch("extra-0", { parentThreadId: "active" });
      fixture.patch("extra-1", { parentThreadId: "active" });
    });

    await updateFailures(2);
    const toggle = parent.getByRole("button", { name: /subchats? affected/ });
    await parent.getByRole("button", { name: "2 subchats affected" }).waitFor();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(await parent.getByText("UI request failed").count(), 0);
    await toggle.press("Enter");
    await parent.getByText("UI request failed").waitFor();
    assert.equal(await activeId(), "pinned");

    await updateFailures(3);
    await parent.getByRole("button", { name: "3 subchats affected" }).waitFor();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");

    for (const { title, reason } of failures) {
      await parent.getByRole("button", { name: `${title} ${reason}` }).waitFor();
    }

    assert.equal(await parent.getAttribute("data-state"), "run");
    assert.equal(await page.locator('[data-feed-section="failed"]').count(), 0);
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await updateFailures(1);
    await parent.getByRole("button", { name: "1 subchat affected" }).waitFor();
    await toggle.click();
    await parent.getByRole("button", { name: /API audit.*HTTP 503/ }).click();
    assert.equal(await activeId(), "callback");
    await updateFailures(0);
    await toggle.waitFor({ state: "detached" });
    await parent.waitFor();
    await finishRun({
      reportedChecks: [
        "The working parent keeps its state when children fail",
        "Affected subchats expand with the keyboard, update after dispatch and open the selected child",
        "The subchat count shrinks and disappears as failures resolve",
      ],
      digest: true,
    });
  }

  if (inboxFamilyOnly) {
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.patch("active", { originKind: "handoff", sourceThreadId: "callback" });
      fixture.append(2);
      fixture.patch("extra-0", { parentThreadId: "callback" });
      fixture.patch("extra-1", { parentThreadId: "extra-0" });
      fixture.active = "pinned";
      fixture.scope = { kind: "inbox" };
      fixture.render();
    });
    await resolveLastInbox(
      inboxSnapshot({
        inbox: runningFamily
          ? [
              inboxEntry("active", {
                title: "Mother chat",
                card: {
                  ...inboxEntry("active").card,
                  primary: { kind: "archive" },
                },
              }),
            ]
          : waitingFamily
            ? []
            : [inboxEntry("callback", { title: "Earlier chat" })],
        running: runningFamily
          ? ["callback", "pinned"].map((id) =>
              inboxEntry(id, { title: id, view: "running", card: null }),
            )
          : restingFamily || waitingFamily
            ? []
            : [inboxEntry("active", { title: "Mother chat", view: "running", card: null })],
        waiting: waitingFamily ? [inboxWaiting("callback", { group: "on-you" })] : [],
      }),
    );

    const parent = page.locator('[data-feed-row="active"]');
    await page
      .locator(
        runningFamily
          ? '[data-feed-section="run"]'
          : waitingFamily
            ? '[data-feed-section="waiting"]'
            : restingFamily
              ? '[data-feed-section="finished"]'
              : '[data-feed-section="run"]',
      )
      .waitFor();
    await expandRunning();

    const finishedToggle = page.locator(
      '[data-feed-section="finished"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await finishedToggle.count()) > 0) await finishedToggle.click();

    const waitingToggle = page.locator(
      '[data-feed-section="waiting"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await waitingToggle.count()) > 0) await waitingToggle.click();
    assert.equal(
      await page
        .locator(
          ':is([data-feed-section], .ctf-wait-tray) > [data-feed-row="callback"], :is([data-feed-section], .ctf-wait-tray) > [data-chat-row-menu] > [data-feed-row="callback"]',
        )
        .count(),
      0,
      "an earlier chat never appears alone in an Inbox section",
    );
    assert.equal(
      await page
        .locator(
          ':is([data-feed-section], .ctf-wait-tray) > [data-feed-row="active"], :is([data-feed-section], .ctf-wait-tray) > [data-chat-row-menu] > [data-feed-row="active"]',
        )
        .count(),
      1,
      "the mother appears once even when its earlier chat needs attention",
    );
    assert.equal(
      await page.locator('[data-feed-row="callback"]').count(),
      0,
      "the earlier chat starts collapsed",
    );
    await parent.waitFor();

    if (waitingFamily)
      assert.equal(
        await parent.locator(":scope > .ctf-row-surface > .ctf-row-detail .ctf-row-act").count(),
        0,
        "a mother never offers its child’s wait action",
      );
    assert.equal(await parent.locator('[data-chat-continuation="latest"]').count(), 0);
    await toggleFeedChildren(parent);
    assert.equal(
      await parent.locator("[data-continuation-divider]").first().textContent(),
      "Earlier chats (1)",
    );
    const earlier = parent.locator('[data-feed-row="callback"]');
    await earlier.waitFor();
    await earlier.hover();
    assert.equal(
      await parent.evaluate((row) => getComputedStyle(row).backgroundColor),
      "rgba(0, 0, 0, 0)",
      "hovering a subchat never highlights the entire parent branch",
    );
    assert.equal(
      await earlier.getByRole("img", { name: "Earlier chat" }).textContent(),
      "Earlier chat",
    );
    assert.equal(
      await parent.getAttribute("data-state"),
      runningFamily ? "done" : "run",
      "the continuation keeps its own status",
    );

    if (!runningFamily && !restingFamily && !waitingFamily) {
      assert.equal(await parent.getAttribute("data-inbox-row"), "running");
      assert.equal(await earlier.getAttribute("data-state"), "done");
    }

    assert.equal(
      await page
        .locator(
          ':is([data-feed-section], .ctf-wait-tray) > [data-feed-row="callback"], :is([data-feed-section], .ctf-wait-tray) > [data-chat-row-menu] > [data-feed-row="callback"]',
        )
        .count(),
      0,
      "expanding the mother never adds a separate child row to another section",
    );
    assert.equal(await page.locator('[data-feed-row="callback"]').count(), 1);
    await toggleFeedChildren(earlier);
    await parent.locator('[data-sidebar-thread-id="extra-0"]').waitFor();

    const nested = parent
      .locator(".ctf-kid-row")
      .filter({ has: page.locator('[data-sidebar-thread-id="extra-0"]') })
      .first();

    await nested.hover();
    await nested.locator(":scope > .ct-kids").click();
    await parent.locator('[data-sidebar-thread-id="extra-1"]').waitFor();
    const rowTitles = parent.locator(".ctf-title, .ctf-kid-title");
    assert.ok((await rowTitles.count()) > 2);
    assert.ok(
      await rowTitles.evaluateAll((titles) =>
        titles.every((title) => getComputedStyle(title.closest("a")).userSelect === "none"),
      ),
      "Inbox parents and subchats suppress text selection on navigation targets",
    );
    checks.push(
      "Inbox nests earlier chats and multiple child generations under one expandable mother",
    );

    await parent
      .locator(':scope > .ctf-row-surface > .ctf-row-main [data-sidebar-thread-id="active"]')
      .click();
    assert.equal(await activeId(), "active");
    const ownSurface = parent.locator(":scope > .ctf-row-surface");
    const activeSurface = await ownSurface.boundingBox();
    const childBounds = await earlier.boundingBox();
    assert.ok(activeSurface && childBounds);
    assert.ok(
      activeSurface.y + activeSurface.height <= childBounds.y,
      "the active parent surface ends before its expanded subchat",
    );
    assert.notEqual(
      await ownSurface.evaluate((row) => getComputedStyle(row).backgroundColor),
      "rgba(0, 0, 0, 0)",
    );
    checks.push(
      "The active highlight ends above the subchats and child hover leaves the parent clear",
    );
    await earlier
      .locator(':scope > .ctf-row-surface > .ctf-row-main [data-sidebar-thread-id="callback"]')
      .click();

    if (!runningFamily && !waitingFamily) {
      await earlier
        .locator(':scope > .ctf-row-surface > .ctf-row-main [data-sidebar-thread-id="callback"]')
        .press("Enter");
      await page.waitForFunction(() => globalThis.__rowInteractions.inboxActions.length > 0);
      assert.equal(
        await page.evaluate(() => globalThis.__rowInteractions.inboxActions.at(-1).threadId),
        "callback",
        "a nested card keeps its original server action target",
      );
      checks.push(
        "Mother and child navigation stay separate; nested Inbox actions target the child",
      );
    }

    if (waitingFamily) {
      await setActive("active");
      await earlier
        .locator(":scope > .ctf-row-surface > .ctf-row-detail .ctf-row-detail-text")
        .click();
      await page.waitForFunction(() => globalThis.__rowInteractions.active === "callback");
      checks.push("The line under a title opens that chat, not its mother");

      await setActive("active");
      await earlier.locator(":scope > .ctf-row-surface > .ctf-row-detail .ctf-row-act").click();
      assert.equal(
        await activeId(),
        "active",
        "a button on the line keeps its own action instead of opening the chat",
      );
      await page.waitForFunction(() => globalThis.__rowInteractions.inboxActions.length > 0);
      assert.equal(
        await page.evaluate(() => globalThis.__rowInteractions.inboxActions.at(-1).threadId),
        "callback",
        "a nested wait action keeps the child’s server target",
      );
      checks.push("Wait actions appear on the child and target its exact wait");
    }

    await finishRun({ closeServer: true, digest: true });
  }

  if (inboxLoadingOnly) {
    await setScope({ kind: "inbox" });
    await page.waitForFunction(() => globalThis.__rowInteractions.inboxRequests.length === 1);
    await page.clock.install();

    for (let index = 0; index < 3; index += 1) {
      await patchThread("active", { title: `Streaming ${index}` });
      await page.clock.runFor(300);
    }

    assert.deepEqual(
      await page.evaluate(() => ({
        requests: globalThis.__rowInteractions.inboxRequests.length,
        aborted: globalThis.__rowInteractions.inboxRequests[0].signal?.aborted ?? false,
      })),
      { requests: 1, aborted: false },
      "chat updates must not cancel or duplicate the initial Inbox request",
    );

    const snapshot = inboxSnapshot({
      inbox: [inboxEntry("active", { title: "Loaded Inbox chat" })],
    });

    await page.evaluate((snapshot) => {
      globalThis.__rowInteractions.inboxRequests[0].resolve(snapshot);
    }, snapshot);
    await page.getByText("Loaded Inbox chat", { exact: true }).waitFor();
    await page.clock.runFor(300);
    await page.waitForFunction(() => globalThis.__rowInteractions.inboxRequests.length === 2);
    await page.evaluate((snapshot) => {
      globalThis.__rowInteractions.inboxRequests[1].resolve(snapshot);
      globalThis.__rowInteractions.scope = { kind: "project", projectId: "row-fixture-project" };
      globalThis.__rowInteractions.render();
    }, snapshot);
    await page.clock.runFor(300);
    await patchThread("active", { title: "Project update" });
    await page.clock.runFor(300);
    await page.waitForFunction(() => globalThis.__rowInteractions.inboxRequests.length === 3);
    await setScope({ kind: "inbox" });
    await page.clock.runFor(32);
    assert.equal(await page.getByRole("status", { name: "Loading the Inbox" }).count(), 0);
    assert.equal(await page.getByText("Loaded Inbox chat", { exact: true }).count(), 1);
    await page.evaluate(() => {
      globalThis.__rowInteractions.inboxRequests[2].reject(new Error("Snapshot unavailable"));
    });
    await page.clock.runFor(32);
    assert.equal(await page.getByText("Loaded Inbox chat", { exact: true }).count(), 1);
    assert.equal(
      await page
        .getByText("Couldn’t refresh the Inbox. It shows the last update.", { exact: true })
        .count(),
      1,
    );
    await patchThread("active", { title: "Another update" });
    await page.clock.runFor(300);
    await page.waitForFunction(() => globalThis.__rowInteractions.inboxRequests.length === 4);
    await page.clock.runFor(1100);
    await page.locator('[data-inbox] [data-sidebar-thread-id="active"]').press("j");
    await page.locator('[data-inbox] [data-sidebar-thread-id="active"]').press("Enter");
    await page.clock.runFor(450);
    assert.equal(await page.evaluate(() => globalThis.__rowInteractions.inboxActions.length), 1);
    assert.equal(await page.getByText("Loaded Inbox chat", { exact: true }).count(), 0);
    await page.evaluate((snapshot) => {
      globalThis.__rowInteractions.inboxRequests[3].resolve(snapshot);
    }, snapshot);
    await page.clock.runFor(32);
    assert.equal(await page.getByText("Loaded Inbox chat", { exact: true }).count(), 0);
    await finishRun({
      reportedChecks: [
        "streaming cannot starve Inbox loading",
        "project view prefetches Inbox updates",
        "reopening renders the retained snapshot immediately",
        "refresh failure retains Inbox contents",
        "an older snapshot cannot restore a handled card",
      ],
      digest: true,
    });
  }

  const row = (id) => page.locator(`[data-sidebar-thread-id="${id}"]`).locator("xpath=..");
  const input = page.getByRole("textbox", { name: "Chat title" });
  const requestCount = () => page.evaluate(() => globalThis.__rowInteractions.requests.length);

  const edit = async () => {
    await row("active").locator(".ct-row-title").dblclick();
    await input.waitFor();
  };

  await page.locator(".ct-list").waitFor({ state: "visible" });

  if (process.argv.includes("--shared-spinners") || process.argv.includes("--spinner-only")) {
    await page.addStyleTag({
      content: `:root {
        --motion-ease-spinner: cubic-bezier(0.37, 0, 0.63, 1);
        --primary: oklch(0.82 0.008 267);
        --timeline-accent: oklch(0.72 0.09 250);
      }
      main[data-omnyo-plugin="chat-topics"] {
        --muted-foreground-on-fill: color-mix(in oklch, var(--muted-foreground) 49%, var(--foreground));
      }`,
    });
  }

  if (process.argv.includes("--shared-spinners")) {
    await page.mouse.move(800, 700);
    await page.evaluate(() => {
      document.documentElement.style.colorScheme = "dark";
      const fixture = globalThis.__rowInteractions;
      fixture.append(35);

      for (const id of ["extra-0", "extra-1", "extra-2"]) fixture.patch(id, { status: "active" });
    });

    await page.waitForFunction(() => {
      const rings = [...document.querySelectorAll(".ct-dot-ring.omnyo-spinner")];

      return (
        rings.length >= 3 &&
        rings.every(
          (ring) =>
            ring.tagName.toLowerCase() === "span" &&
            ring.querySelector("svg") !== null &&
            getComputedStyle(ring).opacity === "1" &&
            ring.getAnimations({ subtree: true }).length === 1 &&
            ring.getAnimations({ subtree: true }).every((a) => a.playState === "running"),
        )
      );
    });
    assert.equal(await page.locator(".ct-spinner-track").count(), 0);
    assert.equal(await page.locator("[data-shared-spinner]").count(), 0);
    assert.deepEqual([...spinnerArtwork], []);
    checks.push("Working rows use lightweight SVG arc spinners with no shared sprite strip");

    const stopped = async () => {
      await page.waitForFunction(() => {
        const rings = [...document.querySelectorAll(".ct-dot-ring.omnyo-spinner")];

        return (
          rings.length >= 3 &&
          rings.every(
            (ring) =>
              getComputedStyle(ring).opacity === "1" &&
              !ring.getAnimations({ subtree: true }).some((a) => a.playState === "running"),
          )
        );
      });
    };

    const running = async () => {
      await page.waitForFunction(() => {
        const rings = [...document.querySelectorAll(".ct-dot-ring.omnyo-spinner")];

        return (
          rings.length >= 3 &&
          rings.every(
            (ring) =>
              getComputedStyle(ring).opacity === "1" &&
              ring.getAnimations({ subtree: true }).every((a) => a.playState === "running"),
          )
        );
      });
    };

    await page.emulateMedia({ reducedMotion: "reduce" });
    await stopped();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await running();
    checks.push("Reduced motion pauses and restores SVG spinner rings");

    for (const id of ["extra-0", "extra-1", "extra-2", "active", "callback"])
      await patchThread(id, { status: "idle" });
    assert.equal(await page.locator("[data-shared-spinner]").count(), 0);
    checks.push("Completion leaves no stale spinner rings");
    await finishRun({ digest: true, closeServer: true });
  }

  if (process.argv.includes("--spinner-only")) {
    const check = async (id, label) => {
      const current = row(id);
      const spinner = current.locator('[data-dot="run"]');

      await spinner.waitFor();
      await page.mouse.move(800, 700);
      await frame();

      const measure = () =>
        spinner.evaluate(async (dot) => {
          const line = dot.closest(".ct-row, .ctf-row-main, .ctf-kid-row");
          const surface = line.closest(".ctf-row-surface, .ct-row, .ctf-kid-row");
          const rect = dot.getBoundingClientRect();
          const ring = dot.querySelector(".ct-dot-ring");
          const before = getComputedStyle(ring).transform;
          const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
          const until = performance.now() + (reduce ? 0 : 600);

          while (before === getComputedStyle(ring).transform && performance.now() < until)
            await new Promise(requestAnimationFrame);

          return {
            moving: before !== getComputedStyle(ring).transform,
            running: ring.getAnimations({ subtree: true }).some((a) => a.playState === "running"),
            reduce,
            opacity: getComputedStyle(surface).opacity,
            left: rect.left,
            title: line.querySelector(".ct-row-title, .ctf-kid-title").getBoundingClientRect().left,
            clearsMenu:
              rect.right <= line.querySelector(".cg-row-menu").getBoundingClientRect().left,
          };
        });

      const rest = await measure();

      assert.equal(rest.moving, !rest.reduce, label + " respects motion preference");
      assert.equal(rest.running, !rest.reduce, label + " only runs with motion");
      assert.equal(rest.opacity, "0.5", label + " working opacity");
      assert.equal(await current.locator(".ct-age").count(), 0, label + " spinner replaces age");
      assert.ok(rest.left < rest.title, label + " spinner leads the title");
      await current.hover({ position: { x: 30, y: 10 } });
      await frame();
      const hot = await measure();

      assert.equal(hot.clearsMenu, true, label + " spinner clears the menu");
      assert.equal(hot.left, rest.left, label + " hover keeps the spinner still");
      assert.equal(hot.opacity, rest.opacity);
      assert.equal(hot.moving, !rest.reduce);
      assert.equal(hot.running, !rest.reduce);
      const menu = current.locator(".cg-row-menu");

      await menu.click();
      await page.mouse.move(800, 700);
      assert.equal(await menu.getAttribute("data-state"), "open");
      assert.equal((await measure()).left, rest.left, label + " open menu keeps spinner still");
      await menu.click();
      checks.push(label);
    };

    await page.evaluate((compact) => {
      document.documentElement.dataset.windowVibrancy = "sidebar";
      const fixture = globalThis.__rowInteractions;

      if (compact) {
        fixture.compact = true;
        document.querySelector("main > div").style.width = "240px";
        fixture.render();
      }
    }, process.argv.includes("--touch"));
    await check("active", "Selected project chat with vibrancy");
    const ring = row("active").locator(".ct-dot-ring");

    const expectPace = async (target, percent, count) => {
      await page.waitForFunction(
        ({ selector, percent, count }) => {
          const animations = document.querySelector(selector)?.getAnimations({ subtree: true });

          return (
            animations?.length === count &&
            animations.every((animation) => Math.abs(animation.playbackRate * 90 - percent) < 0.01)
          );
        },
        { selector: target, percent, count },
        { timeout: 6000 },
      );
    };

    const round = '[data-sidebar-thread-id="active"] .ct-dot-ring';

    const commands = async (backgroundCommands, subagents = 0) => {
      await page.evaluate(
        ([backgroundCommands, subagents]) => {
          globalThis.__rowInteractions.patch("active", {
            activity: {
              workflows: 0,
              backgroundAgents: 0,
              backgroundCommands,
              experimental_subagents: subagents,
              planMode: 0,
              goals: 0,
            },
          });
        },
        [backgroundCommands, subagents],
      );
      await frame();
    };

    await expectPace(round, 90, 1);

    const dot = row("active").locator('[data-dot="run"]');
    await dot.evaluate((node) => (node.style.translate = "-200vw"));
    await page.waitForFunction(
      (selector) =>
        document
          .querySelector(selector)
          .getAnimations({ subtree: true })
          .every((a) => a.playState === "paused"),
      round,
    );
    await commands(1);
    assert.equal(await ring.getAttribute("data-boost"), null);
    await commands(0);
    await dot.evaluate((node) => node.style.removeProperty("translate"));
    await page.waitForFunction(
      (selector) =>
        document
          .querySelector(selector)
          .getAnimations({ subtree: true })
          .every((a) => a.playState === "running"),
      round,
    );
    checks.push("Clipped chat rings pause without boosting and resume on return");

    assert.equal(await ring.locator("svg path").count(), 1);
    await commands(1);
    await expectPace(round, 105, 1);
    await commands(1);
    await commands(0);
    await expectPace(round, 105, 1);
    await commands(1);
    await expectPace(round, 120, 1);
    await expectPace(round, 90, 1);
    checks.push("Only activity increases boost both trails and rotation, then reset");
    await page.evaluate(() => {
      const drawer = document.querySelector("main");

      drawer.dataset.sidebar = "panel";
      drawer.dataset.vaulDrawerDirection = "left";
      drawer.dataset.state = "closed";
    });
    assert.equal(await ring.evaluate((svg) => getComputedStyle(svg).animationPlayState), "paused");
    await page.locator("main").evaluate((drawer) => {
      drawer.dataset.state = "open";
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      delete document.documentElement.dataset.windowVibrancy;
      fixture.shortcuts.active = { label: "⌘1", ariaKeyshortcuts: "Meta+1" };
      fixture.patch("active", { originKind: "handoff", sourceThreadId: "callback" });
    });
    await row("active").locator("kbd").waitFor();
    await commands(2, 1);
    await expectPace(round, 90, 0);
    await check("active", "Project chat with shortcut and earlier chat toggle under Reduce Motion");
    await setScope(null);
    await check("active", "Unscoped project chat with count");
    assert.equal(await row("active").locator(".ct-dot-count").textContent(), "1");
    assert.equal(await row("pinned").evaluate((element) => getComputedStyle(element).opacity), "1");
    await setScope({ kind: "inbox" });

    const withSteps = (done) =>
      fixtureInbox({
        revision: "spinner-" + done,
        inbox: [],
        running: [
          inboxEntry("active", {
            title: "Active chat",
            view: "running",
            card: null,
            running: { label: "Checking", progress: { done, total: 5 } },
          }),
          ...(done > 0
            ? [
                inboxEntry("pinned", {
                  title: "Late chat",
                  view: "running",
                  card: null,
                  running: { label: "Checking" },
                }),
              ]
            : []),
        ],
        waiting: [],
      });

    await supplyInbox(withSteps(0));
    await expandRunning();
    const parent = row("active");
    const orbit = parent.locator(".ctf-row-project > .ctf-orbit");
    await orbit.waitFor();
    const progress = page.locator('[data-feed-row="active"]').getByRole("progressbar");
    assert.equal(await progress.count(), 0, "A new plan has no empty progress bar");
    await page.evaluate(() => {
      document.documentElement.dataset.windowVibrancy = "sidebar";
    });

    const sample = () =>
      orbit.evaluate(async (rim) => {
        const project = rim.parentElement;
        const icon = project.querySelector(".ctf-row-project-icon");
        const title = project.parentElement.querySelector(".ctf-title");
        const { offsetWidth: width, offsetHeight: height } = rim;
        const { x, y, width: rotatedWidth, height: rotatedHeight } = rim.getBoundingClientRect();
        const bounds = icon.getBoundingClientRect();
        const angle = () => getComputedStyle(rim).transform;
        const before = angle();
        const until = performance.now() + 600;

        while (before === angle() && performance.now() < until)
          await new Promise(requestAnimationFrame);

        return {
          centered:
            Math.abs(x + rotatedWidth / 2 - bounds.x - bounds.width / 2) < 0.01 &&
            Math.abs(y + rotatedHeight / 2 - bounds.y - bounds.height / 2) < 0.01,
          clearsTitle:
            bounds.right + (width - bounds.width) / 2 < title.getBoundingClientRect().left,
          width,
          height,
          arc: Boolean(rim.querySelector(".ctf-orbit-svg path")),
          timing: getComputedStyle(rim).animationTimingFunction,
          thickness: rim.querySelector(".ctf-orbit-svg path").getAttribute("stroke-width"),
          surface: getComputedStyle(rim.closest(".ctf-row-surface")).opacity,
          opacity: getComputedStyle(rim).opacity,
          icon: getComputedStyle(icon).opacity,
          title: getComputedStyle(title).opacity,
          moving: angle() !== before,
          endCap: getComputedStyle(project, "::after").content,
          stationary: getComputedStyle(icon).transform === "none",
        };
      });

    const expected = {
      centered: true,
      clearsTitle: true,
      width: 25,
      height: 25,
      arc: true,
      timing: "linear",
      thickness: "1.25",
      surface: "0.5",
      opacity: "1",
      icon: "1",
      title: "1",
      moving: true,
      endCap: "none",
      stationary: true,
    };

    assert.deepEqual(
      await sample(),
      { ...expected, moving: false },
      "The project border remains visible and stationary with vibrancy and Reduce Motion",
    );
    assert.equal(await parent.locator(".ct-dot, .ctf-row-mark, .ct-age").count(), 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await parent.hover();
    assert.deepEqual(await sample(), expected, "The project spinner keeps its position on hover");
    assert.equal(
      await page.locator(".ctf-orbit-done").count(),
      0,
      "Opening old results never signals a new completion",
    );
    checks.push("Inbox project border rotates without a second spinner");
    const border = '[data-feed-row="active"] .ctf-orbit';
    await expectPace(border, 90, 1);

    for (const done of [1, 2]) {
      await page.evaluate((snapshot) => {
        const fixture = globalThis.__rowInteractions;
        fixture.deliverInbox(snapshot);
        fixture.patch("pinned", { status: "active", runtimeStatus: "active" });
      }, withSteps(done));
      await expectPace(border, 90, 1);
      await page.waitForFunction(
        () => {
          const rings = ["active", "pinned"].map(
            (id) =>
              document
                .querySelector(`[data-feed-row="${id}"] .ctf-orbit`)
                ?.getAnimations({ subtree: true })[0],
          );

          const [first, late] = rings.map((ring) => ring?.effect.getComputedTiming().progress);

          return first != null && late != null && Math.abs(first - late) < 0.0001;
        },
        undefined,
        { timeout: 3000 },
      );
      await page
        .locator(`[data-feed-row="active"] [role="progressbar"][aria-valuenow="${done}"]`)
        .waitFor({ timeout: 3000 });
      assert.equal(await progress.getAttribute("aria-valuenow"), String(done));
    }

    checks.push("The progress bar appears with the first completed step and tracks later steps");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expectPace(border, 90, 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expectPace(border, 90, 1);
    checks.push("Late project rings stay in phase through progress updates");
    await parent.hover({ position: { x: 30, y: 10 } });
    const toggle = parent.locator(".ct-kids");

    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
    await check("callback", "Earlier chat in Inbox");
    assert.equal(
      await row("callback").evaluate((kid) => getComputedStyle(kid.closest(".ctf-row")).opacity),
      "1",
      "Children do not inherit a dimmed parent",
    );
    await page.evaluate(
      (snapshot) => {
        const fixture = globalThis.__rowInteractions;
        fixture.patch("callback", { status: "idle", runtimeStatus: "idle", parentThreadId: null });
        fixture.patch("pinned", { status: "idle", runtimeStatus: "idle" });
        fixture.patch("active", { status: "idle", runtimeStatus: "idle" });
        fixture.deliverInbox(snapshot);
      },
      fixtureInbox({
        revision: "just-finished",
        running: [],
        waiting: [],
        inbox: [inboxEntry("active")],
      }),
    );
    const completed = page.locator('[data-feed-row="active"] .ctf-orbit-done');
    await completed.waitFor();
    assert.equal(
      await completed.evaluate(
        (mark) => getComputedStyle(mark.closest(".ctf-row-surface")).opacity,
      ),
      "1",
      "The whole row returns to full opacity on completion",
    );
    assert.equal(await orbit.count(), 0, "The spinner stops on completion");
    await completed.waitFor({ state: "detached" });
    assert.equal(
      await page
        .locator('[data-feed-row="active"] .ctf-row-project-icon')
        .evaluate((icon) => getComputedStyle(icon).opacity),
      "1",
    );
    checks.push("Completion briefly shows a check then restores the project logo");
    await finishRun({ closeServer: true });
  }

  if (groupsOnly) {
    const folder = page.locator('.ct-group[data-chat-group="g-release"]');
    const folderButton = folder.locator(".ct-group-button");
    const fixtureState = (read) => page.evaluate(read);

    const listOrder = () =>
      page
        .locator(".ct-item")
        .evaluateAll((items) =>
          items
            .sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index))
            .map((item) =>
              item.dataset.kind === "section"
                ? `section:${item.querySelector(".ct-section-name")?.textContent}`
                : item.dataset.kind === "group"
                  ? `group:${item.querySelector(".ct-group-name, input")?.textContent ?? ""}`
                  : item.dataset.kind === "chat"
                    ? `${item.querySelector(".ct-row")?.dataset.chatGroup ? "  " : ""}${item.querySelector("[data-sidebar-thread-id]")?.dataset.sidebarThreadId}`
                    : item.dataset.kind,
            ),
        );

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.setGroups([
        {
          id: "g-release",
          projectId: "row-fixture-project",
          name: "Release",
          createdAt: 1,
          updatedAt: 1,
        },
        { id: "g-foreign", projectId: "elsewhere", name: "Foreign", createdAt: 1, updatedAt: 1 },
      ]);

      for (const id of ["active", "callback", "human", "pinned"])
        fixture.patch(id, { experimental_groupId: "g-release" });
      fixture.patch("error", { experimental_groupId: "g-foreign" });
    });
    await folder.waitFor();

    assert.deepEqual(await listOrder(), [
      "section:Needs you",
      "group:Release",
      "  human",
      "  active",
      "  callback",
      "error",
      "section:Pinned",
      "pinned",
    ]);
    assert.equal(await folder.locator("[data-chat-selection-id]").count(), 0);
    assert.equal(await folderButton.getAttribute("aria-label"), "Release, 3 chats");
    assert.equal(
      await page.locator('.ct-row[data-chat-group="g-release"]').first().getAttribute("data-depth"),
      "1",
    );
    checks.push(
      "a group renders once in its most urgent member's section with members nested, pinned outside and foreign groups ignored",
    );

    await folderButton.click();
    assert.equal(await folderButton.getAttribute("aria-expanded"), "false");
    assert.equal(await page.locator('.ct-row[data-chat-group="g-release"]').count(), 0);
    assert.equal(await folder.locator('.ct-dot[data-dot="need"]').count(), 1);
    assert.equal(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("chat-topics:folds"))["group:g-release"],
      ),
      true,
    );
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.unmount();
      fixture.render();
    });
    await folder.waitFor();
    assert.equal(await folderButton.getAttribute("aria-expanded"), "false");
    await folderButton.click();
    assert.equal(await folderButton.getAttribute("aria-expanded"), "true");
    checks.push("a collapsed group shows its most urgent dot and stays collapsed after a remount");

    const nameInput = page.getByRole("textbox", { name: "Group name" });
    await folder.locator(".ct-group-name").dblclick();
    await nameInput.waitFor();
    await nameInput.fill("Ignored");
    await nameInput.press("Escape");
    assert.equal(await nameInput.count(), 0);
    await folder.locator(".ct-group-name").dblclick();
    await nameInput.fill("Shipping");
    await nameInput.press("Enter");
    await folder.locator(".ct-group-name", { hasText: "Shipping" }).waitFor();
    await folder.click({ button: "right" });
    await page.locator('[data-group-action="rename"]').click();
    await nameInput.waitFor();
    await nameInput.press("Escape");
    assert.equal(await folderButton.getAttribute("aria-expanded"), "true");
    checks.push("double-click and the menu rename a group inline; Escape cancels");

    const link = (id) => page.locator(`a[data-sidebar-thread-id="${id}"]`);
    await link("callback").click({ modifiers: ["Meta"] });
    await link("human").click({ modifiers: ["Meta"] });
    assert.deepEqual(
      await fixtureState(() => globalThis.__rowInteractions.selectionWrites.at(-1)),
      ["human", "active", "callback"],
    );
    const writes = await fixtureState(() => globalThis.__rowInteractions.selectionWrites.length);
    await page.evaluate(() => globalThis.__rowInteractions.setHostSelection([]));
    await page.locator("[data-chat-selected]").first().waitFor({ state: "detached" });
    assert.equal(
      await fixtureState(() => globalThis.__rowInteractions.selectionWrites.length),
      writes,
      "adopting Omnyo's clear writes nothing back",
    );
    await link("human").focus();
    await link("human").press("Meta+a");
    assert.deepEqual(
      await fixtureState(() => globalThis.__rowInteractions.selectionWrites.at(-1)),
      ["human", "active", "callback", "error", "pinned"],
    );
    await page.evaluate(() => globalThis.__rowInteractions.unmount());
    await page.waitForFunction(
      () => globalThis.__rowInteractions.selectionWrites.at(-1)?.length === 0,
    );
    await page.evaluate(() => globalThis.__rowInteractions.render());
    await folder.waitFor();
    checks.push(
      "the selection reaches Omnyo in display order, skips group rows, adopts Omnyo's clear and empties on unmount",
    );

    await patchThread("human", {
      originPluginId: "automations",
      experimental_work: work("needs-you", {
        requiredInput: [{ id: "q", kind: "question", label: "Choose scope" }],
        activity: [{ id: "turn", kind: "turn", label: "Working", phase: "running" }],
      }),
    });
    await row("human").locator(".ct-row-title").dblclick();
    await input.waitFor();
    await input.fill("Pending check");
    await input.press("Enter");
    await row("human").locator(".ct-row-title", { hasText: "Pending check" }).waitFor();
    checks.push("A grouped automation with a pending question can be renamed");

    await folder.click({ button: "right" });
    await page.locator('[data-group-action="ungroup"]').click();
    await folder.waitFor({ state: "detached" });
    assert.deepEqual(await fixtureState(() => globalThis.__rowInteractions.groupCalls), [
      ["rename", "g-release", "Shipping"],
      ["ungroup", "g-release"],
    ]);
    assert.deepEqual((await listOrder()).slice(0, 5), [
      "section:Needs you",
      "human",
      "error",
      "section:Working",
      "active",
    ]);
    checks.push("Ungroup asks Omnyo to remove the group and its chats return to their sections");

    await finishRun({ digest: true });
  }

  if (projectAttentionOnly) {
    await setScope(null);
    const project = page.locator('[data-project-id="row-fixture-project"]');
    const toggle = project.locator(".ct-project-button");
    await toggle.waitFor();
    assert.equal(await project.locator(".ct-count").textContent(), "5 chats");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    const blocked = project.getByRole("button", { name: "Show 1 blocked chats" });
    await blocked.focus();
    await blocked.press("Enter");
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await row("error").waitFor({ state: "visible" });

    if (process.env.OMNYO_TEST_SCREENSHOT)
      await page.screenshot({ path: process.env.OMNYO_TEST_SCREENSHOT });
    await finishRun({
      reportedChecks: [
        "Project attention badge names its count and reveals the represented blocked chat with keyboard input",
        "Project total labels top-level chats",
      ],
      digest: true,
    });
  }

  if (!headerOnly) {
    const working = page.locator('.ct-section[data-section="run"][aria-expanded="false"]');

    if (await working.count()) await working.click();
  }

  if (!headerOnly) await row("active").waitFor({ state: "visible" });

  const checkArchiveMotion = async () => {
    await page.mouse.move(1000, 600);
    await setScope({ kind: "project", projectId: "row-fixture-project" }, null);
    await row("human").waitFor();
    await setActive("active");
    await page.waitForTimeout(300);
    await setActive("human");
    await page.locator(".ct-highlight").waitFor();

    const travel = await page.evaluate(() => {
      const layer = document.querySelector(".ct-highlight");
      const animation = layer.getAnimations()[0];
      animation.currentTime = 0;
      const y = layer.getBoundingClientRect().top;
      animation.currentTime = 90;

      return Math.abs(y - layer.getBoundingClientRect().top);
    });

    assert.ok(travel > 1, "The selection travels between chat positions");
    checks.push("selection moves between chats");

    await page.waitForTimeout(300);

    const archived = await page.evaluate(async () => {
      const fixture = globalThis.__rowInteractions;
      const layers = () => document.querySelectorAll(".ct-highlight, .ct-departure").length;

      const order = Array.from(document.querySelectorAll("[data-sidebar-thread-id]")).map(
        (row) => row.dataset.sidebarThreadId,
      );

      const next = order[order.indexOf("human") + 1];

      const top = () =>
        document.querySelector(`[data-sidebar-thread-id="${next}"]`).getBoundingClientRect().top;

      const before = top();
      fixture.patch("human", { isArchived: true, archivedAt: 9 });
      fixture.active = next;
      fixture.render();
      await new Promise(requestAnimationFrame);

      const early = top();
      const started = layers();
      const highlight = document.querySelector(".ct-highlight");
      const exit = document.querySelector(".ct-departure");
      const animation = highlight?.getAnimations()[0];
      const timing = animation?.effect.getTiming();

      const inert = [highlight, exit].every(
        (layer) => layer?.ariaHidden === "true" && getComputedStyle(layer).pointerEvents === "none",
      );

      const frames = animation?.effect.getKeyframes().map((frame) => frame.transform);
      const gone = document.querySelector('[data-sidebar-thread-id="human"]') === null;
      await new Promise((done) => setTimeout(done, 300));

      return {
        before,
        early,
        final: top(),
        started,
        gone,
        inert,
        frames,
        duration: timing?.duration,
        remaining: layers(),
      };
    });

    assert.equal(archived.gone, true, "An archived row leaves the list on the next frame");
    assert.deepEqual(
      [archived.started, archived.remaining],
      [2, 0],
      "Both decorative layers clear after the archive",
    );
    assert.ok(
      Math.abs(archived.early - archived.final) < 1 &&
        Math.abs(archived.final - archived.before) > 8,
      "The next row takes the archived row's place on the next frame",
    );
    assert.ok(archived.inert);
    assert.ok(archived.duration >= 150 && archived.duration <= 200);
    assert.ok(new Set(archived.frames).size >= 2);
    checks.push("archive hands off immediately while selection and title animate");

    const restored = await page.evaluate(async () => {
      globalThis.__rowInteractions.patch("human", { isArchived: false, archivedAt: null });
      await new Promise(requestAnimationFrame);
      const item = document.querySelector('[data-sidebar-thread-id="human"]').closest(".ct-item");

      return {
        opacity: Number(getComputedStyle(item).opacity),
        animations: item
          .getAnimations({ subtree: true })
          .filter(
            (animation) => animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
          ).length,
      };
    });

    assert.equal(restored.opacity, 1, "A restored row is fully visible on the next frame");
    assert.equal(restored.animations, 0, "A restored row appears without an entrance animation");
    checks.push("restored rows appear at once");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await setActive("human");
    await frame();
    assert.equal(await page.locator(".ct-highlight, .ct-departure").count(), 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await setActive("active");
    await page.waitForTimeout(300);
  };

  if (process.argv.includes("--archive-motion-only")) {
    await checkArchiveMotion();
    await finishRun({ digest: true });
  }

  if (descriptionAlignmentOnly) {
    await patchThread("human", { experimental_agentLaunched: true });
    await setScope({ kind: "inbox" });
    await supplyInbox(fixtureInbox());

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await frame();

      const offsets = await page.locator(".ctf-row-main + .ctf-row-detail").evaluateAll((details) =>
        details
          .filter((detail) => detail.getClientRects().length)
          .map((detail) => {
            const title = detail.previousElementSibling
              .querySelector(".ctf-title")
              .getBoundingClientRect();

            const text = detail.querySelector(".ctf-row-detail-text") ?? detail;
            const range = document.createRange();
            range.selectNodeContents(text);
            const box = range.getBoundingClientRect();

            return {
              x: Math.abs(title.left - box.left),
              gap: detail.getBoundingClientRect().top - title.bottom,
              kind: detail.className,
            };
          }),
      );

      assert.ok(offsets.length > 0, "The fixture must render Inbox descriptions");
      assert.ok(
        offsets.every((offset) => offset.x < 1 && offset.gap >= 0 && offset.gap <= 2),
        `${width}px Inbox descriptions align with titles: ${JSON.stringify(offsets)}`,
      );
    }

    await finishRun({
      reportedChecks: ["Inbox descriptions align within 2px below titles at desktop and 390px"],
    });
  }

  if (process.argv.includes("--retry-all-only")) {
    const assertRetry = async (heading, expected) => {
      const button = heading.getByRole("button", {
        name: `Retry (${expected.length})`,
        exact: true,
      });

      await button.waitFor();
      assert.equal(await heading.locator(".ct-count, .ctf-heading-count").count(), 0);
      assert.equal(await page.getByRole("button", { name: /^Retry \(\d+\)$/ }).count(), 1);
      const toggle = heading.locator("[aria-expanded]");
      const actionBox = await button.boundingBox();
      const toggleBox = await toggle.boundingBox();
      assert.ok(toggleBox.x + toggleBox.width <= actionBox.x);
      assert.ok(actionBox.x + actionBox.width <= page.viewportSize().width);
      const expanded = await toggle.getAttribute("aria-expanded");
      await button.click();
      assert.deepEqual(
        await page.evaluate(() => globalThis.__rowInteractions.retries.splice(0)),
        expected.map((threadId) => ({ threadId, now: true })),
      );
      assert.equal(await toggle.getAttribute("aria-expanded"), expanded);
      assert.equal(await activeId(), "active");
    };

    await patchThread("error", { experimental_work: work("failed") });
    const project = page.locator('.ct-section-row[data-section="failed"]');
    await assertRetry(project, ["error"]);
    await page.evaluate((failedWork) => {
      const fixture = globalThis.__rowInteractions;

      fixture.setGroups([{ id: "group", projectId: "row-fixture-project", name: "Mixed" }]);
      fixture.patch("error", { experimental_groupId: "group", experimental_work: failedWork });
      fixture.patch("active", { experimental_groupId: "group" });
    }, work("failed"));
    await project.locator(".ct-section").click();
    await assertRetry(project, ["error"]);
    checks.push("Project retry works expanded and folded and skips healthy folder members");

    await setScope({ kind: "inbox" }, "active");

    const failed = (id, target) =>
      inboxEntry(id, {
        state: "failed",
        card: card(
          { kind: "archive" },
          { kind: "problem", failure: { threadId: target, label: "Upload failed" } },
        ),
      });

    await supplyInbox(
      fixtureInbox({
        inbox: [
          {
            ...failed("error", "child"),
            incident: {
              key: "shared",
              label: "Provider unavailable",
              resetAt: null,
              members: ["error", "extra-0"].map((threadId, index) => ({
                threadId,
                title: threadId,
                latch: threadId,
                since: 100 + index,
                primary: { kind: "resume", targetThreadId: threadId, targetTitle: null },
                causes: [],
                failure: {
                  threadId: index ? threadId : "child",
                  reason: "Upload failed",
                  queuedCount: 0,
                  scheduledCount: 0,
                },
              })),
            },
          },
          failed("pinned", "pinned"),
          needsYou("human", "Question"),
        ],
      }),
    );
    const inbox = page.locator('[data-group-heading="failed"]');
    await page.locator('[data-feed-row="error"] [data-dot="failed"]').waitFor();
    assert.equal(
      await page.locator('[data-feed-row="error"] [data-need-action="retry"]').count(),
      0,
      "A grouped incident must not silently retry just its first member",
    );
    await inbox.locator(".ctf-shelf-toggle").click();
    await assertRetry(inbox, ["child", "extra-0", "pinned"]);
    checks.push("Folded Inbox retries only failed targets, including the failing child");
    await page.setViewportSize({ width: 390, height: 800 });
    await inbox.locator(".ctf-shelf-toggle").click();
    await page.evaluate(() => {
      globalThis.__rowInteractions.blockRetry = "child";
    });
    await assertRetry(inbox, ["child", "extra-0", "pinned"]);
    await page.getByRole("alert").filter({ hasText: "Could not retry 1 of 3 chats" }).waitFor();
    checks.push(
      "Expanded Inbox keeps Retry (N) reachable at phone width and shows partial failures",
    );
    await finishRun({ digest: true });
  }

  if (needsYouOnly) {
    const waitingIds = ["extra-0", "extra-1", "extra-2", "extra-3", "human", "pinned"];

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;

      fixture.questions = [
        {
          id: "q-database",
          threadId: "extra-0",
          state: "open",
          revision: 1,
          createdAt: 1,
          answer: null,
          question: {
            prompt:
              "Which database should the app use to store the project settings and shared notes?",
            multiSelect: false,
            allowFreeText: true,
            additiveNotes: true,
            options: [
              { value: "sqlite", label: "SQLite", description: null, recommended: true },
              { value: "postgres", label: "Postgres", description: null, recommended: false },
            ],
          },
        },
      ];
      fixture.append(4);
      fixture.patch("extra-0", {
        title: "Pick a database",
        displayTitle: "Pick a database",
        experimental_attention: { requiredCount: 1, optionalCount: 0 },
      });
    });
    await setScope({ kind: "inbox" }, "active");

    const asking = needsYou("extra-0", "Pick a database");

    await supplyInbox(
      inboxSnapshot({
        inbox: [
          { ...asking, card: question("q-database") },
          ...waitingIds.slice(1).map((id) => needsYou(id, `Waiting ${id}`)),
        ],
        running: [inboxEntry("active", { title: "Active chat", view: "running", card: null })],
        waiting: [],
      }),
    );

    const rows = page.locator("[data-needs-you]");
    const shown = () => rows.evaluateAll((all) => all.map((one) => one.dataset.feedRow));
    const count = page.locator('[data-feed-group="need"] .ctf-heading-count');

    await rows.first().waitFor();
    assert.equal(await page.locator("[data-deck-next], [data-need-view], .ct-stack").count(), 0);
    assert.deepEqual(await shown(), waitingIds);
    assert.equal(await count.textContent(), "6");
    assert.equal(await count.getAttribute("data-tone"), "attention");
    assert.equal(await page.locator("[data-need-more]").count(), 0);
    checks.push("all six waiting chats appear immediately");

    const questionRow = page.locator('[data-feed-row="extra-0"]');
    const questionLink = questionRow.locator('[data-sidebar-thread-id="extra-0"]');

    await questionRow.locator(".ctf-row-main").hover();
    assert.equal(await rows.locator('[data-need-action="reply"]').count(), 0);
    assert.equal(await questionRow.locator("[data-need-action]").count(), 0);
    await questionLink.click();
    await page.waitForFunction(() => globalThis.__rowInteractions.active === "extra-0");
    assert.equal(await activeId(), "extra-0");
    await questionLink.focus();
    await page.keyboard.press("1");
    await frame();
    assert.equal(await questionRow.getByRole("textbox").count(), 0);
    assert.equal(await questionRow.getByRole("button", { name: "SQLite" }).count(), 0);
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.answers), []);
    checks.push("Needs you rows omit inline Answer and Reply controls and open the chat cleanly");

    for (const id of ["extra-1", "extra-2", "extra-3", "human"]) {
      await page.keyboard.press("j");
      await page.waitForFunction(
        (next) => document.activeElement?.dataset.sidebarThreadId === next,
        id,
      );
    }

    await page.locator('[data-needs-you][data-feed-row="human"]').waitFor();
    assert.deepEqual(await shown(), waitingIds);
    checks.push("J reaches waiting chats beyond the fourth row");

    await setScope({ kind: "project", projectId: "row-fixture-project" }, "active");
    await page.locator(".ct-list").waitFor();

    const projectRows = page.locator(".ct-row[data-needs-you]");
    await patchThread("error", { experimental_work: work("failed") });
    await page.locator('.ct-row[data-failed-row] [data-sidebar-thread-id="error"]').waitFor();

    for (const id of waitingIds)
      await patchThread(id, {
        status: "idle",
        runtimeStatus: "idle",
        isPinned: false,
        hasPendingInteraction: true,
        indicator: "waiting-for-input",
      });
    await frame();

    const projectIds = () =>
      projectRows.evaluateAll((all) =>
        all.map(
          (one) => one.querySelector("[data-sidebar-thread-id]")?.dataset.sidebarThreadId ?? null,
        ),
      );

    const waiting = await projectIds();

    assert.deepEqual([...waiting].sort(), [...waitingIds].sort());
    assert.equal(await projectRows.locator("[data-need-action]").count(), 0);
    const last = waiting.at(-1);

    await setActive(last);
    await patchThread("active", {
      status: "idle",
      runtimeStatus: "idle",
      hasPendingInteraction: true,
      indicator: "waiting-for-input",
    });
    await patchThread("callback", {
      status: "idle",
      runtimeStatus: "idle",
      hasPendingInteraction: true,
      indicator: "waiting-for-input",
    });
    await frame();
    assert.ok((await projectIds()).includes(last), "new arrivals never fold the open chat away");
    checks.push("a project list keeps the open chat in view when more chats start waiting");
    await finishRun({ digest: true });
  }

  if (summariesOnly) {
    const prompt = "May I correct the alerts release filter? The change affects live alerts.";
    await patchThread("human", { indicatorLabel: prompt });

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await frame();
      const need = row("human");
      assert.equal(
        await need.locator(".ct-row-summary").textContent(),
        "Correct the alerts release filter?",
      );
      assert.equal(await need.locator(".ct-row-link").getAttribute("aria-description"), prompt);
      const open = row("pinned");
      assert.equal(await open.locator(".ct-row-title").textContent(), "Pinned chat");
      assert.equal(await open.locator(".ct-row-summary").textContent(), "Recorded work");
      assert.equal(
        await row("active").locator(".ct-row-summary").count(),
        0,
        "a running chat shows only its title",
      );

      const geometry = await open.evaluate((element) => {
        const title = element.querySelector(".ct-row-title").getBoundingClientRect();
        const summary = element.querySelector(".ct-row-summary").getBoundingClientRect();

        return {
          below: summary.top >= title.bottom,
          contained: summary.right <= element.getBoundingClientRect().right,
        };
      });

      assert.deepEqual(geometry, { below: true, contained: true });
      assert.equal(
        await page.locator(".ct-sticky .ct-row-summary, .ctf-kid .ct-row-summary").count(),
        0,
      );
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await frame();

    const draftRail = row("pinned").locator(".ct-rail");
    assert.ok(
      await draftRail.evaluate((rail) => rail.getBoundingClientRect().width >= 56),
      "a draft reserves menu space at rest",
    );
    await patchThread("callback", { status: "idle", indicator: null, runtimeStatus: "idle" });
    await row("callback").locator(".ct-row-summary").waitFor();

    const summaryStyle = () =>
      row("callback")
        .locator(".ct-row-summary")
        .evaluate((element) => {
          const style = getComputedStyle(element);

          return {
            maskImage: style.maskImage,
            textOverflow: style.textOverflow,
            paddingInlineEnd: parseFloat(style.paddingInlineEnd),
          };
        });

    const restingSummary = await summaryStyle();
    await row("callback").hover();
    await frame();
    const hoverSummary = await summaryStyle();
    assert.equal(restingSummary.maskImage, "none", "resting summary avoids GPU mask layers");
    assert.equal(hoverSummary.maskImage, "none", "hovered summary avoids GPU mask layers");
    assert.equal(hoverSummary.textOverflow, "ellipsis");
    assert.ok(
      hoverSummary.paddingInlineEnd === restingSummary.paddingInlineEnd,
      "hover keeps the summary inset still",
    );
    await page.mouse.move(1100, 720);

    await patchThread("pinned", {
      status: "idle",
      runtimeStatus: "idle",
      isPinned: false,
      experimental_shelvedAt: 10,
      experimental_shelfSortKey: "a1",
    });
    const shelf = page.locator('.ct-section[data-section="shelf"]');

    if ((await shelf.getAttribute("aria-expanded")) === "false") await shelf.click();
    const shelved = page.locator('[data-shelf-row="pinned"]');
    await shelved.waitFor({ timeout: 3000 });
    assert.equal(await shelved.locator(".ct-row-title").textContent(), "Pinned chat");
    assert.equal(
      await shelved.locator(".ct-row-summary").count(),
      0,
      "Shelf rows show only titles",
    );
    await patchThread("pinned", {
      isPinned: true,
      experimental_shelvedAt: null,
      experimental_shelfSortKey: null,
    });
    await row("pinned").waitFor({ timeout: 3000 });

    await patchThread("pinned", {
      experimental_subtitle: "Pinned chat",
      experimental_work: null,
    });
    await frame();
    assert.equal(await row("pinned").locator(".ct-row-summary").count(), 0);
    await patchThread("pinned", {
      experimental_work: work("ready-to-archive"),
      experimental_subtitle: "Earlier result",
    });
    await frame();
    assert.equal(await row("pinned").locator(".ct-row-summary").count(), 0);
    assert.match(
      await row("pinned").locator(".ct-row-link").getAttribute("aria-description"),
      /Ready to archive/,
    );
    await finishRun({
      reportedChecks: [
        "desktop and narrow sidebar show title and current summary on separate lines",
        "a running chat shows only its title",
        "draft and standard rows reserve space for the menu",
        "Shelf rows show only titles",
        "Needs you shows a short question and keeps the full accessible description",
        "Ready to archive and missing summaries leave no second line",
        "compact rows do not inherit summary markup",
      ],
      digest: true,
    });
  }

  if (waitingOnly) {
    const capacity = "Waiting for RAM pressure to drop and free disk space to exceed 3%";

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.scope = { kind: "inbox" };
      fixture.append(1);
      fixture.patch("extra-0", {
        parentThreadId: "callback",
        status: "active",
        activity: { experimental_subagents: 2 },
      });
      fixture.render();
    });
    await supplyInbox(
      fixtureInbox({
        waiting: [
          inboxWaiting("callback", { group: "comes-back", reason: capacity }),
          inboxWaiting("pinned", { group: "on-you", waitId: "wait-2" }),
        ],
        inbox: [needsYou("human", "Needs input"), inboxEntry("error", { title: "Failed chat" })],
      }),
    );
    const waiting = page.locator('[data-feed-section="waiting"]');
    const toggle = waiting.getByRole("button", { name: /Waiting/ });
    assert.deepEqual(
      await page
        .locator("[data-feed-section]")
        .evaluateAll((items) => items.map((item) => item.dataset.feedSection)),
      ["inbox", "run", "finished", "waiting"],
      "Groups with chats show in order and the empty Ready to archive and Shelf stay out",
    );
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(await waiting.locator('[data-feed-row="callback"]').count(), 0);
    assert.equal(await toggle.locator(".ctf-wait-whisper").textContent(), "watching");

    if (process.argv.includes("--touch")) {
      await page.evaluate(() => {
        const fixture = globalThis.__rowInteractions;
        fixture.compact = true;
        fixture.render();
      });
      await supplyInbox(
        fixtureInbox({
          running: [
            inboxEntry("active", {
              title: "Active chat",
              view: "running",
              card: null,
              running: { label: "Editing files", progress: { done: 3, total: 4 } },
            }),
          ],
          waiting: [
            inboxWaiting("callback", { group: "comes-back" }),
            inboxWaiting("pinned", { group: "on-you", waitId: "wait-2" }),
          ],
          inbox: [needsYou("human", "Needs input"), inboxEntry("error", { title: "Failed chat" })],
        }),
      );
      await page.locator('[data-feed-row="active"] .ctf-progress').waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      await toggle.click();
      await waiting.locator('[data-feed-row="callback"]').waitFor();
      assert.equal(await page.locator(".ctf-peek-button").count(), 0);
      assert.equal(await page.locator(".ctf-peek-ring").count(), 0);
      assert.equal(await page.locator("[data-peek]").count(), 0);
      assert.equal(await page.locator("[data-wait-peek]").count(), 0);
      assert.equal(await page.locator('[data-feed-row="active"] .ctf-orbit').count(), 1);
      assert.equal(await page.locator('[data-feed-row="active"] .ctf-progress').count(), 1);
      assert.equal(await page.locator('[data-feed-row="active"] .cg-row-menu').count(), 1);
      const compactWait = waiting.locator('[data-feed-row="callback"]');
      const parent = compactWait.locator(":scope > .ctf-row-surface > .ctf-row-main");

      assert.equal(await parent.locator(".cg-row-menu").count(), 1);

      for (const child of await compactWait.locator(".ctf-kid-row").all())
        assert.equal(await child.locator(":scope > .ct-rail .cg-row-menu").count(), 1);
      await parent.locator(".ctf-title").tap();
      assert.equal(await activeId(), "callback");
      await parent.getByRole("button", { name: "Wait details for callback" }).tap();
      await compactWait.locator("[data-wait-peek]").waitFor();
      await finishRun({
        reportedChecks: ["Compact waiting rows open on tap and show details separately"],
        digest: true,
      });
    }

    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await waiting.locator('[data-feed-row="callback"]').waitFor();

    const title = page.locator('[data-feed-row="human"] .ctf-title').first();
    await patchThread("human", { originPluginId: "automations" });
    await frame();
    assert.equal(await page.locator('[data-feed-row="human"] .ct-agent-badge').count(), 0);
    await title.dblclick();
    await input.waitFor();
    assert.equal(await input.inputValue(), "Needs input");
    await input.fill("Question pending");
    await input.press("Enter");
    await title.filter({ hasText: "Question pending" }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.__rowInteractions.answers.length), 0);
    await title.dblclick();
    assert.equal(await input.inputValue(), "Question pending");
    await input.press("Escape");
    await patchThread("human", { originPluginId: null });
    const surface = page.locator('[data-feed-row="human"] > .ctf-row-surface').first();
    await surface.dispatchEvent("dblclick", { bubbles: true });
    assert.equal(await page.locator("[data-sidebar-rename-editor]").count(), 0);
    checks.push("Needs you allows title rename and protects the card body");
    await title.evaluate((node) => {
      node.click();
      const comment = document.createElement("textarea");
      comment.id = "fixture-comment";
      document.body.append(comment);
      comment.focus();
    });
    await frame();
    await page.keyboard.type("keep this comment");
    assert.equal(await page.locator("#fixture-comment").inputValue(), "keep this comment");
    assert.equal(await page.evaluate(() => globalThis.__rowInteractions.active), "human");
    await page.locator("#fixture-comment").evaluate((node) => node.remove());
    assert.deepEqual(await waiting.locator(".ctf-group").allTextContents(), [
      "On you",
      "When something happens",
    ]);
    assert.equal(await waiting.locator(".ctf-timeline").count(), 0);
    assert.deepEqual(await waiting.locator(".ctf-title").allInnerTexts(), [
      "Deploy result",
      capacity,
    ]);
    assert.deepEqual(await waiting.locator(".ctf-row-detail-text").allTextContents(), [
      "pinned",
      "callback",
    ]);

    const left = (id) =>
      page
        .locator(`[data-feed-row="${id}"] .ctf-title`)
        .first()
        .evaluate((node) => node.getBoundingClientRect().left);

    assert.equal(
      Math.round(await left("callback")),
      Math.round(await left("human")),
      "Waiting rows share the Inbox title column",
    );

    for (const section of ["finished", "waiting"]) {
      const row = page.locator(`[data-feed-section="${section}"] .ctf-row-main .ctf-title`).first();
      await row.hover();
      await assert.rejects(
        page.locator("[data-peek]").waitFor({ state: "attached", timeout: 700 }),
        { name: "TimeoutError" },
        `Hovering a ${section} chat must not open details`,
      );
    }

    await page.mouse.move(1200, 700);

    await setActive("human");
    const callbackRow = waiting.locator('[data-feed-row="callback"]');
    const details = (id) => waiting.getByRole("button", { name: `Wait details for ${id}` });

    const openDetails = async (id) => {
      await waiting
        .locator('[data-feed-row="' + id + '"] .ctf-title')
        .first()
        .hover();
      await details(id).click();
    };

    await callbackRow.locator(".ctf-title").click();
    assert.equal(await activeId(), "callback", "click opens the waiting chat directly");
    assert.equal(await waiting.locator("[data-wait-peek]").count(), 0);
    await setActive("human");
    await callbackRow.locator(".ctf-row-detail-text").click();
    assert.equal(await activeId(), "callback", "the second line opens the same chat");
    await setActive("human");
    await callbackRow.locator(".ctf-row-link").press("Enter");
    assert.equal(await activeId(), "callback", "Enter opens the waiting chat directly");
    await setActive("human");
    await openDetails("callback");
    assert.equal(await details("callback").getAttribute("aria-expanded"), "true");
    assert.equal(await activeId(), "human", "showing details leaves the chat alone");
    assert.equal(await callbackRow.locator(".ctf-wait-peek-detail").textContent(), capacity);
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.inboxActions), []);
    await waiting
      .locator('[data-wait-peek="callback"]')
      .getByRole("button", { name: "Stop waiting", exact: true })
      .waitFor();
    await waiting
      .locator('[data-wait-peek="callback"]')
      .getByRole("button", { name: "Open chat", exact: true })
      .click();
    await page.waitForFunction(() => globalThis.__rowInteractions.active === "callback");

    await setActive("human");
    await openDetails("pinned");
    const pinnedPeek = waiting.locator('[data-wait-peek="pinned"]');
    await pinnedPeek.waitFor();
    assert.equal(await activeId(), "human");
    await page.keyboard.press("Escape");
    await pinnedPeek.waitFor({ state: "detached" });

    await openDetails("pinned");
    await pinnedPeek.getByRole("button", { name: "It happened", exact: true }).click();
    await page.waitForFunction(() => globalThis.__rowInteractions.inboxActions.length > 0);
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.inboxActions.at(-1)), {
      action: "happened",
      threadId: "pinned",
      waitId: "wait-2",
      note: null,
    });

    await openDetails("callback");
    await waiting
      .locator('[data-wait-peek="callback"]')
      .getByRole("button", { name: "Stop waiting", exact: true })
      .click();
    await page.waitForFunction(() => globalThis.__rowInteractions.inboxActions.length > 1);
    assert.deepEqual(await page.evaluate(() => globalThis.__rowInteractions.inboxActions.at(-1)), {
      action: "cancel-wait",
      threadId: "callback",
      waitId: "wait-1",
    });

    const parent = waiting.locator('[data-feed-row="callback"] > .ctf-row-surface > .ctf-row-main');
    const kids = parent.locator(".ct-kids");

    await page.mouse.move(1100, 720);
    await page.locator("#row-fixture-outside").focus();

    if ((await kids.getAttribute("aria-expanded")) === "true") {
      await parent.hover();
      await kids.click();
      await page.mouse.move(1100, 720);
      await page.locator("#row-fixture-outside").focus();
    }

    assert.equal(
      await kids.evaluate((node) => getComputedStyle(node).opacity),
      "1",
      "The leading disclosure stays visible at rest",
    );
    await page.keyboard.press("Tab");
    await kids.focus();
    assert.equal(await kids.evaluate((node) => getComputedStyle(node).opacity), "1");
    await parent.hover();
    await kids.click();
    assert.equal(await kids.getAttribute("aria-expanded"), "true");
    const child = waiting.locator('.ctf-kid-row:has([data-sidebar-thread-id="extra-0"])');
    await child.hover();
    await child.locator(".ct-dot-count").waitFor();
    await kids.focus();
    assert.ok(await kids.isVisible(), "focused subchat controls stay visible");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(await waiting.locator('[data-feed-row="callback"]').count(), 0);
    assert.equal(
      await waiting.locator('[data-feed-row="pinned"]').count(),
      0,
      "folding Waiting hides every waiting chat, including those waiting on the owner",
    );
    assert.match(
      (await toggle.getAttribute("aria-label")) ?? "",
      /^Waiting, 2 chats, watching$/u,
      "a folded Waiting bar still counts every waiting chat and shows its whisper",
    );

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;

      for (const id of ["human", "error"]) fixture.patch(id, { isArchived: true });
    });

    const checking = (id, hours) =>
      inboxWaiting(id, {
        kind: "check",
        checkAt: Date.now() + hours * 3600000,
        reason: "Deploy result",
      });

    await supplyInbox(inboxSnapshot({ waiting: [checking("callback", 22)] }));
    await page.locator('[data-feed-section="inbox"]').waitFor({ state: "detached" });
    await page.locator("[data-inbox-empty]").waitFor();
    assert.match(
      (await page.locator("[data-inbox-empty]").textContent()) ?? "",
      /Nothing needs you.*1 chat is on autopilot/u,
    );
    assert.equal(await page.locator('[data-feed-group="open"]').count(), 0);
    assert.equal(await waiting.locator(".ctf-wait-whisper").textContent(), "next in 22h");
    await toggle.click();
    await waiting.locator('[data-feed-row="callback"]').waitFor();
    assert.equal(await waiting.locator(".ctf-group").count(), 0);
    assert.equal(await waiting.locator(".ctf-title").first().innerText(), "Deploy result");
    assert.equal(await waiting.locator(".ctf-wait-time").textContent(), "in 22h");

    const widthCheck = await waiting.evaluate((section) => {
      const feed = section.closest("[data-feed]");
      const width = feed.style.width;
      feed.style.width = "260px";
      const title = section.querySelector(".ctf-title").getBoundingClientRect();
      const clock = section.querySelector(".ctf-wait-time").getBoundingClientRect();
      const detail = section.querySelector(".ctf-row-detail-text").getBoundingClientRect();
      const right = feed.getBoundingClientRect().right;
      feed.style.width = width;

      return title.left === detail.left && title.right <= clock.left && clock.right <= right;
    });

    assert.ok(widthCheck, "The countdown clears the title at a 260px sidebar width");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.equal(await waiting.locator("[data-feed-row]").count(), 0);
    await toggle.press("Enter");
    await waiting.locator('[data-feed-row="callback"]').waitFor();
    await patchThread("pinned", { isPinned: false });
    await supplyInbox(
      inboxSnapshot({ waiting: [checking("callback", 22), checking("pinned", 2)] }),
    );
    await page.mouse.move(1100, 720);
    await page.waitForFunction(
      () => document.querySelector(".ctf-wait-time")?.textContent === "in 2h",
    );
    assert.equal(await waiting.locator(".ctf-wait-whisper").textContent(), "next in 2h");
    assert.equal(await waiting.locator(".ctf-group").count(), 0);
    assert.deepEqual(await waiting.locator(".ctf-wait-time").allTextContents(), [
      "in 2h",
      "in 22h",
    ]);
    assert.deepEqual(await waiting.locator(".ctf-title").allInnerTexts(), [
      "Deploy result",
      "Deploy result",
    ]);

    await page.evaluate(() => {
      globalThis.__rowInteractions.patch("callback", {
        hasPendingInteraction: true,
        indicator: "waiting-for-input",
      });
    });
    await supplyInbox(
      fixtureInbox({ inbox: [needsYou("callback", "Callback chat")], running: [], waiting: [] }),
    );
    await page
      .locator('[data-feed-section="inbox"] [data-feed-row="callback"]')
      .waitFor({ timeout: 5000 });
    assert.equal(await waiting.locator("[data-feed-row]").count(), 0);
    checks.push(
      "Waiting opens directly by click and Enter, with separate details and explicit wait actions",
    );

    await patchThread("callback", {
      status: "idle",
      hasPendingInteraction: false,
      indicator: "callback-waiting",
    });
    await patchThread("extra-0", { isArchived: true });
    await supplyInbox(fixtureInbox());
    await setScope({ kind: "project", projectId: "row-fixture-project" }, "active");
    const projectToggle = page.locator('.ct-section[data-section="waiting"]');

    if ((await projectToggle.getAttribute("aria-expanded")) === "false")
      await projectToggle.click();
    const projectWait = row("callback");
    await projectWait.locator(".ct-row-title").click();
    assert.equal(await activeId(), "callback");
    await setActive("active");
    await projectWait.hover();
    await projectWait.getByRole("button", { name: /Wait details for/ }).click();
    await projectWait.locator("[data-wait-peek]").waitFor();
    assert.equal(await activeId(), "active");
    checks.push("Project waiting rows open directly and keep details separate");

    if (process.env.OMNYO_TEST_SCREENSHOT)
      await page.screenshot({ path: process.env.OMNYO_TEST_SCREENSHOT });
    await finishRun();
  }

  if (process.argv.includes("--run-context-only")) {
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      document.documentElement.dataset.chatContext = "false";
      document.documentElement.dataset.chatStep = "true";
      document.querySelector('main[data-omnyo-plugin="chat-topics"]').style.width = "280px";
      fixture.patch("active", {
        providerId: "codex",
        host: { id: "local", name: "Mac Pro" },
        environment: { branchName: "main" },
      });
      fixture.render();
    });
    const project = page.locator('[data-sidebar-thread-id="active"]');
    const context = project.locator(".ct-run-context");

    const setDetail = (detail) =>
      page.evaluate((value) => (document.documentElement.dataset.interfaceDetail = value), detail);

    const checkMinimalist = async (row, machine, platform) => {
      await setDetail("minimalist");
      await page.evaluate(() => (document.documentElement.dataset.chatContext = "true"));
      assert.equal(await row.locator(".ct-run-context").isVisible(), true);
      await page.evaluate(() => (document.documentElement.dataset.chatContext = "false"));
      assert.equal(await row.locator(".ct-run-context").isVisible(), false);
      const icon = row.locator(".ct-remote-machine:visible");
      assert.equal(await icon.count(), machine ? 1 : 0);

      if (machine) {
        const label = row.getByRole("img", { name: machine, exact: true });
        assert.equal(await label.getAttribute("title"), machine);

        const selector = platform
          ? `svg[data-platform="${platform}"] path`
          : '[data-icon="Laptop"]';

        assert.equal(await icon.locator(selector).count(), 1);
        assert.equal(
          await label.innerText(),
          "",
          "The accessible machine name does not consume title space",
        );
      }

      await page.evaluate(() => (document.documentElement.dataset.chatContext = "true"));
      await setDetail("detailed");
      assert.equal(await icon.count(), 0);
    };

    await context.waitFor({ state: "attached" });
    assert.equal(await context.isVisible(), false);
    await page.evaluate(() => (document.documentElement.dataset.chatContext = "true"));
    await checkMinimalist(project, null);
    await context.waitFor();
    assert.equal(await context.getAttribute("title"), "Codex · main");
    const logo = context.locator('[data-provider="agent/codex"]');
    assert.equal(await logo.getAttribute("data-logo"), "/codex.svg");
    const git = context.locator('[data-icon="GitBranch"]');
    const left = () => Promise.all([logo, git].map((icon) => icon.evaluate((el) => el.offsetLeft)));
    const local = await left();
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.localHostId = "local";
      fixture.render();
    });
    await patchThread("active", { host: { id: "local", name: "Renamed Mac", platform: "darwin" } });
    assert.equal(await context.getAttribute("title"), "Codex · main");
    await checkMinimalist(project, null);
    await patchThread("active", { host: null });
    await checkMinimalist(project, null);
    await patchThread("active", { host: { id: "remote", name: "Build Mac" } });
    await context.getByText("Build Mac", { exact: true }).waitFor();
    await checkMinimalist(project, "Build Mac");

    for (const [platform, os] of [
      ["linux", "Linux"],
      ["win32", "Windows"],
      ["wsl", "WSL"],
      ["darwin", "macOS"],
    ]) {
      await patchThread("active", { host: { id: "remote", name: "Build Mac", platform } });
      await checkMinimalist(project, `Build Mac · ${os}`, platform);
    }

    assert.equal(await context.getAttribute("title"), "Codex · main · Build Mac");
    assert.deepEqual(await left(), local);
    assert.deepEqual(await context.locator(":scope > span").allTextContents(), [
      "Codex",
      "main",
      "Build Mac",
    ]);
    await setScope({ kind: "inbox" });
    await supplyInbox(
      fixtureInbox({
        running: [
          inboxEntry("active", {
            title: "Active chat",
            view: "running",
            card: null,
            running: { label: "Checking the available projects", progress: { done: 2, total: 5 } },
          }),
        ],
      }),
    );
    await expandRunning();
    const inbox = page.locator('[data-feed-row="active"] .ct-run-context');
    await inbox.waitFor();
    assert.equal(await inbox.getAttribute("title"), "Codex · main · Build Mac");
    const surface = page.locator('[data-feed-row="active"] > .ctf-row-surface');
    const step = surface.locator(":scope > [data-run-step]");

    for (const width of [200, 280, 360]) {
      await page.locator('main[data-omnyo-plugin="chat-topics"]').evaluate((root, w) => {
        root.style.width = w + "px";
      }, width);

      for (const [chatContext, chatStep] of [
        [true, true],
        [true, false],
        [false, false],
        [false, true],
      ]) {
        await page.evaluate(
          ([context, step]) => {
            document.documentElement.dataset.chatContext = String(context);
            document.documentElement.dataset.chatStep = String(step);
          },
          [chatContext, chatStep],
        );
        assert.equal(await inbox.isVisible(), chatContext);
        assert.equal(await step.isVisible(), chatStep);

        const bounds = await surface.evaluate((row) => {
          const box = (selector) => row.querySelector(selector).getBoundingClientRect().toJSON();

          return {
            title: box(".ctf-title"),
            label: box(".ctf-row-detail-text"),
            step: box("[data-run-step]"),
            context: box(".ct-run-context"),
            progress: box(".ctf-progress"),
            count: box(".ctf-progress-count"),
            right: row.getBoundingClientRect().right,
            overflow: row.scrollWidth > row.clientWidth,
          };
        });

        assert.equal(bounds.overflow, false);

        if (chatStep) assert.equal(bounds.label.left, bounds.title.left);

        if (chatContext && chatStep) {
          assert.ok(
            Math.abs(bounds.step.top - bounds.context.top) <= 1,
            "step and context share one line",
          );
          assert.ok(
            bounds.step.right <= bounds.context.left,
            "the current step fits beside context",
          );
          assert.ok(bounds.progress.top >= bounds.step.bottom - 3, "progress stays below both");
        }

        assert.equal(bounds.progress.left, bounds.title.left, JSON.stringify(bounds));
        assert.ok(bounds.progress.right < bounds.count.left, JSON.stringify(bounds));
        assert.equal(bounds.right - bounds.count.right, 10, JSON.stringify(bounds));
        await checkMinimalist(surface, "Build Mac · macOS", "darwin");
      }
    }

    await page.evaluate(() => (document.documentElement.dataset.chatContext = "true"));
    await patchThread("active", { environment: null });
    await inbox.locator('[data-icon="GitBranch"]').waitFor({ state: "detached" });
    assert.equal(await inbox.getAttribute("title"), "Codex · Build Mac");
    await page.evaluate(() => (document.documentElement.dataset.chatContext = "false"));
    assert.equal(await inbox.isVisible(), false);
    checks.push(
      "Minimalist respects context visibility and names known remote machines.",
      "Working chats share one line for step and context, with independent visibility settings.",
    );
    await finishRun();
  }

  if (runningTitleOnly) {
    await setScope({ kind: "inbox" });
    await supplyInbox(
      fixtureInbox({
        running: [
          inboxEntry("active", {
            title: "Active chat",
            view: "running",
            card: null,
            running: { queued: true, label: "Waiting for capacity", progress: null },
          }),
        ],
      }),
    );
    await expandRunning();
    const job = page.locator('[data-feed-row="active"]');
    await job.getByText("Queued · Waiting for capacity").waitFor();
    assert.equal(await job.locator(".ctf-orbit").count(), 0);

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.samples = [];
      fixture.observeJob = (source) => {
        const rows = document.querySelectorAll('[data-feed-row="active"]');
        const step = rows[0]?.querySelector("[data-run-step]")?.textContent;
        fixture.samples.push({ source, count: rows.length, step });
      };

      const frame = () => {
        if (!fixture.observeJob) return;
        fixture.observeJob("frame");
        requestAnimationFrame(frame);
      };

      frame();
      fixture.render();
    });
    await patchThread("active", {
      status: "idle",
      runtimeStatus: "idle",
      experimental_work: work("working"),
    });
    await page.waitForFunction(() =>
      globalThis.__rowInteractions.inboxRequests.some((request) => !request.settled),
    );
    assert.equal(await job.getByText("Queued · Waiting for capacity").count(), 1);
    await supplyInbox(
      fixtureInbox({
        running: [
          inboxEntry("active", {
            title: "Active chat",
            view: "running",
            card: null,
            running: { label: "Running git status", progress: null },
            optionalQuestion: { id: "colour", label: "Pick a colour", threadId: "active" },
            pendingResults: 1,
          }),
        ],
        waiting: [
          {
            ...inboxWaiting("callback", { group: "comes-back", reason: "Deploy result" }),
            pendingResults: 1,
          },
        ],
      }),
    );
    await expandRunning();

    const finishedToggle = page.locator(
      '[data-feed-section="finished"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await finishedToggle.count()) > 0) await finishedToggle.click();

    const waitingToggle = page.locator(
      '[data-feed-section="waiting"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await waitingToggle.count()) > 0) await waitingToggle.click();
    const running = page.locator('[data-feed-section="run"] [data-feed-row="active"]');
    await running.getByText("Running git status").waitFor();

    const samples = await page.evaluate(async () => {
      const fixture = globalThis.__rowInteractions;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      delete fixture.observeJob;

      return fixture.samples;
    });

    for (const source of ["commit", "frame"]) {
      const states = samples.filter((sample) => sample.source === source);
      assert.ok(
        states.every((sample) => sample.count === 1),
        source,
      );
      assert.deepEqual(
        states
          .map(({ step }) => step)
          .filter((text, index) => index === 0 || text !== states[index - 1].step),
        ["Queued · Waiting for capacity", "Running git status"],
        source,
      );
    }

    assert.equal(await running.locator(".ctf-orbit").count(), 1);
    checks.push("A held refresh keeps the queued row until the owned job runs");
    assert.equal(await running.locator(".ctf-title").textContent(), "Active chat");
    assert.deepEqual(
      await running.locator(":scope > .ctf-row-surface > .ctf-row-detail").allTextContents(),
      ["Running git status"],
      "a running chat shows its current step, without its optional question or pending results",
    );
    const waiting = page.locator('[data-feed-row="callback"]');
    assert.equal(await waiting.locator(".ctf-title").innerText(), "Deploy result");
    assert.match(
      (await waiting.locator(":scope > .ctf-row-surface > .ctf-row-detail").allTextContents()).join(
        " | ",
      ),
      /callback/iu,
      "a waiting chat keeps its chat title beneath the wait condition",
    );
    assert.equal(
      await waiting
        .locator(":scope > .ctf-row-surface > .ctf-row-main .ct-meta")
        .getAttribute("aria-label"),
      "1 new reply since you last wrote or acted on this chat",
      "a waiting chat names its new replies in a chip",
    );
    assert.equal(
      await page.locator('[data-feed-row="human"] > .ctf-row-surface > .ctf-row-detail').count(),
      1,
      "a Needs you row shows what the chat asks",
    );
    checks.push(
      "Needs you rows show the ask, running rows their step and Waiting rows what they wait for",
    );

    if (process.env.OMNYO_TEST_SCREENSHOT)
      await page.screenshot({ path: process.env.OMNYO_TEST_SCREENSHOT });
    await finishRun({ digest: true });
  }

  if (hoverStabilityOnly) {
    const geometry = (locator) =>
      locator.evaluate((element) => {
        const box = (selector) => {
          const node = element.querySelector(selector);

          if (node === null) return null;
          const rect = node.getBoundingClientRect();

          const hit = document.elementFromPoint(
            (rect.left + rect.right) / 2,
            (rect.top + rect.bottom) / 2,
          );

          return {
            left: rect.left,
            right: rect.right,
            spinner: node.matches('.ctf-orbit, .ct-dot[data-dot="run"]'),
            shown:
              rect.width > 0 &&
              Number(getComputedStyle(node).opacity) === 1 &&
              getComputedStyle(node).visibility === "visible",
            onTop: hit !== null && node.contains(hit),
          };
        };

        return {
          link: box(".ct-row-link, .ctf-row-link, .ctf-kid"),
          title: box(".ct-row-title, .ctf-title, .ctf-kid-title"),
          continuation: box(".ct-continuation"),
          kids: box(".ct-kids"),
          rail: box(":scope > .ct-rail"),
          age: box(".ct-age"),
          mark: box('.ctf-row-mark, .ct-dot[data-dot="run"], .ctf-orbit'),
          action: box(".ct-need-act"),
          menu: box(".cg-row-menu"),
        };
      });

    const apart = (a, b) =>
      a === null || b === null || a.right <= b.left + 0.5 || b.right <= a.left + 0.5;

    const expandKids = async (locator) => {
      await locator.hover();
      const toggle = locator.locator('.ct-kids[aria-expanded="false"]');

      if (await toggle.count()) await toggle.click();
    };

    const assertStill = async (view, rows) => {
      for (const [id, locator] of rows) {
        await expandKids(locator);
        await page.mouse.move(700, 760);
        await page.locator("#row-fixture-outside").focus();
        await frame();
        const rest = await geometry(locator);
        assert.notEqual(
          rest.age === null,
          rest.mark === null,
          `${view} ${id}: the row shows either its age or its state mark`,
        );

        if (rest.age !== null)
          assert.equal(rest.age.shown, true, `${view} ${id}: age shows at rest`);
        assert.equal(rest.menu?.shown, false, `${view} ${id}: actions stay hidden at rest`);

        if (rest.action !== null)
          assert.equal(rest.action.shown, false, `${view} ${id}: Reply stays hidden at rest`);

        if (motionEvidence !== null)
          await locator.screenshot({ path: `${motionEvidence}/hover-${view}-${id}-rest.png` });
        await locator.hover({ position: { x: 40, y: 10 } });
        await frame();
        const hot = await geometry(locator);

        if (motionEvidence !== null)
          await locator.screenshot({ path: `${motionEvidence}/hover-${view}-${id}-hover.png` });

        for (const part of ["link", "title", "continuation", "kids", "rail"])
          assert.deepEqual(
            hot[part] === null ? null : { left: hot[part].left, right: hot[part].right },
            rest[part] === null ? null : { left: rest[part].left, right: rest[part].right },
            `${view} ${id}: hover leaves the ${part} in place`,
          );

        if (rest.mark !== null && rest.mark.spinner) {
          assert.equal(
            Math.round(hot.mark.left + hot.mark.right),
            Math.round(rest.mark.left + rest.mark.right),
            `${view} ${id}: spinner stays fixed on hover`,
          );
        }

        if (hot.action !== null) {
          assert.equal(hot.action.shown, true, `${view} ${id}: Reply appears on hover`);
          assert.equal(hot.action.onTop, true, `${view} ${id}: Reply sits above the row link`);

          for (const part of ["kids", "menu"])
            assert.ok(
              apart(hot.action, hot[part]),
              `${view} ${id}: Reply clears the ${part}: ${JSON.stringify(hot)}`,
            );
        }

        if (hot.age !== null)
          assert.equal(hot.age.shown, false, `${view} ${id}: the menu replaces the age on hover`);
        assert.equal(hot.menu.shown, true, `${view} ${id}: actions appear on hover`);
        assert.equal(hot.menu.onTop, true, `${view} ${id}: actions sit above the row link`);

        if (hot.kids !== null)
          assert.equal(hot.kids.onTop, true, `${view} ${id}: sub-chat toggle stays clickable`);

        if (rest.age !== null) {
          assert.equal(rest.rail.right - rest.age.right, 10);
          assert.ok(apart(rest.age, rest.continuation));

          if (rest.kids?.shown) assert.ok(apart(rest.age, rest.kids));
        }

        assert.ok(
          apart(hot.continuation, hot.menu),
          `${view} ${id}: actions clear the continuation mark`,
        );
        assert.ok(apart(hot.kids, hot.menu), `${view} ${id}: actions clear the sub-chat toggle`);

        if (hot.age !== null)
          assert.ok(hot.age.left >= hot.link.left, `${view} ${id}: age stays inside its row link`);
      }
    };

    await page.evaluate(async () => {
      const fixture = globalThis.__rowInteractions;
      fixture.patch("active", { originKind: "handoff", sourceThreadId: "callback" });
      fixture.append(5);
      fixture.patch("extra-0", { parentThreadId: "human" });
      fixture.patch("extra-1", { parentThreadId: "extra-0" });
      const title = "Sidebar rows keep every mark still while the actions menu appears";
      fixture.patch("error", { title, displayTitle: title });

      for (const [id, hours] of Object.entries({ active: 3, human: 30, pinned: 0.5, error: 120 }))
        fixture.patch(id, { createdAt: Date.now() - hours * 3_600_000 });
      fixture.unmount();
      await new Promise((done) => setTimeout(done, 50));
      fixture.render();
    });
    await row("human").locator(".ct-kids").waitFor({ state: "attached" });

    const checkCollapsed = async (label, locator) => {
      await page.mouse.move(700, 760);
      await page.locator("#row-fixture-outside").focus();
      await frame();
      const { kids, rail, age, mark, title } = await geometry(locator);
      assert.equal(kids.shown, true, label + " shows the collapsed toggle");
      assert.ok(kids.right <= title.left, label + " leaves the title clear");
      assert.ok(kids.onTop, label + " disclosure can be clicked");
      const end = age ?? mark;
      assert.ok(end.shown, label + " shows the age or state");
      const inset = rail.right - end.right;
      assert.ok(inset === 10, label + " leaves only the row inset, got " + inset);
    };

    await checkCollapsed("Project age", row("human"));
    const projectRows = ["active", "human", "pinned", "error"].map((id) => [id, row(id)]);
    await assertStill("projects", projectRows);

    const measured = [];

    for (const [, locator] of projectRows) {
      measured.push(await geometry(locator));
    }

    assert.ok(
      measured.every((sample) => sample.continuation === null) &&
        measured.some((sample) => sample.kids !== null) &&
        measured.some((sample) => sample.continuation === null && sample.kids === null),
      `projects fixture covers continuation, sub-chat and plain rows: ${JSON.stringify(measured)}`,
    );
    checks.push("Projects rows keep every mark, toggle and title edge still on hover");

    await patchThread("extra-2", { parentThreadId: "error" });
    await patchThread("extra-4", { parentThreadId: "extra-3" });
    await setScope({ kind: "inbox" });
    await supplyInbox(
      inboxSnapshot({
        inbox: [
          needsYou("human", "Mother chat"),
          inboxEntry("pinned", { title: "Plain chat" }),
          inboxEntry("error", {
            state: "failed",
            card: card(
              { kind: "archive" },
              { kind: "problem", failure: { threadId: "error", label: "Upload failed" } },
            ),
          }),
        ],
        running: [inboxEntry("active", { title: "Continued chat", view: "running", card: null })],
        waiting: [
          {
            ...inboxWaiting("extra-3", { kind: "check", checkAt: Date.now() + 3_600_000 }),
            pendingResults: 4,
          },
        ],
      }),
    );
    await expandRunning();

    const finishedToggle = page.locator(
      '[data-feed-section="finished"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await finishedToggle.count()) > 0) await finishedToggle.click();

    const waitingToggle = page.locator(
      '[data-feed-section="waiting"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await waitingToggle.count()) > 0) await waitingToggle.click();
    const mother = page.locator('[data-feed-row="human"]');
    await mother.waitFor();
    const questionHeader = mother.locator(":scope > .ctf-row-surface > .ctf-row-main");
    const failed = page.locator('[data-feed-row="error"] > .ctf-row-surface > .ctf-row-main');
    const waiting = page.locator('[data-feed-row="extra-3"] > .ctf-row-surface > .ctf-row-main');
    await failed.locator('.ctf-row-mark[data-dot="failed"]').waitFor();
    const reply = waiting.locator(".ct-meta:not(.ct-kids)");
    await reply.waitFor();

    for (const width of [260, 360]) {
      await page
        .locator("main > div")
        .first()
        .evaluate((panel, size) => (panel.style.width = size + "px"), width);
      await checkCollapsed("Inbox failure", failed);
      const bounds = await waiting.boundingBox();
      const chip = await reply.boundingBox();
      const clock = await waiting.locator(".ctf-wait-time").boundingBox();
      const gap = bounds.x + bounds.width - clock.x - clock.width;
      assert.ok(gap === 10, "Countdown aligns with the row end");
      assert.ok(chip.x + chip.width <= clock.x, "Countdown clears the reply count");
    }

    checks.push("Collapsed controls leave ages, failures and reply counts at the row edge");
    await expandKids(questionHeader);

    const kid = mother
      .locator(".ctf-kid-row")
      .filter({ has: page.locator('[data-sidebar-thread-id="extra-0"]') })
      .first();

    await kid.waitFor();

    const rowFill = () =>
      mother
        .locator(":scope > .ctf-row-surface")
        .evaluate((surface) => getComputedStyle(surface).backgroundColor);

    await page.mouse.move(1200, 700);
    await mother.locator(":scope > .ctf-row-surface").evaluate((surface) =>
      Promise.all(
        surface
          .getAnimations()
          .filter((animation) => animation.transitionProperty === "background-color")
          .map((animation) => animation.finished),
      ),
    );
    assert.equal(await rowFill(), "rgba(0, 0, 0, 0)", "a waiting row has no fill at rest");
    await kid.hover();
    assert.equal(await rowFill(), "rgba(0, 0, 0, 0)", "hovering a child leaves its parent plain");
    checks.push("A waiting row stays plain at rest and while a child under it is hovered");

    await assertStill("inbox", [
      ["human", questionHeader],
      ["pinned", page.locator('[data-feed-row="pinned"] > .ctf-row-surface > .ctf-row-main')],
      ["active", page.locator('[data-feed-row="active"] > .ctf-row-surface > .ctf-row-main')],
      ["extra-0", kid],
    ]);
    checks.push("Inbox rows and nested sub-chat rows keep their layout still on hover");

    await finishRun();
  }

  const leadingDot = (id) => row(id).locator(".ct-row-link > .ct-dot:first-child");

  if (!diagnosticsOnly && headerOnly) {
    assert.equal(
      await page.locator('.ct-section[data-section="run"]').getAttribute("aria-expanded"),
      "true",
      "Project Working starts expanded",
    );
    await row("active").waitFor({ state: "visible" });
    // Supply host motion tokens so an accidental chevron transition runs in the fixture.
    await page.addStyleTag({
      content: ":root { --motion-duration-fast: 150ms; --motion-ease-smooth: ease; }",
    });

    const checkInstantFold = async (toggle) => {
      const frames = await toggle.evaluate(async (button) => {
        const samples = [];

        for (let i = 0; i < 4; i++) {
          button.click();
          await new Promise(requestAnimationFrame);
          const list = button.closest(".ct-list");
          samples.push({
            expanded: button.getAttribute("aria-expanded"),
            active: Boolean(list.querySelector('[data-sidebar-thread-id="active"]')),
            layers: list.querySelectorAll(".ct-departure, .ct-highlight").length,
            moving: list
              .getAnimations({ subtree: true })
              .filter((animation) =>
                animation.effect.target.matches(".ct-section-fold, .ctf-row, .ctf-group, .ct-row"),
              ).length,
          });
        }

        return samples;
      });

      for (const [index, frame] of frames.entries()) {
        const open = index % 2 === 1;
        assert.deepEqual(frame, { expanded: String(open), active: open, layers: 0, moving: 0 });
      }
    };

    await checkInstantFold(page.locator('.ct-section[data-section="run"]'));
    const runningIds = ["active", ...Array.from({ length: 6 }, (_, index) => `extra-${index}`)];
    await page.evaluate(() => globalThis.__rowInteractions.append(6));
    await setScope({ kind: "inbox" }, "active");
    await supplyInbox(
      fixtureInbox({
        running: runningIds.map((id) => inboxEntry(id, { title: id, view: "running", card: null })),
      }),
    );

    const assertAllRunning = async () => {
      const shown = await page
        .locator('[data-feed-section="run"] [data-feed-row]')
        .evaluateAll((rows) => rows.map((row) => row.dataset.feedRow));

      assert.deepEqual(shown.sort(), [...runningIds].sort());
      assert.equal(await page.locator("[data-more-running]").count(), 0);
    };

    const running = page.locator("[data-feed-running]");
    await running.waitFor({ state: "visible" });
    assert.equal(
      await running.getAttribute("aria-expanded"),
      "true",
      "Working starts open alongside the other groups",
    );
    const regular = page.locator('[data-feed-section="inbox"]');
    await regular.waitFor();
    assert.equal(await page.getByRole("button", { name: "Inbox", exact: true }).count(), 0);
    await page.locator('[data-feed-section="run"] [data-feed-row="active"]').waitFor();
    await assertAllRunning();
    assert.equal(await regular.isVisible(), true, "Working opens alongside the other groups");
    await page.locator('[data-feed-section="inbox"] [data-feed-row="human"]').waitFor();

    await checkInstantFold(running);
    checks.push(
      "Project and Inbox folds settle on the first frame without selection or row motion",
    );

    const motionKeys = await page
      .locator("[data-feed] [data-chat-motion-key]")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.chatMotionKey));

    assert.equal(
      new Set(motionKeys).size,
      motionKeys.length,
      "Every Inbox row and section has a distinct motion identity",
    );
    await running.click();
    assert.equal(await page.locator('[data-feed-section="run"] [data-feed-row]').count(), 0);
    await running.click();
    assert.equal(await running.getAttribute("aria-expanded"), "true");
    await page.locator('[data-feed-section="run"] [data-feed-row="active"]').waitFor();
    await assertAllRunning();
    checks.push("Working starts open and can fold and open again alongside the other groups");

    if (runningOnly) await finishRun();
  }

  if (
    !diagnosticsOnly &&
    !headerOnly &&
    !selectionOnly &&
    !subagentsOnly &&
    !childToggleOnly &&
    !process.argv.includes("--motion-only")
  ) {
    await setScope(null);
    await leadingDot("active").waitFor();

    for (const id of ["active", "callback"]) {
      assert.equal(await leadingDot(id).getAttribute("data-dot"), "run");
      assert.equal(await leadingDot(id).getAttribute("role"), "img");
      assert.equal(await leadingDot(id).getAttribute("aria-label"), "Thread working");
      assert.notEqual(
        await leadingDot(id).evaluate((node) =>
          node
            .getAnimations({ subtree: true })
            .some((animation) => animation.playState === "running"),
        ),
        false,
      );
    }

    assert.equal(await row("active").getAttribute("data-active"), "true");
    assert.equal(await leadingDot("human").getAttribute("data-dot"), "need");
    assert.equal(await leadingDot("human").getAttribute("aria-label"), "Thread needs user input");
    assert.equal(await leadingDot("error").getAttribute("data-dot"), "blk");
    assert.equal(await leadingDot("error").getAttribute("aria-label"), "Unread thread failed");
    checks.push("working/selected/callback spinning dots and human/error priority");

    assert.deepEqual(
      await page
        .locator(".ct-section")
        .evaluateAll((sections) =>
          sections.map((section) => [
            section.querySelector(".ct-section-name")?.textContent ?? null,
            section.querySelector(".ct-count")?.textContent ?? null,
            section.getAttribute("aria-expanded"),
          ]),
        ),
      [
        ["Needs you", "2", "true"],
        ["Working", "2", "true"],
        ["Pinned", "1", "true"],
      ],
    );
    assert.deepEqual(
      await page
        .locator("[data-sidebar-thread-id]")
        .evaluateAll((links) => links.map((link) => link.dataset.sidebarThreadId)),
      ["human", "error", "active", "callback", "pinned"],
    );
    checks.push("groups in order, most urgent first inside each");

    assert.equal(await page.locator(".ct-row-meta, .ct-row-meta-text").count(), 0);

    await setScope(null);
    await leadingDot("active").waitFor();

    for (const id of ["active", "callback"]) {
      const box = await row(id).boundingBox();

      assert.ok(box !== null && box.height <= 34, `${id}: one line per running chat`);
    }

    checks.push("one line per running chat without the subtitle");

    assert.equal(await leadingDot("pinned").getAttribute("data-dot"), "idle");
    assert.equal(await row("pinned").locator(".ct-pin").count(), 0);
    assert.equal(
      await row("pinned").locator(".ct-draft").getAttribute("aria-label"),
      "Unsent draft",
    );
    assert.equal(await row("active").locator(".ct-draft").count(), 0);
    checks.push("Pinned section drops the pin icon; an unsent draft keeps a trailing pencil");

    const setPatchMode = (mode) =>
      page.evaluate((next) => {
        globalThis.__rowInteractions.mode = next;
      }, mode);

    await edit();
    assert.deepEqual(
      await input.evaluate((node) => [
        document.activeElement === node,
        node.selectionStart,
        node.selectionEnd,
      ]),
      [true, 0, 11],
    );
    await setPatchMode("hold");
    await input.fill("Renamed once");
    await input.press("Enter");
    await page.locator("#row-fixture-outside").click();
    assert.equal(await requestCount(), 1);
    await page.evaluate(() => {
      globalThis.__rowInteractions.release();
      globalThis.__rowInteractions.mode = "success";
    });
    await input.waitFor({ state: "detached" });
    assert.equal(await row("active").locator(".ct-row-title").textContent(), "Renamed once");
    checks.push("focused selected input; Enter plus blur saves exactly once");

    await edit();
    await input.fill("Blur saved");
    await page.locator("#row-fixture-outside").click();
    await input.waitFor({ state: "detached" });
    assert.equal(await requestCount(), 2);
    assert.equal(await row("active").locator(".ct-row-title").textContent(), "Blur saved");
    checks.push("outside blur saves once");

    await edit();
    await input.fill("Discard me");
    await input.press("Escape");
    await page.locator("#row-fixture-outside").click();
    await frame();
    assert.equal(await requestCount(), 2);
    assert.equal(await row("active").locator(".ct-row-title").textContent(), "Blur saved");
    checks.push("Escape discards without a later blur save");

    await edit();
    await input.press("Enter");
    await input.waitFor({ state: "detached" });
    assert.equal(await requestCount(), 2);
    checks.push("unchanged title is a no-op");

    await edit();
    await input.fill("   ");
    await input.press("Enter");
    assert.equal(await input.getAttribute("aria-invalid"), "true");
    assert.equal(
      await row("active").getByRole("alert").getAttribute("aria-label"),
      "Enter a chat title.",
    );
    assert.equal(await requestCount(), 2);
    await input.press("Escape");
    checks.push("blank title stays editable with visible validation");

    await edit();
    await setPatchMode("failure");
    await input.fill("Retry title");
    await input.press("Enter");
    await input.waitFor({ state: "detached" });
    const failure = row("active").getByRole("alert");
    await failure.waitFor();
    assert.equal(await failure.getAttribute("aria-label"), "Could not rename the chat.");
    assert.equal(await row("active").locator(".ct-row-title").textContent(), "Blur saved");
    assert.equal(await requestCount(), 3);
    await setPatchMode("success");
    await edit();
    assert.equal(await row("active").getByRole("alert").count(), 0);
    await input.fill("Retry title");
    await input.press("Enter");
    await input.waitFor({ state: "detached" });
    assert.equal(await requestCount(), 4);
    assert.equal(await row("active").locator(".ct-row-title").textContent(), "Retry title");
    checks.push(
      "a failed save closes the editor, keeps the previous title with a visible alert, and a retry saves",
    );

    await edit();
    await input.fill("Composing title");
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    await frame();
    assert.equal(await requestCount(), 4);
    assert.equal(await input.count(), 1);
    await input.press("Escape");
    assert.equal(await row("active").locator(".ct-row-meta-text").count(), 0);
    checks.push("composition Enter does not save; the row stays one line");
    const requests = await page.evaluate(() => globalThis.__rowInteractions.requests);
    assert.deepEqual(
      requests.map((entry) => entry.threadId),
      ["active", "active", "active", "active"],
    );

    const measureRowGeometry = (locator) =>
      locator.evaluate((element) => {
        const box = (selector) => {
          const node = element.querySelector(selector);

          if (node === null) return null;
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);

          const hit =
            rect.width > 0 && rect.height > 0
              ? document.elementFromPoint(
                  (rect.left + rect.right) / 2,
                  (rect.top + rect.bottom) / 2,
                )
              : null;

          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
            shown: rect.width > 0 && Number(style.opacity) === 1 && style.visibility === "visible",
            onTop: hit !== null && node.contains(hit),
          };
        };

        const link = element.querySelector(".ct-row-link, .ctf-row-link, .ctf-kid");
        const title = element.querySelector(".ct-row-title, .ctf-title, .ctf-kid-title");
        const ageSlot = link?.querySelector(":scope > .ct-age-slot") ?? null;
        const linkChildren = link === null ? [] : Array.from(link.children);
        const ageIndex = ageSlot === null ? -1 : linkChildren.indexOf(ageSlot);

        const linkTrailing = linkChildren.filter((child) => child.hasAttribute("data-ct-trailing"));

        const trailingNodes = Array.from(element.querySelectorAll("[data-ct-trailing]"));

        return {
          hovered: element.matches(":hover"),
          timing: box(".ctf-wait-time"),
          link: box(".ct-row-link, .ctf-row-link, .ctf-kid"),
          title: title?.getBoundingClientRect().width,
          ageInsideLink: ageSlot !== null,
          ageBeforeTrailing:
            ageSlot !== null &&
            linkTrailing.every((node) => ageIndex !== -1 && ageIndex < linkChildren.indexOf(node)),
          ageSlot:
            ageSlot === null
              ? null
              : {
                  width: ageSlot.getBoundingClientRect().width,
                  display: getComputedStyle(ageSlot).display,
                },
          age: box(".ct-age"),
          retry: box(".ct-retry-button"),
          menu: box(".cg-row-menu"),
          continuation: box(".ct-continuation"),
          pin: box(".ct-pin"),
          kbd: box("kbd"),
          retryTime: box(".ctf-wait-time[data-warning]"),
          trailing: trailingNodes.map((node) => {
            const rect = node.getBoundingClientRect();

            return {
              className: node.className,
              tag: node.tagName,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            };
          }),
        };
      });

    const apart = (a, b) =>
      a === null ||
      b === null ||
      a.width <= 0 ||
      b.width <= 0 ||
      a.right <= b.left + 0.5 ||
      b.right <= a.left + 0.5 ||
      a.bottom <= b.top + 0.5 ||
      b.bottom <= a.top + 0.5;

    const assertAgeRowHoverGeometry = async (label, locator, options = {}) => {
      await page.mouse.move(1000, 700);
      await frame();
      const rest = await measureRowGeometry(locator);
      assert.ok(rest.age?.shown, label + ": age shown at rest");
      await locator.hover({ position: { x: 40, y: 12 } });
      await frame();
      const sample = await measureRowGeometry(locator);
      assert.equal(sample.title, rest.title, label + ": title width stays fixed");
      assert.equal(sample.ageInsideLink, true, `${label}: RowAgeSlot stays inside row link`);
      assert.equal(sample.ageBeforeTrailing, true, `${label}: RowAgeSlot precedes trailing marks`);
      assert.ok(!sample.age.shown, `${label}: age yields to actions on hover`);
      assert.ok(sample.menu !== null && sample.menu.shown, `${label}: menu shown on hover`);
      assert.ok(
        sample.age.left >= sample.link.left - 0.5,
        `${label}: age stays inside row link bounds`,
      );

      if (options.plain)
        assert.equal(sample.trailing.length, 0, `${label}: plain row has no trailing marks`);

      if (options.retry) {
        assert.ok(sample.retry !== null && sample.retry.shown, `${label}: retry shown on hover`);
        assert.ok(
          apart(sample.retry, sample.menu) && sample.retry.right <= sample.menu.left + 0.5,
          `${label}: retry clears row menu: ${JSON.stringify(sample)}`,
        );
      }

      if (options.trailingSelector) {
        const mark = await locator.locator(options.trailingSelector).boundingBox();
        assert.ok(mark !== null && mark.width > 0, `${label}: trailing mark visible`);

        const markBox = {
          left: mark.x,
          right: mark.x + mark.width,
          top: mark.y,
          bottom: mark.y + mark.height,
          width: mark.width,
          height: mark.height,
        };

        if (
          await locator
            .locator(options.trailingSelector)
            .evaluate((el) => el.getAttribute("aria-expanded") !== "false")
        )
          assert.ok(apart(rest.age, markBox), label + ": visible mark clears the age at rest");
        assert.ok(
          apart(markBox, sample.menu) && markBox.right <= sample.menu.left + 0.5,
          `${label}: trailing mark ${options.trailingSelector} clears menu: ${JSON.stringify(sample)}`,
        );
      }
    };

    const togglePaint = (locator) =>
      locator.evaluate((node) => {
        const style = getComputedStyle(node);

        return { bg: style.backgroundColor, color: style.color };
      });

    const taskToggle = page.getByRole("switch", { name: "Task Manager" });
    await taskToggle.waitFor();
    const taskToggleBox = await taskToggle.boundingBox();
    assert.ok(
      taskToggleBox !== null &&
        Math.round(taskToggleBox.width) === 28 &&
        Math.round(taskToggleBox.height) === 28,
      `Task Manager toggle matches 28x28 header sizing: ${JSON.stringify(taskToggleBox)}`,
    );
    await page.mouse.move(1000, 700);
    await frame();
    const toggleRest = await togglePaint(taskToggle);
    await taskToggle.hover();
    await frame();
    const toggleHoverOff = await togglePaint(taskToggle);
    assert.notEqual(toggleHoverOff.bg, toggleRest.bg, "Task Manager toggle shows hover surface");
    await taskToggle.click();
    assert.equal(await taskToggle.getAttribute("aria-checked"), "true");
    await page.mouse.move(1000, 700);
    await frame();
    const toggleCheckedRest = await togglePaint(taskToggle);
    assert.notEqual(
      toggleCheckedRest.bg,
      toggleHoverOff.bg,
      "checked Task Manager toggle differs visually from unchecked hover",
    );
    assert.notEqual(
      toggleCheckedRest.color,
      toggleRest.color,
      "checked Task Manager toggle promotes foreground color",
    );
    await taskToggle.hover();
    await frame();
    const toggleCheckedHover = await togglePaint(taskToggle);
    assert.notEqual(
      toggleCheckedHover.bg,
      toggleRest.bg,
      "hovering checked Task Manager toggle stays accented",
    );
    assert.notEqual(
      toggleCheckedHover.bg,
      toggleHoverOff.bg,
      "hovering checked Task Manager toggle never dims to unchecked hover",
    );
    assert.equal(
      toggleCheckedHover.color,
      toggleCheckedRest.color,
      "hovering checked Task Manager toggle preserves foreground contrast",
    );
    await taskToggle.click();
    await page.mouse.move(1000, 700);
    await frame();
    checks.push("Task Manager toggle uses 28px header sizing and preserves checked hover contrast");

    await page.evaluate((failedWork) => {
      const fixture = globalThis.__rowInteractions;
      const oldTimestamp = Date.now() - 48 * 3_600_000;
      fixture.append(5);
      fixture.patch("pinned", { createdAt: oldTimestamp });
      fixture.patch("error", { createdAt: oldTimestamp, experimental_work: failedWork });
      fixture.patch("active", {
        createdAt: oldTimestamp,
        status: "idle",
        originKind: "handoff",
        sourceThreadId: "callback",
      });
      fixture.patch("human", { createdAt: oldTimestamp });
      fixture.patch("callback", { createdAt: oldTimestamp });
      fixture.patch("extra-0", {
        parentThreadId: "human",
        isPinned: true,
        createdAt: oldTimestamp,
        status: "idle",
      });
      fixture.patch("extra-1", { createdAt: oldTimestamp, status: "idle" });
      fixture.patch("extra-2", { isHidden: true });
      fixture.patch("extra-3", { isHidden: true });
      fixture.patch("extra-4", { isHidden: true });
      fixture.shortcuts.human = { label: "⌘1" };
      fixture.render();
    }, work("failed"));
    await frame();

    const openToggle = page.locator('.ct-section[data-section="open"][aria-expanded="false"]');

    if ((await openToggle.count()) > 0) await openToggle.click();

    await row("human").hover();
    await row("human").locator(".ct-kids").click();
    await row("extra-0").waitFor();

    await assertAgeRowHoverGeometry("projects-plain", row("extra-1"), { plain: true });
    await assertAgeRowHoverGeometry("projects-failed", row("error"), { retry: true });
    await assertAgeRowHoverGeometry("projects-history", row("active"), { plain: true });
    await assertAgeRowHoverGeometry("projects-pin", row("extra-0"), {
      trailingSelector: ".ct-pin",
    });
    await assertAgeRowHoverGeometry("projects-kbd", row("human"), {
      trailingSelector: "kbd",
    });

    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.shortcuts = {};
      fixture.render();
    });
    await frame();
    await edit();
    await page.evaluate(() => {
      globalThis.__rowInteractions.splitPointerDowns = [];
    });
    const inputBox = await input.boundingBox();
    assert.ok(inputBox !== null, "rename editor visible for pointer drag guard check");
    await page.mouse.move(inputBox.x + 8, inputBox.y + inputBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(inputBox.x + 40, inputBox.y + inputBox.height / 2);
    await page.mouse.up();
    await frame();
    assert.equal(
      await page.evaluate(() => globalThis.__rowInteractions.splitPointerDowns.length),
      0,
      "dragging inside rename input never initiates split drag",
    );
    await row("active").locator(".ct-row-link").dispatchEvent("pointerdown", {
      bubbles: true,
      button: 0,
    });
    await frame();
    assert.equal(
      await page.evaluate(() => globalThis.__rowInteractions.splitPointerDowns.length),
      0,
      "pointerdown on active row link while renaming never initiates split drag",
    );
    await input.press("Escape");
    await input.waitFor({ state: "detached" });
    checks.push(
      "Projects rows enforce non-overlap age/retry/trailing/menu geometry and rename guard",
    );

    await setScope({ kind: "inbox" });
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      const oldTimestamp = Date.now() - 48 * 3_600_000;
      fixture.patch("pinned", { createdAt: oldTimestamp, isPinned: false });
      fixture.patch("error", { createdAt: oldTimestamp });
      fixture.patch("active", {
        createdAt: oldTimestamp,
        status: "active",
        originKind: null,
        sourceThreadId: null,
      });
      fixture.patch("human", { createdAt: oldTimestamp, isPinned: false });
      fixture.patch("callback", { createdAt: oldTimestamp });
      fixture.patch("extra-2", {
        isHidden: false,
        createdAt: oldTimestamp,
        title: "Scheduled non-chip waiting chat with a long title for mask verification",
        displayTitle: "Scheduled non-chip waiting chat with a long title for mask verification",
      });
      fixture.patch("extra-3", {
        isHidden: false,
        createdAt: oldTimestamp,
        title: "Event non-chip waiting chat with trailing result count",
        displayTitle: "Event non-chip waiting chat with trailing result count",
      });
      fixture.patch("extra-4", {
        isHidden: false,
        createdAt: oldTimestamp,
        title: "Plain check waiting chat with a long title for mask verification",
        displayTitle: "Plain check waiting chat with a long title for mask verification",
      });
      fixture.patch("extra-0", {
        parentThreadId: "extra-2",
        isPinned: false,
        createdAt: oldTimestamp,
        status: "idle",
      });
      fixture.patch("extra-1", {
        parentThreadId: null,
        isPinned: false,
        createdAt: oldTimestamp,
        status: "idle",
      });
      fixture.render();
    });
    await supplyInbox(
      inboxSnapshot({
        inbox: [
          needsYou("human", "Needs input"),
          inboxEntry("error", {
            title: "Failed inbox chat",
            state: "failed",
            reason: { kind: "failure", label: "Failed run", threadId: "error" },
            card: {
              ...inboxEntry("error").card,
              kind: "problem",
              primary: { kind: "archive", label: "Archive", doneLabel: "Archived" },
              failure: { threadId: "error", label: "Tool failed" },
            },
          }),
          inboxEntry("extra-1", { title: "Plain finished chat" }),
        ],
        running: [
          inboxEntry("active", {
            title: "Running chat",
            view: "running",
            card: null,
            running: { label: "Indexing repository files", progress: { done: 2, total: 5 } },
          }),
        ],
        waiting: [
          inboxWaiting("callback", {
            group: "comes-back",
            kind: "retry",
            retry: { at: Date.now() + 30_000, attempt: 2, maxAttempts: 3 },
            reason: "Retrying tool",
          }),
          inboxWaiting("extra-2", {
            group: "comes-back",
            kind: "scheduled",
            checkAt: Date.now() + 60_000,
            retry: null,
            checking: false,
            reason: "Scheduled check",
          }),
          {
            ...inboxWaiting("extra-3", {
              group: "comes-back",
              kind: "event",
              retry: null,
              checking: false,
              reason: "Background listener",
            }),
            pendingResults: 1,
          },
          inboxWaiting("extra-4", {
            group: "comes-back",
            kind: "check",
            checkAt: Date.now() + 90_000,
            retry: null,
            checking: false,
            reason: "Periodic check",
          }),
        ],
      }),
    );
    await expandRunning();

    const finishedFold = page.locator(
      '[data-feed-section="finished"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await finishedFold.count()) > 0) await finishedFold.click();

    const waitingFold = page.locator(
      '[data-feed-section="waiting"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await waitingFold.count()) > 0) await waitingFold.click();

    await assertAgeRowHoverGeometry(
      "inbox-plain",
      page.locator('[data-feed-row="extra-1"] > .ctf-row-surface > .ctf-row-main'),
      { plain: true },
    );
    await page
      .locator('[data-feed-section="failed"] [data-feed-row="error"]')
      .getByRole("button", { name: /^Retry / })
      .waitFor();

    const runningDetail = page.locator(
      '[data-feed-row="active"] > .ctf-row-surface > .ctf-row-detail',
    );

    await runningDetail.waitFor();

    await page.evaluate(() => {
      globalThis.__rowInteractions.splitPointerDowns = [];
    });
    const detailBox = await runningDetail.boundingBox();
    assert.ok(detailBox !== null, "second-line detail box exists on running row");
    await page.mouse.move(detailBox.x + 20, detailBox.y + detailBox.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await frame();

    const secondLineDrags = await page.evaluate(
      () => globalThis.__rowInteractions.splitPointerDowns,
    );

    assert.ok(
      secondLineDrags.length >= 1 && secondLineDrags.every((entry) => entry.threadId === "active"),
      `dragging from second line initiates split drag: ${JSON.stringify(secondLineDrags)}`,
    );

    await page.evaluate(() => {
      globalThis.__rowInteractions.splitPointerDowns = [];
    });
    const failedMain = page.locator('[data-feed-row="error"] > .ctf-row-surface > .ctf-row-main');
    await failedMain.hover({ position: { x: 40, y: 12 } });
    await frame();
    await failedMain
      .locator('[data-need-action="retry"]')
      .dispatchEvent("pointerdown", { bubbles: true, button: 0 });
    await failedMain
      .locator(".cg-row-menu")
      .dispatchEvent("pointerdown", { bubbles: true, button: 0 });

    const humanBody = page.locator('[data-feed-row="human"] .ctf-card-body');

    if ((await humanBody.count()) > 0)
      await humanBody.first().dispatchEvent("pointerdown", { bubbles: true, button: 0 });
    await frame();
    assert.equal(
      await page.evaluate(() => globalThis.__rowInteractions.splitPointerDowns.length),
      0,
      "interactive buttons and card body inside .ctf-row-surface never start split drag",
    );
    checks.push("Dragging from a row second line initiates split drag while controls ignore it");

    const waitMain = (id) =>
      page.locator(`[data-feed-row="${id}"] > .ctf-row-surface > .ctf-row-main`);

    for (const id of ["callback", "extra-4", "extra-3", "extra-2"]) {
      const main = waitMain(id);
      await page.mouse.move(1000, 700);
      await frame();
      const rest = await measureRowGeometry(main);
      assert.equal(rest.ageSlot, null, "Waiting never repeats the last activity age");
      assert.equal(
        rest.timing?.shown ?? false,
        id !== "extra-3",
        "Only dated waits show a countdown",
      );
      assert.equal(
        rest.retryTime?.shown ?? false,
        id === "callback",
        "Only the retry shows warning timing",
      );
      await main.hover({ position: { x: 40, y: 12 } });
      await frame();
      const geometry = await measureRowGeometry(main);
      assert.equal(geometry.timing?.shown ?? false, false, "Timing yields to the menu");
      assert.ok(geometry.menu.shown);
      assert.equal(geometry.title, rest.title);

      for (const mark of geometry.trailing) assert.ok(apart(mark, geometry.menu));

      if (id === "extra-3")
        assert.ok(geometry.trailing.length > 0, "Undated waits keep the reply count");
    }

    const waitingNoChipMain = waitMain("extra-2");
    await waitingNoChipMain.locator(".ct-kids").click();

    const nestedKid = page
      .locator('[data-feed-row="extra-2"] .ctf-kid-row')
      .filter({ has: page.locator('[data-sidebar-thread-id="extra-0"]') })
      .first();

    await nestedKid.waitFor();
    await assertAgeRowHoverGeometry("nested-kid-under-waiting", nestedKid);
    checks.push("Waiting timings clear actions and nested rows keep their age");

    if (process.argv.includes("--row-geometry-only")) await finishRun();
  }

  if (!diagnosticsOnly && !headerOnly && process.argv.includes("--motion-only")) {
    await page.mouse.move(1000, 600);
    await frame();
    const motionSamples = [];

    await page.evaluate(() => {
      globalThis.__rowInteractions.sampleFrames = async (durationMs, collect) => {
        const started = performance.now();
        const samples = [];

        while (performance.now() - started < durationMs) {
          await new Promise(requestAnimationFrame);
          const entry = collect(performance.now() - started);

          if (entry !== undefined) samples.push(entry);
        }

        return samples;
      };
    });

    const showProjectScope = async () => {
      await setScope({ kind: "project", projectId: "row-fixture-project" }, null);
      await page.locator(".ct-space").waitFor();
    };

    const idle = {
      status: "idle",
      runtimeStatus: "idle",
      hasPendingInteraction: false,
      indicator: null,
      indicatorLabel: null,
    };

    const needs = {
      ...idle,
      hasPendingInteraction: true,
      indicator: "waiting-for-input",
      indicatorLabel: "Thread needs user input",
    };

    const running = { ...idle, status: "active", runtimeStatus: "active" };

    const sampleMove = async (id, value, label) => {
      const samples = await page.evaluate(
        async ({ id, value }) => {
          const locate = () => document.querySelector(`[data-sidebar-thread-id="${id}"]`);
          const before = locate().getBoundingClientRect().top;
          const started = performance.now();
          globalThis.__rowInteractions.patch(id, value);
          const positions = [{ at: 0, y: before }];

          while (performance.now() - started < 380) {
            await new Promise(requestAnimationFrame);
            positions.push({
              at: performance.now() - started,
              y: locate().getBoundingClientRect().top,
              moving: locate()
                .closest(".ct-item, .ctf-row")
                .getAnimations()
                .some((animation) => animation.playState === "running"),
            });
          }

          return positions;
        },
        { id, value },
      );

      const start = samples[0].y;
      const end = samples.at(-1).y;
      assert.ok(Math.abs(end - start) > 8, `${label}: state change moves the visible row`);
      assert.ok(
        samples.slice(1).every(({ y }) => Math.abs(y - end) < 1),
        `${label}: row lands in its new place on the next frame`,
      );
      assert.ok(
        samples.every(({ moving }) => moving !== true),
        `${label}: browser runs no row movement animation`,
      );
      motionSamples.push({ label, samples });

      return samples;
    };

    if (motionEvidence !== null)
      await page
        .locator("[data-chat-topics]")
        .screenshot({ path: `${motionEvidence}/motion-before.png` });
    await page.evaluate(() => {
      const events = [];

      const record = (event) => {
        if (event.type === "dragstart") event.preventDefault();
        events.push({
          type: event.type,
          trusted: event.isTrusted,
          prevented: event.defaultPrevented,
        });
      };

      for (const type of ["pointerdown", "pointerup", "dragstart", "dragend"])
        window.addEventListener(type, record);
      globalThis.__rowInteractions.nativeEvents = events;
      globalThis.__rowInteractions.stopNativeCancel = () => {
        for (const type of ["pointerdown", "pointerup", "dragstart", "dragend"])
          window.removeEventListener(type, record);
      };
    });
    const nativeBox = await page.locator('[data-sidebar-thread-id="active"]').boundingBox();
    await page.mouse.move(nativeBox.x + 50, nativeBox.y + nativeBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(nativeBox.x + 65, nativeBox.y + nativeBox.height / 2, { steps: 4 });
    await page.mouse.move(500, 600, { steps: 8 });
    await page.mouse.up();

    const nativeDrag = await page.evaluate(() => {
      globalThis.__rowInteractions.stopNativeCancel();

      return globalThis.__rowInteractions.nativeEvents;
    });

    assert.ok(
      nativeDrag.some(
        ({ type, trusted, prevented }) => type === "dragstart" && trusted && prevented,
      ),
      "The real native drag reaches the host cancellation listener",
    );
    assert.ok(
      nativeDrag.some(({ type, trusted }) => type === "pointerup" && trusted),
      "A canceled native drag finishes through the ordinary pointer release",
    );
    assert.equal(
      nativeDrag.some(({ type }) => type === "dragend"),
      false,
      "Canceled native drag never dispatches dragend",
    );
    await page.mouse.move(1000, 600);
    // Let the intentional pointer-exit order freeze settle before measuring regrouping.
    await page.waitForTimeout(300);
    await sampleMove("active", needs, "Motion after trusted host-canceled drag");
    checks.push("a trusted host-canceled drag leaves automatic placement instant after pointerup");
    await sampleMove("active", running, "Return after native drag");
    await sampleMove("active", needs, "Project state regrouping");
    assert.equal(await row("active").getAttribute("data-state"), "need");
    checks.push("automatic project regrouping lands at once without intermediate positions");
    await sampleMove("active", running, "Project running regrouping");

    const motionInbox = (revision, entries) =>
      fixtureInbox({
        revision,
        inbox: entries,
        running: [],
        waiting: [inboxWaiting("callback", { group: "comes-back" })],
      });

    const human = needsYou("human", "Needs input");

    const finishedRows = [
      inboxEntry("error", { title: "Failed chat" }),
      inboxEntry("pinned", { title: "Pinned chat" }),
    ];

    await setScope({ kind: "inbox" }, null);
    await supplyInbox(
      motionInbox("motion-start", [needsYou("active", "Active chat"), human, ...finishedRows]),
    );
    await page.waitForFunction(() => document.querySelector('[data-feed-row="active"]'));
    await frame();

    const settling = await page.evaluate(
      async ({ value, snapshot }) => {
        const fixture = globalThis.__rowInteractions;
        const locate = () => document.querySelector('[data-sidebar-thread-id="active"]');
        const before = locate().getBoundingClientRect().top;
        let delivered = null;

        fixture.patch("active", value);

        const positions = await fixture.sampleFrames(3000, (elapsed) => {
          if (delivered === null && elapsed >= 300) {
            delivered = elapsed;
            fixture.deliverInbox(snapshot);
          }

          return {
            at: elapsed,
            y: locate().getBoundingClientRect().top,
            moving: locate()
              .closest(".ctf-row")
              .getAnimations()
              .some((animation) => animation.playState === "running"),
          };
        });

        return { before, delivered, positions };
      },
      {
        value: { ...idle, status: "error", indicator: "unread-error" },
        snapshot: motionInbox("motion-settled", [
          human,
          inboxEntry("active", { title: "Active chat" }),
          ...finishedRows,
        ]),
      },
    );

    const settledEnd = settling.positions.at(-1).y;

    assert.ok(
      settling.positions
        .filter(({ at }) => at < settling.delivered)
        .every(({ y }) => Math.abs(y - settling.before) < 1),
      "Inbox rows hold still until the new Inbox snapshot lands",
    );
    assert.ok(
      Math.abs(settledEnd - settling.before) > 8,
      "Inbox rows settle into their new section",
    );
    assert.ok(
      settling.positions.every(
        ({ y }) => Math.abs(y - settling.before) < 1 || Math.abs(y - settledEnd) < 1,
      ),
      "Inbox settling jumps straight to the new section without intermediate positions",
    );
    assert.ok(
      settling.positions.every(({ moving }) => moving !== true),
      "Inbox settling runs no row movement animation",
    );
    motionSamples.push({ label: "Inbox settle", samples: settling.positions });
    assert.equal(await page.locator('[data-feed-row="active"]').getAttribute("data-state"), "done");
    checks.push(
      "Inbox rows hold still until a new snapshot lands, then move across sections at once",
    );

    const resumed = await page.evaluate(
      async ({ value, snapshot }) => {
        const fixture = globalThis.__rowInteractions;
        fixture.patch("active", value);
        fixture.deliverInbox(snapshot);

        return fixture.sampleFrames(4000, (elapsed) => ({
          at: Math.round(elapsed),
          section:
            document
              .querySelector('[data-feed-row="active"]')
              ?.closest("[data-feed-section]")
              ?.getAttribute("data-feed-section") ?? null,
        }));
      },
      {
        value: running,
        snapshot: {
          ...motionInbox("motion-resumed", [human, ...finishedRows]),
          running: [inboxEntry("active", { title: "Active chat", view: "running", card: null })],
        },
      },
    );

    const left = resumed.findIndex(({ section }) => section !== "finished");
    const returns = resumed.slice(left).filter(({ section }) => section === "finished");

    assert.ok(
      left >= 0 && resumed[left].at < 1500,
      "A resumed chat leaves Finished once it settles into open Running",
    );
    assert.equal(resumed.at(-1).section, "run", "A resumed chat ends in open Running");
    assert.deepEqual(
      returns.map(({ at }) => at),
      [],
      "A resumed chat never flashes back into Finished",
    );
    checks.push("a finished chat that resumes leaves Finished once and never flashes back");

    const withHuman = motionInbox("motion-with-human", [human, ...finishedRows]);

    const shifted = await page.evaluate(
      async ({ without, restored }) => {
        const fixture = globalThis.__rowInteractions;
        const feed = document.querySelector(".ctf");
        const rows = () => Array.from(feed.querySelectorAll("[data-feed-row]"));
        const notice = document.createElement("p");
        notice.className = "ct-notice";
        notice.style.height = "120px";
        notice.textContent = "Could not load tags. Chats keep their titles.";

        feed.before(notice);
        fixture.patch("human", { isArchived: true, archivedAt: 9 });
        fixture.deliverInbox(without);

        const frames = await fixture.sampleFrames(1400, () => {
          const top = feed.getBoundingClientRect().top;

          return Math.min(...rows().map((row) => row.getBoundingClientRect().top - top));
        });

        notice.remove();
        fixture.patch("human", { isArchived: false, archivedAt: null });
        fixture.deliverInbox(restored);

        return { rows: rows().length, frames };
      },
      {
        without: motionInbox("motion-shift", finishedRows),
        restored: withHuman,
      },
    );

    assert.ok(shifted.rows > 0, "The Inbox lists rows around the layout shift");
    assert.ok(
      shifted.frames.every((top) => top >= -1),
      `Rows never fly above the Inbox feed when content above it grows: ${Math.min(...shifted.frames)}px`,
    );
    checks.push("a notice above the Inbox in the same frame as a reorder never lifts rows over it");

    await page.locator('[data-feed-row="human"]').waitFor();
    await page.waitForTimeout(1300);

    const scrolling = await page.evaluate(
      async ({ without, restored }) => {
        const fixture = globalThis.__rowInteractions;
        const list = document.querySelector("[data-chat-topics]");
        const rows = () => Array.from(list.querySelectorAll("[data-chat-motion-key]"));
        const moving = [];
        const ghosts = [];

        list.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
        fixture.patch("human", { isArchived: true, archivedAt: 9 });
        fixture.deliverInbox(without);
        await fixture.sampleFrames(600, () => {
          moving.push(rows().filter((row) => row.getAnimations().length > 0).length);
          ghosts.push(list.querySelectorAll("[data-chat-motion-ghost]").length);
        });

        const archived = document.querySelector('[data-feed-row="human"]') === null;
        fixture.patch("human", { isArchived: false, archivedAt: null });
        fixture.deliverInbox(restored);

        return { archived, moving, ghosts };
      },
      {
        without: motionInbox("motion-scroll", finishedRows),
        restored: motionInbox("motion-scroll-restored", [human, ...finishedRows]),
      },
    );

    assert.ok(scrolling.archived, "The reorder lands while the list is being scrolled");
    assert.deepEqual(
      [Math.max(...scrolling.moving), Math.max(...scrolling.ghosts)],
      [0, 0],
      "Rows take a reorder that lands mid-scroll directly, without slides or exit copies",
    );
    checks.push("a reorder that lands while the list scrolls starts no row animations");

    await showProjectScope();
    await patchThread("active", running);
    await page.waitForTimeout(280);
    await row("active").hover();
    const hoveredY = (await row("active").boundingBox()).y;
    await patchThread("active", idle);
    await frame();
    assert.ok(
      Math.abs((await row("active").boundingBox()).y - hoveredY) < 1,
      "A status update keeps the hovered chat under the pointer",
    );
    await page.mouse.move(1000, 600);

    const released = await page.evaluate(() =>
      globalThis.__rowInteractions.sampleFrames(
        500,
        () =>
          document.querySelector('[data-sidebar-thread-id="active"]').getBoundingClientRect().top,
      ),
    );

    const settled = released.at(-1);
    assert.ok(Math.abs(settled - hoveredY) > 1, "The row regroups after pointer exit");
    assert.ok(
      released.every((y) => Math.abs(y - hoveredY) < 1 || Math.abs(y - settled) < 1),
      "Regrouping lands directly without intermediate positions",
    );
    checks.push("hover holds the chat in place until pointer exit, then regroups directly");

    await patchThread("active", running);
    await page.waitForTimeout(280);

    const interrupt = await page.evaluate(
      async ({ needs, running }) => {
        const top = () =>
          document.querySelector('[data-sidebar-thread-id="active"]').getBoundingClientRect().top;

        const start = top();
        globalThis.__rowInteractions.patch("active", needs);
        await new Promise((done) => setTimeout(done, 90));
        const middle = top();
        globalThis.__rowInteractions.patch("active", running);
        await new Promise(requestAnimationFrame);

        return { start, middle, after: top() };
      },
      { needs, running },
    );

    assert.ok(
      Math.abs(interrupt.middle - interrupt.start) > 8,
      "The first rapid change has already placed the row",
    );
    assert.ok(
      Math.abs(interrupt.after - interrupt.start) < 1,
      "The second rapid change returns the row to its place on the next frame",
    );
    await page.waitForTimeout(280);
    checks.push("rapid state changes each land at once");

    const streaming = await page.evaluate(async (needs) => {
      const top = () =>
        document.querySelector('[data-sidebar-thread-id="active"]').getBoundingClientRect().top;

      globalThis.__rowInteractions.patch("active", needs);

      const positions = await globalThis.__rowInteractions.sampleFrames(360, (elapsed) => {
        globalThis.__rowInteractions.patch("callback", {
          experimental_subtitle: String(performance.now()),
        });

        return { at: elapsed, y: top() };
      });

      await new Promise((done) => setTimeout(done, 280));

      return { positions, final: top() };
    }, needs);

    assert.ok(
      streaming.positions.every(({ y }) => Math.abs(y - streaming.final) < 1),
      "The state change lands at once and streaming rerenders never move the row",
    );
    motionSamples.push({
      label: "Streaming updates",
      samples: streaming.positions,
      final: streaming.final,
    });
    checks.push("streaming rerenders keep an instantly placed row still");
    await checkArchiveMotion();

    await patchThread("active", running);
    await page.waitForTimeout(280);

    await page.evaluate(() => {
      const events = [];
      const record = (event) => events.push(event.type);

      for (const type of ["pointerdown", "pointercancel", "pointerup", "dragstart", "dragend"])
        document.addEventListener(type, record, true);
      // A native HTML drag cancels the pointer before the state update.
      const keepPointer = (event) => event.preventDefault();
      document.addEventListener("dragstart", keepPointer, true);
      globalThis.__rowInteractions.pointerEvents = events;
      globalThis.__rowInteractions.stopPointerEvents = () => {
        document.removeEventListener("dragstart", keepPointer, true);

        for (const type of ["pointerdown", "pointercancel", "pointerup", "dragstart", "dragend"])
          document.removeEventListener(type, record, true);
      };
    });
    const dragBox = await row("active").boundingBox();
    await page.mouse.move(dragBox.x + 50, dragBox.y + dragBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(1000, 600);

    const held = await page.evaluate(async (update) => {
      const fixture = globalThis.__rowInteractions;

      const top = () =>
        document.querySelector('[data-sidebar-thread-id="active"]').getBoundingClientRect().top;

      const start = top();
      fixture.patch("active", update);

      // Cover the hover settle window, including the first frame after regrouping.
      const frames = await fixture.sampleFrames(650, top);

      return { start, frames, end: top(), events: [...fixture.pointerEvents] };
    }, needs);

    assert.equal(held.events.includes("pointercancel") || held.events.includes("pointerup"), false);
    assert.ok(Math.abs(held.end - held.start) > 8, "The row regroups while held");
    const moved = held.frames.findIndex((y) => Math.abs(y - held.start) >= 1);
    assert.ok(
      moved >= 0 && held.frames.slice(moved).every((y) => Math.abs(y - held.end) < 1),
      "A held pointer keeps placement direct",
    );
    await page.mouse.up();

    const pointerEvents = await page.evaluate(() => {
      globalThis.__rowInteractions.stopPointerEvents();

      return globalThis.__rowInteractions.pointerEvents;
    });

    assert.ok(
      pointerEvents.includes("pointerdown"),
      "Direct-input check uses actual browser pointer events",
    );
    checks.push("held pointer keeps placement direct");

    await patchThread("active", idle);
    await setScope(null);
    await page.waitForTimeout(280);

    const stroke = await page.evaluate(async () => {
      globalThis.__rowInteractions.ready(["active"]);
      await new Promise(requestAnimationFrame);
      const dot = document.querySelector('[data-sidebar-thread-id="active"] .ct-dot');
      const check = dot.querySelector('[data-tone="success"]');

      return {
        dot: dot.dataset.dot,
        animations: dot
          .getAnimations({ subtree: true })
          .filter(
            (animation) => animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY,
          ).length,
        dasharray: getComputedStyle(check.querySelector("path")).strokeDasharray,
        opacity: getComputedStyle(check).opacity,
      };
    });

    assert.deepEqual(
      stroke,
      { dot: "done", animations: 0, dasharray: "none", opacity: "1" },
      "A completed check shows fully drawn on the next frame without animating",
    );
    checks.push("completion check appears fully drawn at once");

    const completedInbox = (revision) =>
      motionInbox(revision, [
        human,
        inboxEntry("active", { title: "Active chat" }),
        ...finishedRows,
      ]);

    await page.evaluate((snapshot) => {
      const fixture = globalThis.__rowInteractions;
      fixture.scope = { kind: "inbox" };
      fixture.render();
      fixture.deliverInbox(snapshot);
      fixture.patch("active", {});
    }, completedInbox("motion-completed"));
    await page.locator('[data-feed-row="active"]').waitFor();
    assert.equal(
      await page.locator('[data-feed-row="active"] :is(.ct-dot, .ctf-row-mark)').count(),
      0,
      "A completed Inbox row leads with its project icon alone",
    );
    await page.evaluate(
      ({ value, snapshot }) => {
        globalThis.__rowInteractions.patch("active", value);
        globalThis.__rowInteractions.deliverInbox(snapshot);
      },
      {
        value: needs,
        snapshot: motionInbox("motion-needs", [
          needsYou("active", "Active chat"),
          human,
          ...finishedRows,
        ]),
      },
    );
    await page.locator('[data-feed-row="active"][data-state="need"]').waitFor();

    const remounted = await page.evaluate(
      async ({ idle, snapshot }) => {
        const previous = document.querySelector('[data-feed-row="active"]');
        const started = performance.now();
        globalThis.__rowInteractions.patch("active", idle);
        globalThis.__rowInteractions.deliverInbox(snapshot);

        while (
          document.querySelector('[data-feed-row="active"]') === previous &&
          performance.now() - started < 2500
        )
          await new Promise(requestAnimationFrame);

        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const next = document.querySelector('[data-feed-row="active"]');

        return {
          remounted: next !== previous,
          marks: next.querySelectorAll(".ct-dot, .ctf-row-mark").length,
        };
      },
      { idle, snapshot: completedInbox("motion-completed-again") },
    );

    assert.equal(
      remounted.remounted,
      true,
      "Completion changes the Inbox section and remounts the row",
    );
    assert.equal(remounted.marks, 0, "A remounted completed row carries no state mark");
    checks.push("remounted completed Inbox row leads with its project icon alone");
    await showProjectScope();

    if (motionEvidence !== null)
      await page
        .locator("[data-chat-topics]")
        .screenshot({ path: `${motionEvidence}/glyph-complete.png` });

    await page.evaluate(() => globalThis.__rowInteractions.append(80));
    await frame();
    await patchThread("active", running);
    await page.waitForTimeout(60);

    const scrolled = await page.evaluate(async () => {
      const list = document.querySelector(".ct-list");
      list.scrollTop = 1500;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const rows = [...list.querySelectorAll(".ct-item")];

      return {
        count: rows.length,
        moving: rows.some((node) =>
          node.getAnimations().some((animation) => animation.playState === "running"),
        ),
      };
    });

    assert.ok(scrolled.count < 80, "Long list remains virtualized");
    assert.equal(scrolled.moving, false, "Newly realized rows never fly in while scrolling");
    checks.push("scroll realization remains immediate and virtualized");

    const failed = {
      ...idle,
      status: "error",
      indicator: "unread-error",
      indicatorLabel: "Unread thread failed",
    };

    await patchThread("error", idle);
    await page.evaluate(() => {
      document.querySelector(".ct-list").scrollTop = 600;
    });
    await page.waitForTimeout(400);

    const anchored = await page.evaluate(async (failed) => {
      const list = document.querySelector(".ct-list");

      const visible = () => {
        const view = list.getBoundingClientRect();
        const rows = new Map();

        for (const node of list.querySelectorAll(".ct-item[data-chat-motion-key]")) {
          const box = node.getBoundingClientRect();

          if (box.top >= view.top && box.bottom <= view.bottom)
            rows.set(node.dataset.chatMotionKey, box.top - view.top);
        }

        return rows;
      };

      const before = visible();
      const scrollTop = list.scrollTop;
      let drift = 0;
      globalThis.__rowInteractions.patch("extra-70", failed);

      await globalThis.__rowInteractions.sampleFrames(500, () => {
        for (const [key, top] of visible())
          if (before.has(key)) drift = Math.max(drift, Math.abs(top - before.get(key)));
      });

      return { rows: before.size, drift, scrolled: list.scrollTop - scrollTop };
    }, failed);

    assert.ok(anchored.rows > 5, "Rows are visible below the scrolled-away top of the list");
    assert.ok(
      anchored.drift <= 1,
      `Visible rows hold still when a section opens above them: ${anchored.drift}px`,
    );
    checks.push("a section opening above the scrolled viewport keeps visible rows in place");
    await patchThread("extra-70", idle);
    await page.evaluate(() => {
      document.querySelector(".ct-list").scrollTop = 0;
    });
    await patchThread("pinned", { isPinned: false, pinnedAt: null });
    await patchThread("human", idle);

    for (const id of ["active", "callback"]) await patchThread(id, idle);
    await page.waitForTimeout(500);

    const revealed = await page.evaluate(async (failed) => {
      const space = document.querySelector(".ct-space");

      const tops = () =>
        new Map(
          Array.from(space.querySelectorAll(".ct-item[data-chat-motion-key]"), (node) => [
            node.dataset.chatMotionKey,
            node.getBoundingClientRect().top,
          ]),
        );

      const before = tops();
      globalThis.__rowInteractions.patch("extra-5", failed);

      const frames = await globalThis.__rowInteractions.sampleFrames(600, () => {
        const header = space.querySelector('[data-chat-motion-key$=":need"]');

        if (header === null) return undefined;
        const box = header.getBoundingClientRect();
        const inset = getComputedStyle(header).clipPath.match(/-?[\d.]+px/g) ?? [];
        const hidden = Number.parseFloat(inset[2] ?? inset[0] ?? "0");

        return {
          top: box.top,
          height: box.height,
          shown: box.height - hidden,
          now: tops(),
        };
      });

      const last = frames.at(-1);

      const below =
        last === undefined
          ? undefined
          : [...before]
              .filter(([key, top]) => key !== "extra-5" && top >= last.top - 0.5)
              .sort((a, b) => a[1] - b[1])[0]?.[0];

      const final = last?.now ?? new Map();

      const backtrack = Math.max(
        0,
        ...[...before]
          .filter(([key, top]) => key !== "extra-5" && (final.get(key) ?? top) > top + 1)
          .flatMap(([key, top]) => frames.map(({ now }) => top - (now.get(key) ?? top))),
      );

      return {
        frames: frames.length,
        first: space.querySelector(".ct-item[data-first]")?.dataset.chatMotionKey ?? null,
        backtrack,
        partial: frames.some(({ shown, height }) => shown > 1 && shown < height - 1),
        overlap: Math.max(
          ...frames.map(({ top, shown, now }) => top + shown - (now.get(below) ?? Infinity)),
        ),
      };
    }, failed);

    assert.ok(revealed.frames > 0, "A new Needs you section appears at the top of the list");
    assert.ok(
      revealed.first?.endsWith(":need"),
      `The new Needs you section takes the first slot: ${revealed.first}`,
    );
    assert.equal(revealed.partial, false, "The new Needs you header appears whole at once");
    assert.ok(
      revealed.overlap <= 0.5,
      `The new Needs you header never covers the row below it: ${revealed.overlap}px`,
    );
    assert.ok(
      revealed.backtrack <= 1,
      `Rows below never hop back up when the first section changes: ${revealed.backtrack}px`,
    );
    checks.push("a new first section appears whole at once with the rows below it, without hops");
    await patchThread("extra-5", idle);
    await patchThread("human", needs);
    await patchThread("pinned", { isPinned: true, pinnedAt: 5 });
    await page.evaluate(() => {
      document.querySelector(".ct-list").scrollTop = 0;
    });
    await frame();

    if (motionEvidence !== null) {
      await writeFile(
        `${motionEvidence}/motion-samples.json`,
        JSON.stringify(
          { motionSamples, interrupt, scrolled, stroke, remounted, pointerEvents, nativeDrag },
          null,
          2,
        ) + "\n",
      );
      await page
        .locator("[data-chat-topics]")
        .screenshot({ path: `${motionEvidence}/motion-after.png` });
    }
  }

  if (subagentsOnly) {
    await setScope(null);
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;

      const agents = (count) => ({
        activity: {
          workflows: 0,
          backgroundAgents: 0,
          backgroundCommands: 0,
          planMode: 0,
          goals: 0,
          experimental_subagents: count,
        },
      });

      fixture.append(7);
      fixture.patch("active", agents(3));
      fixture.patch("callback", agents(12));
      fixture.patch("human", agents(2));
      fixture.patch("extra-0", { status: "active", isUnread: true, ...agents(1) });
      fixture.patch("extra-1", { status: "active", ...agents(0) });
      fixture.patch("extra-2", { status: "active", parentThreadId: "callback", ...agents(2) });

      for (const [id, parentThreadId] of [
        ["extra-3", "extra-0"],
        ["extra-4", "extra-3"],
        ["extra-5", "extra-1"],
        ["extra-6", "extra-2"],
      ])
        fixture.patch(id, {
          status: "idle",
          runtimeStatus: "idle",
          parentThreadId,
          ...agents(0),
        });
    });

    const rings = async (links) => {
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".ct-dot[data-agents] .ct-dot-ring")].every(
          (ring) => getComputedStyle(ring).width === "15px",
        ),
      );

      return page.locator(links).evaluateAll((elements) =>
        elements.map((link) => {
          const box = (element) => {
            const rect = element.getBoundingClientRect();

            return {
              left: rect.left,
              right: rect.right,
              x: (rect.left + rect.right) / 2,
              y: (rect.top + rect.bottom) / 2,
            };
          };

          const dot = link.querySelector(":scope > .ct-dot");
          const count = dot.querySelector(".ct-dot-count");
          const unread = link.querySelector(":scope > .ct-unread-dot");

          return {
            id: link.dataset.sidebarThreadId,
            label: dot.getAttribute("aria-label"),
            title: dot.getAttribute("title"),
            count: count?.textContent ?? null,
            dot: box(dot),
            ring: box(dot.querySelector(".ct-dot-ring, svg")),
            digits: count === null ? null : box(count),
            unread: unread === null ? null : box(unread),
            neighbor: box(link.querySelector(".ct-row-text, .ctf-kid-title")),
            row: box(link.parentElement),
          };
        }),
      );
    };

    const counted = (rows) =>
      Object.fromEntries(rows.flatMap((row) => (row.count === null ? [] : [[row.id, row.count]])));

    const labelled = (rows) => Object.fromEntries(rows.map((row) => [row.id, row.label]));

    const assertGeometry = (rows) => {
      for (const row of rows) {
        assert.equal(row.title, row.label, `${row.id}: hover title matches the spoken label`);
        assert.ok(Math.abs(row.ring.x - row.dot.x) < 0.5, `${row.id}: ring stays centred`);
        assert.ok(Math.abs(row.ring.y - row.dot.y) < 0.5, `${row.id}: ring stays centred`);
        assert.equal(row.neighbor.left, rows[0].neighbor.left, `${row.id}: title keeps its column`);

        if (row.count === null) continue;
        assert.equal(row.row.right - row.dot.x, 12, "ring stays at the right edge");
        assert.ok(row.neighbor.right <= row.dot.x - 7.5, `${row.id}: ring clears the title`);
        assert.ok(Math.abs(row.digits.x - row.dot.x) < 1, `${row.id}: count sits in the ring`);
        assert.ok(Math.abs(row.digits.y - row.dot.y) < 1, `${row.id}: count sits in the ring`);

        assert.equal(row.unread, null, `${row.id}: working rows hide the unread dot`);
      }
    };

    await row("callback").hover();
    await row("callback").locator(".ct-kids").click();
    await row("extra-2").waitFor();
    const projects = await rings('.ct-row-link[data-chat-depth="0"]');
    const nested = await rings('.ct-row-link[data-chat-depth="1"]');

    assert.deepEqual(counted([...projects, ...nested]), {
      active: "3",
      callback: "16",
      "extra-0": "3",
      "extra-1": "1",
      "extra-2": "3",
    });
    assert.deepEqual(
      { ...labelled(projects), ...labelled(nested) },
      {
        pinned: "Recorded work",
        error: "Unread thread failed",
        human: "Thread needs user input",
        active: "Thread working · 3 subchats and subagents",
        callback: "Thread working · 16 subchats and subagents",
        "extra-2": "Thread working · 3 subchats and subagents",
        "extra-0": "Thread working · 3 subchats and subagents",
        "extra-1": "Thread working · 1 subchat or subagent",
      },
    );
    assertGeometry(projects);
    assertGeometry(nested);
    assert.equal(
      await leadingDot("callback").locator(".ct-dot-count").getAttribute("data-wide"),
      "true",
    );
    checks.push("every working parent counts all nested chats and live subagents in its spinner");
    checks.push("a counted ring stays centred, clears the title and keeps every title column");

    await setScope({ kind: "inbox" });
    await resolveLastInbox(
      inboxSnapshot({
        inbox: ["human", "error", "pinned"].map((id) => inboxEntry(id, { title: id })),
        running: ["active", "callback", "extra-0", "extra-1"].map((id) =>
          inboxEntry(id, { title: id, view: "running", card: null }),
        ),
        waiting: [],
      }),
    );

    if ((await page.locator("[data-feed-running]").getAttribute("aria-expanded")) === "false")
      await page.locator("[data-feed-running]").dispatchEvent("click");

    await setActive(null);
    await frame();

    const callbackKids = page.locator(
      '[data-feed-row="callback"] > .ctf-row-surface > .ctf-row-main .ct-kids',
    );

    if ((await callbackKids.getAttribute("aria-expanded")) === "false") {
      await row("callback").hover();
      await callbackKids.click();
    }

    await page.locator('.ctf-kid[data-sidebar-thread-id="extra-2"]').waitFor();
    const kids = await rings(".ctf-kid");

    for (const id of ["active", "callback", "extra-0", "extra-1"])
      assert.equal(
        await page
          .locator(
            `[data-feed-row="${id}"] > .ctf-row-surface > .ctf-row-main .ctf-row-project > .ctf-orbit`,
          )
          .count(),
        1,
        `${id}: a working Inbox parent carries the project spinner`,
      );
    assert.equal(
      await page.locator(".ctf-row-link .ct-dot-count").count(),
      0,
      "top-level Inbox rows lead with the project mark and carry no count",
    );
    assert.deepEqual(counted(kids), { "extra-2": "3" });
    assert.deepEqual(labelled(kids), {
      "extra-2": "Working: Thread working · 3 subchats and subagents",
    });
    assertGeometry(kids);
    checks.push(
      "Inbox parents carry the project spinner; nested rows show the full count centred inside their spinner",
    );

    const kidCount = () =>
      page.evaluate(
        () =>
          document.querySelector('.ctf-kid[data-sidebar-thread-id="extra-2"] .ct-dot-count')
            ?.textContent ?? null,
      );

    await patchThread("extra-6", { isArchived: true });
    await page.waitForFunction(
      () =>
        document.querySelector('.ctf-kid[data-sidebar-thread-id="extra-2"] .ct-dot-count')
          ?.textContent === "2",
    );
    await patchThread("extra-6", { isArchived: false });
    await page.waitForFunction(
      () =>
        document.querySelector('.ctf-kid[data-sidebar-thread-id="extra-2"] .ct-dot-count')
          ?.textContent === "3",
    );
    assert.equal(await kidCount(), "3");
    checks.push("the spinner count follows subchats entering and leaving the sidebar tree");
    await patchThread("extra-1", { experimental_shelvedAt: 1 });
    await setScope({ kind: "project", projectId: "row-fixture-project" });
    const shelf = page.locator('.ct-section[data-section="shelf"]');

    if ((await shelf.getAttribute("aria-expanded")) === "false") await shelf.click();
    await page.locator('.ct-row-link[data-sidebar-thread-id="extra-1"] .ct-dot-count').waitFor();
    assert.equal(await row("extra-1").locator(".ct-dot").getAttribute("data-agents"), "1");
    checks.push("running shelved parents keep the count in their Projects spinner");
    await patchThread("human", {
      isUnread: true,
      experimental_work: work("needs-you", {
        primary: {
          label: "needs-you",
          reason: { code: "fixture", text: "Needs input while active" },
        },
        activity: [{ id: "turn", label: "The agent is working." }],
      }),
    });
    await setScope({ kind: "inbox" }, null);
    await supplyInbox(
      inboxSnapshot({
        inbox: [
          inboxEntry("callback", { title: "Callback chat" }),
          inboxEntry("pinned", { title: "Pinned chat" }),
        ],
        running: [inboxEntry("human", { title: "Needs input", view: "running", card: null })],
      }),
    );
    await expandRunning();

    const finishedToggle = page.locator(
      '[data-feed-section="finished"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await finishedToggle.count()) > 0) await finishedToggle.click();

    const waitingToggle = page.locator(
      '[data-feed-section="waiting"] .ctf-shelf-toggle[aria-expanded="false"]',
    );

    if ((await waitingToggle.count()) > 0) await waitingToggle.click();
    await page.locator('[data-feed-row="human"] .ctf-orbit').waitFor();

    for (const width of [240, 320, 480]) {
      await page.locator('main[data-omnyo-plugin="chat-topics"]').evaluate((element, width) => {
        element.style.width = `${width}px`;
      }, width);

      const rows = await page.locator(".ctf-row-link").evaluateAll((links) =>
        links.map((link) => {
          const title = link.querySelector(".ctf-title").getBoundingClientRect();

          const indicators = [
            ...link.querySelectorAll(":scope > .ct-dot, :scope > .ctf-row-project"),
          ].map((element) => element.getBoundingClientRect());

          return {
            id: link.dataset.sidebarThreadId,
            width: title.width,
            aligned: indicators.every(
              (box) => Math.abs((box.top + box.bottom - title.top - title.bottom) / 2) < 1,
            ),
          };
        }),
      );

      for (const row of rows) {
        assert.ok(row.aligned, `${width}px ${row.id}: indicators and title stay on one line`);
        assert.ok(
          row.width > 40,
          `${width}px ${row.id}: title keeps readable space (${row.width}px)`,
        );
      }
    }

    checks.push(
      "Inbox titles stay readable beside working, attention and unread indicators at 240, 320 and 480px",
    );
  }

  if (childToggleOnly) {
    await page.evaluate(() => {
      const fixture = globalThis.__rowInteractions;
      fixture.append(4);

      for (const id of ["extra-0", "extra-1"])
        fixture.patch(id, {
          parentThreadId: "active",
          status: "active",
          runtimeStatus: "running",
        });
      fixture.patch("extra-2", {
        parentThreadId: "extra-0",
        status: "active",
        runtimeStatus: "running",
      });
      fixture.patch("extra-3", {
        parentThreadId: "active",
        status: "active",
        runtimeStatus: "running",
        isHidden: true,
      });
      fixture.active = "callback";
      fixture.render();
    });

    for (const surface of ["Projects", "Inbox"]) {
      if (surface === "Inbox") {
        await setScope({ kind: "inbox" }, "callback");
        await resolveLastInbox(
          inboxSnapshot({
            inbox: [inboxEntry("callback", { title: "callback" })],
            running: [inboxEntry("active", { title: "active", view: "running", card: null })],
            waiting: [],
          }),
        );
        await page.locator("[data-feed]").waitFor();
        await expandRunning();

        const finishedToggle = page.locator(
          '[data-feed-section="finished"] .ctf-shelf-toggle[aria-expanded="false"]',
        );

        if ((await finishedToggle.count()) > 0) await finishedToggle.click();
      }

      const link = (id) => page.locator(`[data-sidebar-thread-id="${id}"]`).first();

      const open = async (id) => {
        await link(id).click();
        await frame();
        assert.equal(await activeId(), id, `${surface} opens the clicked chat`);
      };

      const childCount = (id) => page.locator(`[data-sidebar-thread-id="${id}"]`).count();

      const toggle = (id) =>
        surface === "Projects"
          ? page.locator(`.ct-row:has([data-sidebar-thread-id="${id}"]) .ct-kids`).first()
          : page.locator(`[data-feed-row="${id}"] > .ctf-row-surface > .ctf-row-main .ct-kids`);

      assert.equal(await childCount("extra-0"), 0, `${surface} starts with children collapsed`);
      assert.equal(await toggle("active").getAttribute("aria-expanded"), "false");
      assert.match(await toggle("active").getAttribute("aria-label"), /^Show \d+ subchats? of /);
      await open("active");
      assert.equal(
        await childCount("extra-0"),
        0,
        `${surface} keeps children collapsed when the parent opens`,
      );
      await toggle("active").click();
      await link("extra-0").waitFor();
      await link("extra-1").waitFor();
      assert.equal(await toggle("active").getAttribute("aria-expanded"), "true");
      assert.equal(await activeId(), "active", `${surface} toggles subchats without navigating`);
      await open("extra-0");
      assert.equal(await childCount("extra-1"), 1, `${surface} keeps siblings visible`);
      await open("callback");
      assert.equal(
        await childCount("extra-0"),
        1,
        `${surface} keeps a chosen family open after leaving it`,
      );
      await toggle("active").click();
      await frame();
      assert.equal(await childCount("extra-0"), 0, `${surface} collapses the family on demand`);
      checks.push(
        `${surface} expands subchats only on demand, keeps the choice across navigation and collapses on demand`,
      );

      if (surface === "Projects") {
        await toggle("active").click();
        await link("extra-0").waitFor();
        assert.equal(await childCount("extra-2"), 0, "Nested branches start closed");
        await link("extra-0").hover();
        await toggle("extra-0").click();
        await link("extra-2").waitFor();
        await toggle("extra-0").click();
        await frame();
        assert.equal(await childCount("extra-2"), 0, "A nested branch collapses on demand");
        await toggle("active").click();
        await frame();
        checks.push("Projects expands and collapses nested branches independently");
      }

      await setActive("extra-1");
      await link("extra-1").waitFor();
      assert.equal(await link("extra-1").getAttribute("aria-current"), "page");
      await open("callback");
      assert.equal(
        await childCount("extra-0"),
        0,
        `${surface} closes a revealed family after leaving it`,
      );
      checks.push(
        `${surface} reveals a directly routed subchat even after a manual collapse and closes it after leaving`,
      );

      await open("active");
      await setActive("extra-3");
      await frame();
      assert.equal(
        await childCount("extra-0"),
        0,
        `${surface} collapses the previous family while the destination is absent`,
      );
      await patchThread("extra-3", { isHidden: false });
      await link("extra-3").waitFor();
      assert.equal(await link("extra-3").getAttribute("aria-current"), "page");
      assert.equal(
        await childCount("extra-0"),
        1,
        `${surface} reveals the family when the destination arrives`,
      );
      await open("callback");
      await patchThread("extra-3", { isHidden: true });
      checks.push(
        `${surface} collapses for an absent destination and reveals it when the snapshot arrives`,
      );
    }

    await patchThread("active", {
      status: "idle",
      runtimeStatus: "idle",
      experimental_work: work("working"),
    });
    await toggleFeedChildren(page.locator('[data-feed-row="active"]'));
    await page.locator('.ctf-kid[data-sidebar-thread-id="extra-0"]').waitFor();
    const family = page.locator('[data-feed-row="active"]');
    assert.match(
      await family.locator(":scope > .ctf-row-surface .ct-kids").getAttribute("aria-label"),
      /^Hide 2 subchats of /,
    );
    await family.getByText("Waiting on 2 sub-chats", { exact: true }).waitFor();
    assert.equal(await family.locator('.ctf-kid .ct-dot[data-dot="run"]').count(), 2);
    assert.equal(
      await page.locator("[data-feed-row] > .ctf-kids-list ~ .ctf-row-detail").count(),
      0,
      "the working line stays directly under its parent, above the subchats",
    );
    checks.push("The idle parent counts working children above their individual spinners");
  }

  if (process.env.OMNYO_TEST_SCREENSHOT && !childToggleOnly)
    await (subagentsOnly ? page.locator('main[data-omnyo-plugin="chat-topics"]') : page).screenshot(
      {
        path: process.env.OMNYO_TEST_SCREENSHOT,
      },
    );
  await page.evaluate(() => globalThis.__rowInteractions.close());
  console.log(
    JSON.stringify({
      status: "passed",
      checks,
      executedChecks: checks.length,
      mockedSaves: await requestCount(),
      productionWrites: 0,
      bundleSha256: createHash("sha256").update(bundle).digest("hex"),
    }),
  );
} catch (error) {
  console.error(JSON.stringify({ status: "failed", checks, executedChecks: checks.length }));
  throw error;
} finally {
  if (browserServer !== null) await browserServer.kill();
  else await browser.close();
}
