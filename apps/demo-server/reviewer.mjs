import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  api,
  BOOT_PART_PATHS,
  conversationOutline,
  sidebarBootstrap,
  THREADS,
  threadListEntry,
  threadResponse,
  timeline,
} from "./fixtures.mjs";

const COOKIE = "omnyo_review";

const PROJECT = "proj_demo00000001";

const MAX_THREADS = 12;

const MAX_ROWS = 64;

const MAX_RECEIPTS = 128;

const MAX_TEXT = 4000;

const MAX_CAPABILITIES = 8;

const NOTICE =
  "Simulated demo. No AI provider, commands, or files are accessed.";

const PROVIDER = {
  id: "demo",
  pluginId: "demo",
  displayName: "Simulated demo",
  logoUrl: null,
  maintenance: { health: false, usage: false, installation: false },
  capabilities: {
    supportsThreadArchive: true,
    supportsThreadRename: true,
    supportsServiceTier: false,
    supportsNativeUserQuestion: false,
    supportsFork: false,
    supportsSessionRewind: false,
    permissionModes: ["auto"],
    modelCatalogScope: "host",
  },
  composerActions: [],
  completedTurnDisplay: "flat",
  available: true,
};

const EXECUTION = {
  providers: [PROVIDER],
  permissionCeiling: "auto",
  models: [
    {
      id: "demo",
      model: "demo",
      displayName: "Simulated demo",
      description: NOTICE,
      supportedReasoningEfforts: [
        { reasoningEffort: "low", description: NOTICE },
      ],
      defaultReasoningEffort: "low",
      isDefault: true,
    },
  ],
  selectedOnlyModels: [],
  modelLoadError: null,
  modelNotice: {
    providerId: "demo",
    message: NOTICE,
    detail: null,
    until: null,
  },
};

const ok = (body) => ({ status: 200, body });

const error = (status, code, message) => ({
  status,
  body: { error: { code, message } },
});

const digest = (value) => createHash("sha256").update(value).digest("hex");

function textInput(input) {
  if (
    !Array.isArray(input) ||
    input.length === 0 ||
    input.length > 16 ||
    input.some((item) => item?.type !== "text" || typeof item.text !== "string")
  )
    return null;

  const text = input
    .map((item) => item.text)
    .join("\n")
    .trim();

  return text.length > 0 && text.length <= MAX_TEXT ? text : null;
}

