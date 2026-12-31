import { excluded, fileSessionId, sessionHash } from "./exclusions.js";
import type {
  ExperimentalPluginRpcHandlerContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { registerCli } from "./cli.js";
import {
  chatImportRpc,
  LIVE_CHANGED,
  type LiveMachine,
  type LiveSource,
  type HostsOutput,
  type ImportChatInput,
  type ImportChatOutput,
  type PreviewHost,
  type PreviewInput,
  type PreviewOutput,
} from "./contract.js";
import {
  chatImporterHostContract,
  chatImporterHostSignals,
  LIVE_WINDOW_MS,
  type NativeProviderId,
} from "./host-contract.js";
import {
  buildPreview,
  canonicalNativeId,
  chatKey,
  checkTarget,
  claimIndex,
  hostLocalPaths,
  mainRepositoryPaths,
  planChatStatus,
  plannedProjects,
  ProjectPlanner,
  PROJECTS_CHANGED_REASON,
  selectionPlan,
  withRealMainRepository,
  type HostContext,
  type NativeSessionClaim,
  type ProjectRecord,
} from "./service.js";

export const HOST_CALL_TIMEOUT_MS = 120_000;

const CONTEXT_SCAN_DAYS = 1;

const serverConfigSchema = z.object({
  primaryHostId: z.string().min(1).nullable(),
});

export class ChatImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatImportError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ImportProgress {
  projectId: string | null;
  createdProject: boolean;
  omittedTurns: number;
  skippedLines: number;
}

function failed(message: string, progress: ImportProgress): ImportChatOutput {
  return { status: "failed", threadId: null, message, ...progress };
}

function historyNotice(
  omittedTurns: number,
  skippedLines: number,
): string | null {
  const parts: string[] = [];

  if (omittedTurns > 0) {
    parts.push(
      omittedTurns === 1
        ? "The oldest turn was too large to show. The agent still has the full chat."
        : `The ${omittedTurns} oldest turns were too large to show. The agent still has the full chat.`,
    );
  }

  if (skippedLines > 0) {
    parts.push(
      skippedLines === 1
        ? "1 line in the chat file couldn't be read and is left out of the history shown here."
        : `${skippedLines} lines in the chat file couldn't be read and are left out of the history shown here.`,
    );
  }

  return parts.length === 0 ? null : parts.join(" ");
}

interface HostState {
  context: HostContext;
  realPaths: Map<string, string | null>;
}

function clientUser(context: ExperimentalPluginRpcHandlerContext) {
  if (
    context.experimental_caller.kind !== "client" ||
    context.callerSurface !== "app" ||
    !context.experimental_callerUser
  )
    throw new ChatImportError("Open CLI chats in Omnyo.");

  return context.experimental_callerUser.userId;
}

export function createChatImporter(api: PluginApi) {
  const host = api.hosts.experimental_client({
    contract: chatImporterHostContract,
    experimental_signals: chatImporterHostSignals,
  });

  const observers = new Map<
    string,
    { userId: string; paths: Map<string, string> }
  >();

  function changed(hostId: string) {
    const user = observers.get(hostId)?.userId;

    if (user) api.realtime.publish(LIVE_CHANGED, null, { userIds: [user] });
  }

  host.experimental_onSignal("changed", ({ hostId }) => changed(hostId));
  host.experimental_onWorkerExit(({ hostId }) => changed(hostId));

  function exclusions(hostId: string) {
    if (!api.experimental_nativeExclusions)
      throw new ChatImportError(
        "Update Omnyo to verify native session access.",
      );

    return new Set(api.experimental_nativeExclusions(hostId));
  }

  const previewPaths = new Map<string, Map<string, string>>();

  function authorize(
    hostId: string,
    chat: Pick<
      ImportChatInput,
      "providerId" | "sourceProviderThreadId" | "sourcePath"
    > & { forkedFromProviderThreadId?: string | null },
  ) {
    const denied = exclusions(hostId);

    const prior = previewPaths
      .get(hostId)
      ?.get(chatKey(chat.providerId, chat.sourceProviderThreadId));

    if (
      (prior !== undefined && prior !== chat.sourcePath) ||
      excluded(denied, chat)
    )
      throw new ChatImportError("This chat is unavailable. Scan again.");

    return [...denied];
  }

  const states = new Map<string, HostState>();

  async function primaryHostId(): Promise<string | null> {
    const config = serverConfigSchema.parse(await api.sdk.system.config());

    return config.primaryHostId;
  }

  async function hostList(): Promise<PreviewHost[]> {
    const list = await api.sdk.hosts.list({ type: "persistent" });

    return list.map((entry): PreviewHost => ({
      id: entry.id,
      name: entry.name,
      connected: entry.status === "connected",
    }));
  }

  async function hosts(): Promise<HostsOutput> {
    const [primary, list] = await Promise.all([primaryHostId(), hostList()]);

    return { primaryHostId: primary, hosts: list };
  }

  async function resolveHost(
    requested: string | undefined,
  ): Promise<{ host: PreviewHost; hosts: PreviewHost[] }> {
    const [hostId, hosts] = await Promise.all([
      requested ?? primaryHostId(),
      hostList(),
    ]);

    if (hostId === null) {
      throw new ChatImportError(
        "This Omnyo has no machine yet. Connect a machine to look for chats.",
      );
    }

    const selected = hosts.find((entry) => entry.id === hostId);

    if (selected === undefined) {
      throw new ChatImportError(
        `No machine with id ${hostId}. Run \`omnyo machine list\` to see your machines.`,
      );
    }

    if (!selected.connected) {
      throw new ChatImportError(
        `${selected.name} is offline. Connect it to look for its chats.`,
      );
    }

    return { host: selected, hosts };
  }

  async function loadClaims(
    hostId: string,
    providerId: NativeProviderId,
  ): Promise<NativeSessionClaim[]> {
    const response = await api.sdk.threads.experimental_nativeSessionClaims({
      hostId,
      providerId,
    });

    return response.claimed;
  }

  async function listProjects(): Promise<ProjectRecord[]> {
    const projects = await api.sdk.projects.list();

    return projects.map((project) => ({
      id: project.id,
      name: project.name,
      sources: project.sources,
    }));
  }

  async function scan(
    hostId: string,
    days: number,
    nowMs: number,
    resolvePaths: readonly string[],
    method: "scan" | "liveScan" = "scan",
  ) {
    const output = await host.call(
      method,
      {
        days,
        nowMs,
        resolvePaths: [...resolvePaths],
        exclusions: [...exclusions(hostId)],
      },
      {
        hostId,
        timeoutMs: method === "liveScan" ? 20_000 : HOST_CALL_TIMEOUT_MS,
      },
    );

    const realPaths = new Map(states.get(hostId)?.realPaths);

    for (const entry of output.resolvedPaths) {
      realPaths.set(entry.path, entry.realPath);
    }

    const state: HostState = {
      context: { homeDir: output.homeDir, roots: output.roots },
      realPaths,
    };

    states.set(hostId, state);

    const denied = exclusions(hostId);

    return {
      output: {
        ...output,
        chats: output.chats.filter((chat) => !excluded(denied, chat)),
      },
      state,
    };
  }

  async function hostState(
    hostId: string,
    projectPaths: readonly string[],
    method: "scan" | "liveScan" = "scan",
    fileState?: HostState,
  ): Promise<HostState> {
    const known = fileState ?? states.get(hostId);

    const unresolved = projectPaths.filter(
      (path) => known === undefined || !known.realPaths.has(path),
    );

    if (known !== undefined && unresolved.length === 0) return known;

    // SAFETY: A project change during a single-file import must never trigger discovery.
    if (fileState) throw new ChatImportError(PROJECTS_CHANGED_REASON);

    const { state } = await scan(
      hostId,
      CONTEXT_SCAN_DAYS,
      Date.now(),
      unresolved,
      method,
    );

    return state;
  }

  async function projectsOnHost(hostId: string, fileState?: HostState) {
    const projects = await listProjects();

    const state = await hostState(
      hostId,
      hostLocalPaths(projects, hostId),
      "scan",
      fileState,
    );

    return { projects, state };
  }

  async function preview(input: PreviewInput): Promise<PreviewOutput> {
    const { host: selected, hosts } = await resolveHost(input.hostId);

    return previewHost(selected, hosts, input.days, "scan");
  }

  async function previewHost(
    selected: PreviewHost,
    hosts: PreviewHost[],
    days: number,
    method: "scan" | "liveScan",
  ): Promise<PreviewOutput> {
    const nowMs = Date.now();

    const scanned = listProjects().then(async (projects) => ({
      projects,
      scan: await scan(
        selected.id,
        days,
        nowMs,
        hostLocalPaths(projects, selected.id),
        method,
      ),
    }));

    const [{ projects, scan: result }, codexClaims, claudeClaims] =
      await Promise.all([
        scanned,
        loadClaims(selected.id, "codex"),
        loadClaims(selected.id, "claude-code"),
      ]);

    const state = await hostState(
      selected.id,
      mainRepositoryPaths(result.output.chats),
      method,
    );

    const denied = exclusions(selected.id);

    const visible = result.output.chats.filter(
      (chat) => !excluded(denied, chat),
    );

    if (method === "scan")
      previewPaths.set(
        selected.id,
        new Map(
          visible.map((chat) => [
            chatKey(chat.providerId, chat.sourceProviderThreadId),
            chat.sourcePath,
          ]),
        ),
      );

    return buildPreview({
      isVisible: (chat) => !excluded(denied, chat),
      hostId: selected.id,
      hosts,
      days,
      nowMs,
      scan: {
        ...result.output,
        chats: visible,
        resolvedPaths: [...state.realPaths].map(([path, realPath]) => ({
          path,
          realPath,
        })),
      },
      claims: claimIndex({ codex: codexClaims, "claude-code": claudeClaims }),
      projects,
    });
  }

  async function codexFile(
    sourcePath: string,
    requestedHost: string | undefined,
    apply: boolean,
  ) {
    const {
      host: { id: hostId },
    } = await resolveHost(requestedHost);

    const sourceProviderThreadId = fileSessionId("codex", sourcePath);

    if (!sourceProviderThreadId)
      throw new ChatImportError("Choose a Codex rollout JSONL file.");

    const source = {
      providerId: "codex" as const,
      sourcePath,
      sourceProviderThreadId,
      hostId,
    };

    const denied = authorize(hostId, source);
    const projects = await listProjects();

    const [output, claims] = await Promise.all([
      host.call(
        "scan",
        {
          codexFile: sourcePath,
          exclusions: denied,
          resolvePaths: hostLocalPaths(projects, hostId),
        },
        { hostId, timeoutMs: HOST_CALL_TIMEOUT_MS },
      ),
      loadClaims(hostId, "codex"),
    ]);

    const chat = output.chats[0];

    if (
      output.chats.length !== 1 ||
      !chat ||
      chat.client !== "cli" ||
      chat.providerId !== "codex" ||
      chat.sourcePath !== sourcePath ||
      chat.sourceProviderThreadId !== sourceProviderThreadId
    )
      throw new ChatImportError("This Codex CLI chat is unavailable.");
    authorize(hostId, chat);

    const context = { homeDir: output.homeDir, roots: output.roots };

    const realPaths = new Map(
      output.resolvedPaths.map(({ path, realPath }) => [path, realPath]),
    );

    const key = chatKey("codex", sourceProviderThreadId);

    const plan = planChatStatus(
      chat,
      claimIndex({ codex: claims, "claude-code": [] }),
      context,
    );

    if (plan.status !== "ready") return { key, project: null, ...plan };

    const project = new ProjectPlanner(
      plannedProjects(projects, hostId, realPaths),
      context,
    ).target(withRealMainRepository(chat, realPaths));

    if (!apply) return { key, project, ...plan };

    const result = await importChat(
      { ...source, project },
      { context, realPaths },
    );

    return { key, project, ...result };
  }

  async function readSource(
    input: LiveSource,
    signal?: AbortSignal,
    fileState?: HostState,
  ) {
    const { hostId, providerId, sourcePath, sourceProviderThreadId } = input;

    const [read, claims, { projects, state }] = await Promise.all([
      host.call(
        "readChat",
        {
          exclusions: authorize(hostId, input),
          providerId,
          sourcePath,
          sourceProviderThreadId,
        },
        { hostId, timeoutMs: HOST_CALL_TIMEOUT_MS, signal },
      ),
      loadClaims(hostId, providerId),
      projectsOnHost(hostId, fileState),
    ]);

    if (
      (fileState !== undefined && read.summary.client !== "cli") ||
      read.summary.sourcePath !== sourcePath ||
      read.summary.providerId !== providerId ||
      read.summary.sourceProviderThreadId !== sourceProviderThreadId
    )
      throw new ChatImportError("The chat changed. Scan again.");
    authorize(hostId, read.summary);

    const plan = planChatStatus(
      read.summary,
      claimIndex({
        codex: providerId === "codex" ? claims : [],
        "claude-code": providerId === "claude-code" ? claims : [],
      }),
      state.context,
    );

    return { read, plan, projects };
  }

  const livePrefix = (userId: string) =>
    `live-cli/${encodeURIComponent(userId)}/`;

  async function enabled(userId: string, hostId: string) {
    return (await api.storage.kv.get(livePrefix(userId) + hostId)) === true;
  }

  async function setLive(
    input: { hostId: string; enabled: boolean },
    context: ExperimentalPluginRpcHandlerContext,
  ) {
    const userId = clientUser(context);
    const { hostId } = input;
    const key = livePrefix(userId) + hostId;
    const machine = (await hostList()).find((entry) => entry.id === hostId);

    if (input.enabled) {
      if (!machine) throw new ChatImportError("Machine unavailable.");
      exclusions(hostId);
      await api.storage.kv.set(key, true);
    } else {
      if (machine) exclusions(hostId);
      await api.storage.kv.delete(key);

      if (observers.get(hostId)?.userId === userId) observers.delete(hostId);
    }

    api.realtime.publish(LIVE_CHANGED, null, { userIds: [userId] });

    if (!input.enabled && machine?.connected) {
      await host.call("stopLive", {}, { hostId });
    }

    return null;
  }

  async function live(
    _: null,
    context: ExperimentalPluginRpcHandlerContext,
  ): Promise<LiveMachine[]> {
    const userId = clientUser(context);
    const prefix = livePrefix(userId);
    const keys = await api.storage.kv.list(prefix);

    if (!keys.length) return [];

    const hosts = await hostList();

    const machines = await Promise.all(
      keys.map(async (key): Promise<LiveMachine | null> => {
        const hostId = key.slice(prefix.length);
        const machine = hosts.find((entry) => entry.id === hostId);
        const name = machine?.name ?? hostId;

        try {
          if (!machine?.connected)
            throw new ChatImportError("Machine offline.");
          exclusions(hostId);

          if (!(await enabled(userId, hostId))) return null;
          const current = observers.get(hostId);

          const observer =
            current?.userId === userId
              ? current
              : { userId, paths: new Map<string, string>() };

          observers.set(hostId, observer);
          const snapshot = await previewHost(machine, hosts, 1, "liveScan");

          if (observers.get(hostId) !== observer) return null;

          const { targets } = selectionPlan(snapshot, () => false);
          const seen = new Set<string>();
          const paths = new Map<string, string>();

          const chats = snapshot.chats.flatMap((chat) => {
            const project = targets.get(chat.key);
            const canonical = canonicalNativeId(chat.sourceProviderThreadId);

            const id = sessionHash(
              chat.providerId,
              JSON.stringify([hostId, canonical]),
            );

            if (
              !project ||
              chat.client !== "cli" ||
              chat.status !== "ready" ||
              chat.lastMessageAt < snapshot.nowMs - LIVE_WINDOW_MS ||
              seen.has(id)
            )
              return [];
            paths.set(chat.key, chat.sourcePath);
            seen.add(id);

            const {
              providerId,
              sourceProviderThreadId,
              sourcePath,
              title,
              sizeBytes,
              lastMessageAt,
            } = chat;

            return [
              {
                id,
                providerId,
                sourceProviderThreadId,
                sourcePath,
                title,
                sizeBytes,
                lastMessageAt,
                project,
              },
            ];
          });

          observer.paths = paths;

          return { hostId, name, result: { status: "ready", chats } };
        } catch (error) {
          return {
            hostId,
            name,
            result: { status: "unavailable", message: errorMessage(error) },
          };
        }
      }),
    );

    return machines.filter((machine) => machine !== null);
  }

  async function readLive(
    input: LiveSource,
    context: ExperimentalPluginRpcHandlerContext,
  ) {
    const userId = clientUser(context);
    const observer = observers.get(input.hostId);
    const key = chatKey(input.providerId, input.sourceProviderThreadId);

    const check = async () => {
      if (
        observer?.userId !== userId ||
        !(await enabled(userId, input.hostId)) ||
        observers.get(input.hostId) !== observer ||
        observer.paths.get(key) !== input.sourcePath
      )
        throw new ChatImportError("This CLI chat is no longer available.");
    };

    await check();
    await resolveHost(input.hostId);
    const { read, plan } = await readSource(input, context.experimental_signal);
    await check();
    authorize(input.hostId, read.summary);

    if (
      plan.status !== "ready" ||
      read.summary.client !== "cli" ||
      read.summary.lastMessageAt < Date.now() - LIVE_WINDOW_MS
    )
      throw new ChatImportError("This CLI chat is no longer available.");
    const turns = read.turns.slice(-50);

    return {
      turns,
      omittedTurns: read.omittedTurns + read.turns.length - turns.length,
      skippedLines: read.skippedLines,
    };
  }

  async function importChat(
    input: ImportChatInput,
    fileState?: HostState,
  ): Promise<ImportChatOutput> {
    const progress: ImportProgress = {
      projectId: null,
      createdProject: false,
      omittedTurns: 0,
      skippedLines: 0,
    };

    try {
      const { host: selected } = await resolveHost(input.hostId);

      const { read, plan, projects } = await readSource(
        input,
        undefined,
        fileState,
      );

      progress.omittedTurns = read.omittedTurns;
      progress.skippedLines = read.skippedLines;

      if (plan.status === "already-imported" || plan.status === "omnyo-chat") {
        return {
          status: "already-imported",
          threadId: plan.threadId,
          projectId: null,
          createdProject: false,
          message: plan.status === "omnyo-chat" ? plan.reason : null,
          omittedTurns: 0,
          skippedLines: 0,
        };
      }

      if (plan.status !== "ready") {
        return failed(plan.reason ?? "This chat can't be imported.", progress);
      }

      const located = await hostState(
        selected.id,
        mainRepositoryPaths([read.summary]),
        "scan",
        fileState,
      );

      const target = checkTarget(
        withRealMainRepository(read.summary, located.realPaths),
        input.project,
        plannedProjects(projects, selected.id, located.realPaths),
        located.context,
      );

      if (target.kind === "invalid") {
        return failed(PROJECTS_CHANGED_REASON, progress);
      }

      if (target.kind === "existing") {
        progress.projectId = target.projectId;
      } else {
        authorize(selected.id, read.summary);

        const created = await api.sdk.projects.create({
          name: target.name,
          source: {
            type: "local_path",
            hostId: selected.id,
            path: target.path,
          },
        });

        progress.projectId = created.id;
        progress.createdProject = true;
      }

      authorize(selected.id, read.summary);

      const result = await api.sdk.threads.experimental_importNative({
        projectId: progress.projectId,
        hostId: selected.id,
        providerId: input.providerId,
        sourceProviderThreadId: read.summary.sourceProviderThreadId,
        sourcePath: read.summary.sourcePath,
        cwd: read.summary.cwd,
        title: read.summary.title,
        createdAt: read.summary.createdAt,
        lastMessageAt: read.summary.lastMessageAt,
        turns: read.turns,
      });

      changed(selected.id);

      return {
        status: result.kind === "imported" ? "imported" : "already-imported",
        threadId: result.threadId,
        message:
          result.kind === "imported"
            ? historyNotice(read.omittedTurns, read.skippedLines)
            : null,
        ...progress,
      };
    } catch (error) {
      return failed(
        error instanceof ChatImportError
          ? error.message
          : `Couldn't import this chat: ${errorMessage(error)}`,
        progress,
      );
    }
  }

  return { hosts, preview, importChat, codexFile, live, readLive, setLive };
}

export default function chatImporterPlugin(api: PluginApi): void {
  const importer = createChatImporter(api);
  api.rpc.register(chatImportRpc, {
    live: importer.live,
    setLive: importer.setLive,
    readLive: importer.readLive,
    hosts: () => importer.hosts(),
    preview: (input) => importer.preview(input),
    importChat: (input) => importer.importChat(input),
  });
  registerCli(api, importer);
}