export function createReviewerSession() {
  const threads = structuredClone(THREADS);

  for (const thread of threads) {
    for (const row of thread.rows) {
      if (row[0] === "assistant") row[1] = `${NOTICE}\n\n${row[1]}`;

      if (row[0] === "command")
        row[2] = `Simulated tool output; no command ran.\n${row[2]}`;
    }
  }

  const receipts = new Map();
  const tabs = new Map();

  const preferences = structuredClone(
    api({ method: "GET", path: "/api/v1/preferences/ui" }).body,
  );

  const storeId = `review-${randomUUID()}`;
  const listeners = new Set();

  function changed(thread, changes) {
    thread.updatedAt = Date.now();

    for (const listener of listeners)
      listener({ type: "changed", entity: "thread", id: thread.id, changes });
  }

  function send(thread, text) {
    if (thread.rows.length + 2 > MAX_ROWS)
      return error(
        429,
        "demo_limit",
        "This demo thread is full. Start another thread.",
      );
    thread.rows.push(
      ["user", text],
      [
        "assistant",
        `${NOTICE}\n\nYour message was received in this isolated demo session:\n\n${text}`,
      ],
    );
    changed(thread, ["events-appended", "status-changed"]);

    return ok({ ok: true, delivery: "sent" });
  }

  function create(body) {
    if (body?.projectId !== PROJECT && body?.projectId !== "proj_personal")
      return error(400, "demo_project", "Choose a demo project.");

    if (body.providerId !== undefined && body.providerId !== "demo")
      return error(400, "demo_provider", NOTICE);
    const text = textInput(body.input);

    if (text === null)
      return error(
        400,
        "demo_text_only",
        "Enter up to 4,000 characters of text. Attachments are unavailable in this demo.",
      );

    if (threads.length >= MAX_THREADS)
      return error(
        429,
        "demo_limit",
        "This demo session has reached its thread limit.",
      );

    const thread = {
      id: `thr_${randomUUID().replaceAll("-", "")}`,
      projectId: body.projectId,
      title:
        typeof body.title === "string"
          ? body.title.slice(0, 120)
          : text.slice(0, 80),
      minutesAgo: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      rows: [],
    };

    threads.unshift(thread);
    send(thread, text);
    changed(thread, ["thread-created"]);

    return ok(threadResponse(thread, Date.now()));
  }

  function request({
    method,
    path,
    query = new URLSearchParams(),
    serverUrl,
    body,
  }) {
    const read = method === "GET" || method === "HEAD";
    const base = () => api({ method, path, query, serverUrl });

    if (read) {
      if (path === "/api/v1/boot") {
        const result = base();

        if (result?.status !== 200) return result;

        for (const name of Object.keys(result.body.parts))
          result.body.parts[name] = request({
            method,
            path: `/api/v1${BOOT_PART_PATHS[name]}`,
            query: new URLSearchParams(),
            serverUrl,
          });

        return result;
      }

      if (path === "/api/v1/sidebar-bootstrap")
        return ok(
          sidebarBootstrap(
            Date.now(),
            threads.filter((thread) => !thread.archivedAt),
          ),
        );

      if (path === "/api/v1/threads")
        return ok(
          threads
            .filter((thread) =>
              query.get("archived") === "true"
                ? thread.archivedAt
                : !thread.archivedAt,
            )
            .map((thread) => threadListEntry(thread, Date.now())),
        );

      if (path === "/api/v1/system/execution-options") return ok(EXECUTION);

      if (path === "/api/v1/system/providers") return ok([PROVIDER]);

      if (path === "/api/v1/preferences/ui") return ok(preferences);

      if (path === "/api/v1/submissions/contract")
        return ok({ version: 1, storeId });

      if (path === "/api/v1/system/config") {
        const result = base();
        result.body.generalSettings.defaultProviderId = "demo";
        result.body.generalSettings.providerOrder = ["demo"];

        return result;
      }
    }

    if (method === "POST" && path === "/api/v1/submissions") {
      if (
        body?.version !== 1 ||
        body.storeId !== storeId ||
        typeof body.submissionId !== "string" ||
        body.submissionId.length > 128 ||
        !Array.isArray(body.attachments) ||
        body.attachments.length !== 0
      )
        return error(
          400,
          "demo_submission",
          "Use this session's text-only submission contract.",
        );
      const fingerprint = digest(JSON.stringify(body));
      const previous = receipts.get(body.submissionId);

      if (previous)
        return previous.fingerprint === fingerprint
          ? ok({ ...previous.receipt, replayed: true })
          : error(
              409,
              "submission_conflict",
              "This submission identifier was already used.",
            );

      if (receipts.size >= MAX_RECEIPTS)
        return error(
          429,
          "demo_limit",
          "This demo session has reached its message limit.",
        );
      const action = body.action;
      let result;
      let threadId;

      if (action?.kind === "new-thread") {
        result = create(action.thread);
        threadId = result.body.id;
      } else if (action?.kind === "thread-message") {
        const thread = threads.find((item) => item.id === action.threadId);
        const text = textInput(action.message?.input);

        if (!thread)
          return error(404, "thread_not_found", "This thread does not exist.");

        if (text === null)
          return error(
            400,
            "demo_text_only",
            "Enter up to 4,000 characters of text. Attachments are unavailable in this demo.",
          );
        result = send(thread, text);
        threadId = thread.id;
      } else
        return error(
          400,
          "demo_submission",
          "This demo supports new threads and text messages.",
        );

      if (result.status !== 200) return result;

      const receipt = {
        version: 1,
        submissionId: body.submissionId,
        storeId,
        action: action.kind,
        threadId,
        queuedMessageId: `qmsg_${randomUUID()}`,
        acceptedAt: Date.now(),
        replayed: false,
      };

      receipts.set(body.submissionId, { fingerprint, receipt });

      return ok(receipt);
    }

    if (method === "POST" && path === "/api/v1/threads") return create(body);
    const preference = /^\/api\/v1\/preferences\/ui\/([^/]+)$/u.exec(path);

    if (method === "PUT" && preference) {
      const current = preferences.preferences[preference[1]];

      if (!current)
        return error(400, "demo_preference", "This preference is unavailable.");

      if (body?.expectedRevision !== current.revision)
        return error(
          409,
          "revision_conflict",
          "Reload this preference before changing it.",
        );
      current.revision++;
      current.value = body.value;

      return ok(current);
    }

    const match = /^\/api\/v1\/threads\/(thr_[^/]+)(\/.*)?$/u.exec(path);

    if (!match) return base();
    const thread = threads.find((item) => item.id === match[1]);

    if (!thread)
      return error(404, "thread_not_found", "This thread does not exist.");
    const view = match[2] ?? "";

    if (read) {
      if (view === "") return ok(threadResponse(thread, Date.now()));

      if (view === "/timeline") return ok(timeline(thread, Date.now()));

      if (view === "/conversation-outline")
        return ok(conversationOutline(thread, Date.now(), query.get("role")));

      if (view === "/tabs")
        return ok(
          tabs.get(thread.id) ?? {
            revision: 1,
            tabs: [{ id: "thread-info:thread-info:none", kind: "thread-info" }],
          },
        );

      if (view === "/default-execution-options")
        return ok({
          providerId: "demo",
          model: "demo",
          permissionMode: "auto",
          reasoningLevel: "low",
        });

      if (view === "/waits") return ok({ waitingChatIds: [], waits: [] });

      if (
        ["/interactions", "/queued-messages", "/prompt-history"].includes(view)
      )
        return ok([]);
    }

    if (method === "POST" && view === "/messages") {
      const text = textInput(body?.input);

      return text === null
        ? error(400, "demo_text_only", "Enter up to 4,000 characters of text.")
        : send(thread, text);
    }

    if (
      method === "PATCH" &&
      view === "" &&
      typeof body?.title === "string" &&
      body.title.trim().length > 0 &&
      body.title.length <= 120
    ) {
      thread.title = body.title.trim();
      changed(thread, ["title-changed"]);

      return ok(threadResponse(thread, Date.now()));
    }

    const action = {
      "/pin": ["pinnedAt", Date.now(), "pin-state-changed"],
      "/unpin": ["pinnedAt", null, "pin-state-changed"],
      "/archive-all": ["archivedAt", Date.now(), "archived-changed"],
      "/unarchive": ["archivedAt", null, "archived-changed"],
    }[view];

    if (method === "POST" && action) {
      thread[action[0]] = action[1];
      changed(thread, [action[2]]);

      return ok({
        ok: true,
        ...(view === "/archive-all" ? { archivedThreadIds: [thread.id] } : {}),
      });
    }

    if (method === "PUT" && view === "/tabs") {
      const current = tabs.get(thread.id) ?? { revision: 1, tabs: [] };

      if (body?.expectedRevision !== current.revision)
        return error(
          409,
          "revision_conflict",
          "Reload the tabs before changing them.",
        );

      if (
        !Array.isArray(body.tabs) ||
        body.tabs.length > 16 ||
        body.tabs.some(
          (tab) =>
            tab?.kind !== "thread-info" ||
            typeof tab.id !== "string" ||
            tab.id.length > 128,
        )
      )
        return error(
          400,
          "demo_tabs",
          "Only thread information tabs are available in this demo.",
        );
      const next = { revision: current.revision + 1, tabs: body.tabs };
      tabs.set(thread.id, next);
      changed(thread, ["tabs-changed"]);

      return ok(next);
    }

    if (method === "POST" && ["/read", "/unread"].includes(view)) {
      thread.lastReadAt = view === "/read" ? Date.now() : 0;
      changed(thread, ["read-state-changed"]);

      return ok({ ok: true });
    }

    return error(501, "demo_unsupported", NOTICE);
  }

  return {
    request,
    subscribe(listener) {
      if (listeners.size >= 8) return null;
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
}

export function loadReviewerAccess(path) {
  let config;

  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return () => null;
    throw new Error("Invalid reviewer capability configuration.");
  }

  if (
    !Array.isArray(config.capabilities) ||
    config.capabilities.length > MAX_CAPABILITIES
  )
    throw new Error("Invalid reviewer capability configuration.");
  const capabilities = new Map();

  for (const entry of config.capabilities) {
    const expiry = Date.parse(entry.expiresAt);

    if (
      !/^[a-f0-9]{64}$/u.test(entry.sha256) ||
      !Number.isFinite(expiry) ||
      capabilities.has(entry.sha256)
    )
      throw new Error("Invalid reviewer capability configuration.");
    capabilities.set(entry.sha256, { expiry, session: null });
  }

  return (req, path, origin) => {
    const prefix = /^\/review\/([A-Za-z0-9_-]{43})(\/.*)?$/u.exec(path);

    const cookie = String(req.headers.cookie ?? "")
      .split(";")
      .map((item) => item.trim())
      .find((item) => item.startsWith(`${COOKIE}=`))
      ?.slice(COOKIE.length + 1);

    const token = prefix?.[1] ?? cookie;

    if (!token || !/^[A-Za-z0-9_-]{43}$/u.test(token)) return null;
    const entry = capabilities.get(digest(token));

    if (!entry || entry.expiry <= Date.now()) return null;

    if (req.headers.origin && req.headers.origin !== origin) return null;
    entry.session ??= createReviewerSession();

    return {
      session: entry.session,
      path: prefix ? (prefix[2] ?? "/") : path,
      serverUrl: `${origin}/review/${token}`,
      cookie: `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor((entry.expiry - Date.now()) / 1000)}${origin.startsWith("https:") ? "; Secure" : ""}`,
    };
  };
}
