import { CanvasError } from "./lib/errors.ts";
import { layoutBoard, moduleOverlaps } from "./lib/layout.ts";
import { interactiveAuthoring } from "./lib/interactive-authoring.ts";
import {
  describeBoard,
  historyRequestSchema,
  sourcePreview,
  historyPreview,
} from "./lib/agent-presentation.ts";
import { byteRange } from "./lib/byte-range.ts";
import { isAbsolute, relative, resolve } from "node:path";
import {
  cliCommand,
  defineCli,
  PluginCliError,
  type ExperimentalPluginRpcHandlersWithContext,
  type PluginAgentToolContext,
  type PluginApi,
  type MessageDispatchHookContext,
  type PluginCliContext,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { datasetReadSchema, datasetPage } from "./dataset-reader";
import {
  addInputSchema,
  archiveInputSchema,
  composeInputSchema,
  flowLeaves,
  imageInputSchema,
  editInputSchema,
  linkInputSchema,
  mentionProvider,
  nodeMentionItem,
  nodeMentionProvider,
  selectionMentionProvider,
  parseNodeMentionItem,
  rpcContract,
  toolNames,
  updateInputSchema,
  verifyInputSchema,
} from "./contract.ts";
import { CanvasService } from "./lib/service.ts";
import { boundSourceSignature } from "./lib/node-rendering.ts";
import { MediaService } from "./lib/media.ts";
import type { MediaManifest } from "./media-contract.ts";
import { compositionNotes, islandGroups } from "./lib/composition.ts";
import { SourceError, SourceService } from "./lib/sources.ts";
import { boardAddressKey, boardReferenceSchema } from "./board-contract";
import { projectIntegration } from "./project-server";
import { LOCAL_OWNER } from "./access-contract";
import { CanvasAccess, guardRpc } from "./lib/access";
import { CanvasItems } from "./lib/items";
import type { Audience } from "./lib/board-notifications";
import { RenderRegistry } from "./lib/inspection.ts";
import {
  sourceIdSchema,
  sourceInputSchema,
  datasetPushInputSchema,
  sourceCredentialInputSchema,
  type SourceState,
} from "./source-contract.ts";

export { rpcContract } from "./contract.ts";

const guidelines = `- Show actual artifacts, charts and measured results on the board; explanations stay in chat. Use independent HTML/SVG modules with shared Canvas styles, images/videos, code/diffs and deliverable links. Never expose credentials. Do not add goal, status or progress notes: the chat already shows them.
- Resume with canvas_show. Use stable node IDs and sections. Archive superseded nodes.
- Inspect before changing existing modules: canvas_inspect returns authored content, field versions, sources and render evidence. Apply only intended fields with canvas_edit and expectedVersions, then canvas_verify. Missing/stale reports are unverified; open Canvas for current measurements. Human edits are protected. Legacy canvas_update is for agent-owned fields. Use canvas_history, canvas_undo and canvas_redo for attributed, conflict-safe changes.
- For dashboards, use canvas_compose by default after adding independent nodes. Open with one lead takeaway, then group modules into islands: groups with an id and island {title, question, accent}, one reader question each, 3–8 modules, a distinct accent per neighbouring area. Inside an island use flow "bento" (2–4 columns): span the main chart 2, stack short notes beside it, fill every row. Put sources in a quiet footer island with surface "none". Act on the notes compose returns, check each island with canvas_verify({island}), and rearrange one island with canvas_compose({island}). Honor explicit layout requests.
- Design for spatial reading: keep primary evidence and useful comparisons visible. Use pan and zoom to explore. HTML views can show overview, evidence and sources at different zoom levels.
${interactiveAuthoring}
- Use canvas_sources/source/refresh/data for connected, read-only sources and typed module bindings. Keep dates, units, cohorts, provenance and freshness visible. Dataset refreshes preserve authored claims; recheck interpretations when evidence revisions change. Credentials stay in server settings through approved references only. Read the Canvas skill for source and history commands.
- Read the canvas-style skill before composing or polishing a board. Accents identify areas; tone carries status. Module titles state the finding while the island question frames it. Use theme accents and show provenance once per island. Compare experiments side by side and finish with a Result section containing proof/deliverables.`;

const shellFallback = `- CLI fallback: omnyo canvas show; omnyo canvas add --input-stdin with {"nodes":[…]}; omnyo canvas inspect <id>; omnyo canvas edit --input-stdin with {"id":…, "fields":…, "expectedVersions":…}; omnyo canvas verify <id>; omnyo canvas compose --input-stdin with {"composition":…}; omnyo canvas history; omnyo canvas undo [changeId]; omnyo canvas redo [changeId]. Use quoted JSON heredocs. Read the Canvas skill for links, media and source commands.`;

export const instructions = `Canvas is on for this chat: the user sees a board beside the chat transcript. Keep talking in chat as usual, and use the board to show what you are working on and what you achieved. When you change the board, name the nodes you changed in one short line.
${guidelines}
${shellFallback}`;

export const introduction = `Canvas is now on for this chat: a board sits beside the chat transcript. Start it with this reply: read it with canvas_show (it can hold earlier nodes) and add the artifacts and results from the conversation so far. If there are none yet, leave the board empty until the first one exists. Then add each new artifact or result as you work. Keep replying in chat as usual, and name the nodes you changed in one short line.
${guidelines}
${shellFallback}`;

export const offer = `Prefer Canvas for interactive dashboards built or revised during a chat: run omnyo canvas on and add independent HTML nodes, then use omnyo canvas compose with flow groups by default for dashboards. Group modules into question-led islands beneath a lead takeaway; keep sources quiet. Update nodes in place. Small visuals that fit one reply stay inline in chat. Do not create a separate HTML file for a chat dashboard unless the user asks for a file, download or standalone page. Canvas also helps with nonlinear exploration, relationships, branching experiments and visual comparisons. Leave Canvas off for quick questions, linear investigations and routine coding; task length or several deliverables alone do not justify it. When enabled, keep the board current and show the actual work rather than copying chat or tracking status alone. omnyo canvas on prints the board brief; turn it on whenever the user asks for a board. If this chat continues one with a board, run omnyo canvas move-from <that chat>.`;

const json = { json: { type: "boolean", description: "Print structured JSON" } } as const;

function cliThread(chat: string | undefined, context: PluginCliContext): string {
  const id = !chat || chat === "." ? context.threadId : chat;

  if (!id)
    throw new PluginCliError("Name a chat outside an Omnyo thread", { code: "chat_required" });

  return id;
}

function invokingThread(chat: string | undefined, context: PluginCliContext): string {
  const id = cliThread(chat, context);

  if (id !== context.threadId)
    throw new PluginCliError(
      "Run omnyo canvas on inside the chat, or switch on Canvas in that chat's composer, so its agent learns the board",
      { code: "invoking_chat_required" },
    );

  return id;
}

const continuation = /^Continue from @thread:(thr_[a-z0-9]+)\b/;

function continuedChat(context: MessageDispatchHookContext): string | null {
  const { thread } = context;

  if (
    context.attempt !== "start-turn" ||
    thread.status !== "pending" ||
    thread.parentThreadId !== null ||
    thread.visibility !== "visible"
  )
    return null;

  const chat = continuation.exec(context.input.text)?.[1];

  return chat === undefined || chat === thread.id ? null : chat;
}

function hasCanvasMention(context: MessageDispatchHookContext, pluginId: string): boolean {
  const item = `${mentionProvider.provider}:${mentionProvider.id}`;

  return context.input.blocks.some(
    (block) =>
      block.type === "text" &&
      block.mentions.some(
        (mention) =>
          mention.resource.kind === "plugin" &&
          mention.resource.pluginId === pluginId &&
          mention.resource.itemId === item,
      ),
  );
}

async function readMedia(
  api: PluginApi,
  threadId: string,
  path: string,
  signal: AbortSignal | undefined,
) {
  const thread = await api.sdk.threads.get({ threadId });

  if (!thread.environmentId) throw new CanvasError("This chat has no workspace to read from");

  const environment = await api.sdk.environments.get({ environmentId: thread.environmentId });

  if (environment.path === null)
    throw new CanvasError("This chat's workspace has no path to read media from");

  const workspaceRoot = resolve(environment.path);
  const absolute = isAbsolute(path) ? resolve(path) : resolve(workspaceRoot, path);
  const rel = relative(workspaceRoot, absolute);

  if (rel.startsWith("..") || isAbsolute(rel))
    throw new CanvasError("Media path must stay inside this chat's workspace");

  const file = await api.sdk.files.read({
    hostId: environment.hostId,
    rootPath: workspaceRoot,
    path: absolute,
    signal,
  });

  return Buffer.from(file.content, file.contentEncoding);
}

async function guarded<Result>(run: () => Result | Promise<Result>): Promise<Result> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CanvasError || error instanceof SourceError)
      throw new PluginCliError(error.message, { code: "canvas" });

    throw error;
  }
}

export default function plugin(api: PluginApi): void {
  let initializedAccess: CanvasAccess | undefined;
  let initializedItems: CanvasItems | undefined;

  function requireAccess(): CanvasAccess {
    if (!initializedAccess) throw new CanvasError("Canvas access is not ready");

    return initializedAccess;
  }

  const audience: Audience = {
    board: (key) => requireAccess().boardAudience(key),
    project: (projectId) => requireAccess().projectAudience(projectId),
    items: (board) => initializedItems?.publishBoard(board),
    retired: () => initializedItems?.publishRetired(),
  };

  const service = new CanvasService(api, audience);
  const access = new CanvasAccess(api, service);
  initializedAccess = access;
  const items = new CanvasItems(api, access, service);
  initializedItems = items;
  const media = new MediaService(api);

  api.background.service("canvas-media-preparation", {
    start: (signal) => media.prewarm(signal),
    experimental_stopTimeoutMs: 20_000,
  });
  const sources = new SourceService(api, audience);
  const renders = new RenderRegistry();
  const project = projectIntegration(api, service, sources, audience, access);
  const { projects, rpcBoard, agentBoard } = project;

  const boardSelector = { board: boardReferenceSchema.optional() };

  function agentSourceBoard(
    context: PluginAgentToolContext,
    board?: z.infer<typeof boardReferenceSchema>,
  ) {
    const key = agentBoard(context, board, true);
    access.requireWorkspaceOwner(access.resolveActor({ kind: "agent", context }));

    return key;
  }

  const sourceToolSchema = z.union(
    sourceInputSchema.options.map((schema) => schema.extend(boardSelector)),
  );

  function toolBody<Input extends { board?: z.infer<typeof boardReferenceSchema> }>(
    input: Input,
  ): Omit<Input, "board"> {
    const { board: _board, ...body } = input;

    return body;
  }

  function mutateBoard<Change extends { changeId?: string | null }>(
    context: { threadId?: string },
    board: string,
    action: (resolvedBoard: string) => Change,
  ): Change {
    const change = action(board);

    if (context.threadId) projects.recordChange(board, change.changeId, context.threadId);

    return change;
  }

  function requireBoard(threadId: string) {
    const board = service.board(threadId);

    if (board === null)
      throw new CanvasError("Canvas is off. Turn it on before editing or connecting sources.");

    return board;
  }

  function readSources(threadId: string, id?: string) {
    if (id === undefined) return sources.list(threadId).map(sourcePreview);
    const state = sources.get(threadId, id);

    if (!state) throw new SourceError("Source not found");

    return [
      {
        ...sourcePreview(state),
        source: {
          ...state.source,
          definition: sourceInputSchema.parse(state.source.definition),
        },
      },
    ];
  }

  function readDatasetPage(threadId: string, query: z.infer<typeof datasetReadSchema>) {
    requireBoard(threadId);
    const dataset = sources.get(threadId, query.sourceId)?.dataset;

    if (!dataset) throw new SourceError("This source has no dataset yet");

    return datasetPage(dataset, query);
  }

  function mutateAgentBoard<Change extends { changeId?: string | null }>(
    context: Parameters<typeof agentBoard>[0],
    board: z.infer<typeof boardReferenceSchema> | undefined,
    action: (resolvedBoard: string) => Change,
  ): string {
    return JSON.stringify(mutateBoard(context, agentBoard(context, board, true), action));
  }

  function withRequiredSourceBoard<Result>(
    threadId: string,
    action: (board: string) => Result,
  ): Result {
    requireBoard(threadId);

    return action(threadId);
  }

  function withBoardSource<Input extends Parameters<typeof rpcBoard>[0], Result>(
    action: (threadId: string, input: Input) => Result,
  ) {
    return (input: Input) => {
      const threadId = rpcBoard(input);
      requireBoard(threadId);

      return action(threadId, input);
    };
  }

  function cliSelectedBoard(
    options: { chat?: string; section?: string; project?: string },
    context: PluginCliContext,
    write: boolean,
    chatOverride?: string,
  ): string {
    return cliBoard(chatOverride ?? options.chat, context, write, {
      section: options.section,
      project: options.project,
    });
  }

  function cliJson<Result>(run: () => Result | Promise<Result>) {
    return guarded(async () => ({ exitCode: 0, stdout: JSON.stringify(await run()) }));
  }

  function verifyNode(threadId: string, id: string) {
    const inspection = service.inspect(threadId, id);
    const binding = inspection.node.binding;

    const sourceRevision = binding
      ? (sources.get(threadId, binding.sourceId)?.dataset?.revision ?? null)
      : null;

    const verified = renders.verify(
      threadId,
      inspection.node,
      inspection.boardRevision,
      sourceRevision,
    );

    if (binding) {
      const source = sources.get(threadId, binding.sourceId);

      if (!source?.dataset) verified.issues.push("The bound source has no dataset yet.");

      if (source?.source.status === "error")
        verified.issues.push("The source refresh failed; the displayed dataset is historical.");
    }

    for (const sourceId of inspection.node.evidence?.sourceIds ?? []) {
      const revision = sources.get(threadId, sourceId)?.dataset?.revision;

      if (revision === undefined || inspection.node.evidence?.revisions[sourceId] !== revision)
        verified.issues.push(
          `Interpretation needs review: evidence from ${sourceId} changed or is unavailable.`,
        );
    }

    return verified;
  }

  function verifyTarget(threadId: string, { id, island }: z.infer<typeof verifyInputSchema>) {
    if (id !== undefined) return verifyNode(threadId, id);

    if (island !== undefined) return verifyIsland(threadId, island);

    const board = requireBoard(threadId);
    const checks = board.nodes.map((node) => verifyNode(threadId, node.id));

    const rendered = new Map(
      checks.flatMap(({ report, current }) =>
        current && report?.ready && report.mode === "board"
          ? [[report.nodeId, report.bounds] as const]
          : [],
      ),
    );

    const current = rendered.size === board.nodes.length;
    const bounds = current ? rendered : layoutBoard(board, new Map()).nodes;
    const overlaps = moduleOverlaps(bounds);

    const renderIssues = checks.flatMap(({ current, report, issues }) =>
      current && report
        ? issues
            .filter((issue) => !issue.startsWith("Overlaps "))
            .map((issue) => `${report.nodeId}: ${issue}`)
        : [],
    );

    return {
      revision: board.revision,
      current,
      geometry: current ? "rendered" : "estimated",
      unverified: board.nodes.length - rendered.size,
      overlaps,
      issues: [
        ...overlaps.map(([first, second]) => `${first} overlaps ${second}`),
        ...renderIssues.slice(0, 30),
      ],
    };
  }

  function verifyIsland(threadId: string, id: string) {
    const board = requireBoard(threadId);

    const island =
      board.composition === null || board.composition === undefined
        ? undefined
        : islandGroups(board.composition.root).find((entry) => entry.id === id);

    if (island === undefined) throw new CanvasError(`No island has id ${id}`);
    const active = new Set(board.nodes.map((node) => node.id));

    const members = flowLeaves(island)
      .filter((leaf) => active.has(leaf.node))
      .map((leaf) => {
        const verified = verifyNode(threadId, leaf.node);

        return { id: leaf.node, current: verified.current, issues: verified.issues };
      });

    const notes = compositionNotes({
      width: board.composition?.width ?? 1200,
      root: { flow: "column", children: [island] },
    }).filter(
      (note) =>
        note.includes(`“${island.island.title}”`) || note.startsWith(`In ${island.island.title},`),
    );

    return {
      island: id,
      title: island.island.title,
      current: members.length > 0 && members.every((member) => member.current),
      members,
      issues: [
        ...new Set([
          ...members.flatMap((member) => member.issues.map((issue) => `${member.id}: ${issue}`)),
          ...notes,
        ]),
      ],
    };
  }

  function inspect(threadId: string, id: string) {
    const inspection = service.inspect(threadId, id);

    const sourceIds = new Set(
      [inspection.node.binding?.sourceId, ...(inspection.node.evidence?.sourceIds ?? [])].filter(
        (value) => value !== undefined,
      ),
    );

    return {
      ...inspection,
      render: verifyNode(threadId, id),
      sources: sources
        .list(threadId)
        .filter((entry) => sourceIds.has(entry.source.definition.id))
        .map(sourcePreview),
    };
  }

  async function reconcileProjects() {
    const current = await api.sdk.projects.list({ includePersonal: true });
    projects.reconcile(
      current.map((item) => item.id),
      Date.now(),
      (id) => access.threadOwner(id),
    );
  }

  api.background.service("canvas-project-reconciliation", {
    async start(signal) {
      await reconcileProjects();

      if (signal.aborted) return;
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  });
  api.background.schedule("canvas-project-reconciliation", "0 3 * * *", reconcileProjects);

  api.background.schedule("canvas-source-refresh", "* * * * *", () => sources.poll());

  const rpcHandlers: ExperimentalPluginRpcHandlersWithContext<typeof rpcContract> = {
    ...project.rpc,
    "item.get": (input, context) =>
      items.get(access.resolveActor({ kind: "rpc", context, allowPluginRead: true }), input.itemId),
    "item.list": (_input, context) => items.list(access.resolveActor({ kind: "rpc", context })),
    "item.edit": (input, context) =>
      items.edit(access.resolveActor({ kind: "rpc", context }), input),
    "item.comment": (input, context) =>
      items.comment(access.resolveActor({ kind: "rpc", context }), input),
    "item.access.get": (input, context) =>
      items.accessGet(
        access.resolveActor({ kind: "rpc", context }),
        boardAddressKey(input),
        input.nodeId,
      ),
    "item.access.set": (input, context) =>
      items.accessSet(access.resolveActor({ kind: "rpc", context }), input),
    "members.prune": ({ userId }) => access.pruneMember(userId),
    "access.viewer": (_input, context) => {
      const { userId, role } = access.resolveActor({ kind: "rpc", context });

      return { userId, role, membershipGeneration: access.generation(userId) ?? 0 };
    },
    "access.list": (_input, context) => access.list(access.resolveActor({ kind: "rpc", context })),
    "access.get": (input, context) =>
      access.get(access.resolveActor({ kind: "rpc", context }), input.projectId),
    "access.set": async (input, context) => {
      const actor = access.resolveActor({ kind: "rpc", context });

      try {
        const item = await api.sdk.projects.get({ projectId: input.projectId });

        if (!item) throw new CanvasError("Canvas not found");
      } catch (error) {
        if (z.object({ code: z.literal("project_not_found") }).safeParse(error).success)
          throw new CanvasError("Canvas not found");
        throw error;
      }

      projects.ensureCanvas(input.projectId);

      return access.set(actor, input);
    },
    "project.chat.changes": (input) => projects.changesByChat(input.projectId, input.threadId),
    "project.unseen": (input, context) => {
      const actor = access.resolveActor({ kind: "rpc", context });

      if (!access.canAdmin(actor, { projectId: input.projectId })) return { sectionIds: [] };

      const sectionIds = z
        .array(z.object({ id: z.string() }))
        .parse(
          api.storage
            .database()
            .prepare(
              "SELECT r.id FROM canvas_regions r JOIN canvas_threads t ON t.thread_id=r.id WHERE r.project_id=? AND r.archived_at IS NULL AND t.revision>t.seen_revision ORDER BY r.ord,r.id",
            )
            .all(input.projectId),
        )
        .map((row) => row.id);

      return { sectionIds };
    },
    "project.actions": async (input, context) => {
      const actor = access.resolveActor({ kind: "rpc", context });

      if (actor.userId !== LOCAL_OWNER) return [];
      const ids = [...new Set(input.threadIds)];

      if (ids.length === 0) return [];

      const boards = z.array(z.object({ threadId: z.string() })).parse(
        api.storage
          .database()
          .prepare(
            `SELECT DISTINCT thread_id AS threadId FROM nodes WHERE archived=0 AND thread_id IN (${ids.map(() => "?").join(",")})`,
          )
          .all(...ids),
      );

      const available = new Set(boards.map((board) => board.threadId));
      const resolved = projects.linksAndSections(ids);

      const boardIds = ids.filter((threadId) => {
        const section = resolved.get(threadId)?.section ?? null;

        return section === null && available.has(threadId);
      });

      const metadataById = new Map<
        string,
        { projectId: string; title: string | null; titleFallback: string | null }
      >();

      if (boardIds.length > 0) {
        const listed = await api.sdk.threads.list({
          threadIds: boardIds,
          includeHidden: true,
          experimental_includePluginHome: true,
          limit: boardIds.length,
        });

        for (const thread of listed) metadataById.set(thread.id, thread);
      }

      const rows: Array<{
        threadId: string;
        projectId: string;
        boardTitle: string | null;
        link: { sectionId: string | null; chat: boolean } | null;
      }> = [];

      for (const threadId of ids) {
        const entry = resolved.get(threadId);
        const link = entry?.link ?? null;
        const section = entry?.section ?? null;

        if (section !== null) {
          rows.push({
            threadId,
            projectId: section.projectId,
            boardTitle: null,
            link: { sectionId: section.id, chat: link?.role === "spawned" },
          });
          continue;
        }

        if (available.has(threadId)) {
          const thread = metadataById.get(threadId);

          if (thread === undefined) continue;

          rows.push({
            threadId,
            projectId: thread.projectId,
            boardTitle: thread.title ?? thread.titleFallback ?? "Chat board",
            link: link === null ? null : { sectionId: null, chat: link.role === "spawned" },
          });
          continue;
        }

        if (link !== null) {
          rows.push({
            threadId,
            projectId: link.projectId,
            boardTitle: null,
            link: { sectionId: null, chat: link.role === "spawned" },
          });
        }
      }

      return rows;
    },
    "project.view.resolve": (input, context) => {
      const actor = access.resolveActor({ kind: "rpc", context });

      const row = api.storage
        .database()
        .prepare(
          input.projectId === undefined
            ? "SELECT project_id AS projectId,id AS viewId FROM canvas_views WHERE id=?"
            : "SELECT project_id AS projectId,id AS viewId FROM canvas_views WHERE id=? AND project_id=?",
        )
        .get(...(input.projectId === undefined ? [input.viewId] : [input.viewId, input.projectId]));

      if (row === undefined) return null;
      const view = z.object({ projectId: z.string(), viewId: z.string() }).parse(row);

      return access.canRead(actor, { projectId: view.projectId }) ? view : null;
    },
    "project.link": (input, context) => {
      const actor = access.resolveActor({ kind: "rpc", context });

      if (actor.userId !== LOCAL_OWNER) return null;
      const link = projects.link(input.threadId);

      const section = link?.regionId
        ? projects.getSection(link.regionId)
        : projects.getSection(projects.resolveBoard(input.threadId));

      return section === null
        ? null
        : { projectId: section.projectId, sectionId: section.id, title: section.title };
    },
    "project.boardProject": async (input) => {
      const thread = await api.sdk.threads.get({ threadId: input.threadId });

      return { projectId: thread.projectId };
    },
    "project.info": async (input) => {
      const item = await api.sdk.projects.get({ projectId: input.projectId });

      return { name: item.name };
    },
    "project.boards": async (input) => {
      const threads = await api.sdk.threads.list({ projectId: input.projectId, limit: 500 });

      if (threads.length === 0) return [];
      const ids = threads.map((thread) => thread.id);

      const counts = z
        .array(z.object({ threadId: z.string(), nodeCount: z.number(), updatedAt: z.number() }))
        .parse(
          api.storage
            .database()
            .prepare(
              `SELECT thread_id AS threadId,COUNT(*) AS nodeCount,MAX(updated_at) AS updatedAt FROM nodes WHERE archived=0 AND thread_id IN (${ids.map(() => "?").join(",")}) GROUP BY thread_id`,
            )
            .all(...ids),
        );

      const byId = new Map(threads.map((thread) => [thread.id, thread]));

      return counts.flatMap((row) => {
        const thread = byId.get(row.threadId);

        return thread === undefined || projects.link(thread.id) !== null
          ? []
          : [{ ...row, title: thread.title ?? thread.titleFallback ?? "Chat board" }];
      });
    },
    "render.report": (input) => {
      const key = rpcBoard(input);

      if (
        input.reports.some((report) => report.sectionId !== undefined && report.sectionId !== key)
      )
        throw new CanvasError("Render report belongs to another section");

      return { accepted: renders.report(key, input.reports, requireBoard(key).nodes) };
    },
    "node.verify": (input) => verifyNode(rpcBoard(input), input.id),
    "node.inspect": (input) => service.inspect(rpcBoard(input), input.id),
    "node.add": (input) => service.add(rpcBoard(input), input.nodes, "human"),
    "node.edit": (input) => {
      const threadId = rpcBoard(input);
      const { board: _board, threadId: _threadId, ...edit } = input;

      return service.edit(threadId, edit, "human");
    },
    "node.duplicate": (input) => service.duplicate(rpcBoard(input), input.id, "human"),
    "board.link": (input) => {
      if (
        input.expectedRevision !== undefined &&
        requireBoard(rpcBoard(input)).revision !== input.expectedRevision
      )
        throw new CanvasError("The board changed. Review the current connections before saving.");

      return service.link(
        rpcBoard(input),
        input.from,
        input.to,
        input.label,
        input.remove === true,
        "human",
        input.expectedRevision,
      );
    },
    "board.history": (input) => service.history(rpcBoard(input)),
    "board.historySummary": (input) =>
      service.historySummary(rpcBoard(input), input.limit, input.offset),
    "board.historyDetail": (input) => service.historyDetail(rpcBoard(input), input.changeId),
    "board.undo": (input) => service.undo(rpcBoard(input), input.changeId, "human"),
    "board.redo": (input) => service.redo(rpcBoard(input), input.changeId, "human"),
    "source.list": withBoardSource((threadId) => ({ sources: sources.list(threadId) })),
    "source.put": withBoardSource((threadId, input) => sources.upsert(threadId, input.source)),
    "source.refresh": withBoardSource((threadId, input) => sources.refresh(threadId, input.id)),
    "source.pause": withBoardSource((threadId, input) =>
      sources.pause(threadId, input.id, input.paused),
    ),
    "source.push": withBoardSource((threadId, input) => sources.push(threadId, input)),
    "source.credential": withBoardSource((threadId, input) =>
      sources.importCredential(threadId, input),
    ),
    "mode.get": (input, context) => {
      const actor = access.resolveActor({ kind: "rpc", context });
      const key = boardAddressKey(input);

      if (!access.canRead(actor, { board: key }))
        return { canvas: false, unseen: false, startedBy: null, movedTo: null };
      const status = service.status(key);

      return status.canvas ? service.status(rpcBoard(input)) : status;
    },
    "mode.off": (input) => {
      const literal = boardAddressKey(input);

      if (literal.startsWith("sec_"))
        throw new CanvasError("Archive a project section instead of turning its board off");

      return service.disable(literal);
    },
    "workspace.get": async (input) => {
      const thread = await api.sdk.threads.get({ threadId: input.threadId });

      if (!thread.environmentId) return { environmentId: null, hostId: null };

      const environment = await api.sdk.environments.get({ environmentId: thread.environmentId });

      return { environmentId: environment.id, hostId: environment.hostId };
    },
    "board.get": (input) => ({ board: service.board(rpcBoard(input)) }),
    "board.batch": (input, context) => {
      const actor = access.resolveActor({ kind: "rpc", context });
      const includeSources = input.includeSources !== false;
      const includeMedia = input.includeMedia !== false;
      const seenAssets = new Set<string>();

      const entries: Array<{
        key: string;
        board: ReturnType<typeof service.board>;
        sources?: SourceState[];
      }> = [];

      const mediaEntries: Array<{ assetId: string; manifest: MediaManifest }> = [];

      for (const reference of input.boards) {
        const key = boardAddressKey({ board: reference });

        if (!access.canRead(actor, { board: key })) {
          entries.push({ key, board: null });
          continue;
        }

        const resolved = rpcBoard({ board: reference });
        const board = service.board(resolved);

        const batchSources =
          includeSources && board !== null && boundSourceSignature(board.nodes) !== ""
            ? sources.list(resolved)
            : undefined;

        if (includeMedia && board !== null) {
          for (const node of board.nodes) {
            if (node.kind !== "image" || node.assetId === null || seenAssets.has(node.assetId))
              continue;

            seenAssets.add(node.assetId);
            const manifest = media.manifest(node.assetId);

            if (manifest !== null) mediaEntries.push({ assetId: node.assetId, manifest });
          }
        }

        entries.push(
          batchSources === undefined ? { key, board } : { key, board, sources: batchSources },
        );
      }

      return { entries, media: mediaEntries };
    },
    "board.compose": (input) => service.compose(rpcBoard(input), input, "human"),
    "board.markSeen": (input) => service.markSeen(rpcBoard(input), input.revision),
    "node.move": (input) => service.move(rpcBoard(input), input.id, input.position, "human"),
    "node.pin": (input) => service.pin(rpcBoard(input), input.id, input.pinned, "human"),
    "node.archive": (input) => service.archive(rpcBoard(input), [input.id], "human"),
  };

  api.rpc.register(rpcContract, guardRpc(access, projects, rpcHandlers));

  api.ui.registerMentionProvider({
    id: mentionProvider.provider,
    label: "Display",
    search: () => [],
    resolve: () => ({ context: introduction }),
  });

  api.ui.registerMentionProvider({
    id: "conversation",
    label: "Canvas conversation",
    search: () => [],
    resolve: (itemId) => {
      const { nodeId: id } = parseNodeMentionItem(itemId);

      return {
        context: `This prompt belongs to Canvas conversation ${id}. Your answer appears connected to this prompt in its fenced board region. Continue using this chat's context and tools. When referring to another board module, use a Markdown link [module title](#canvas-node-MODULE_ID), replacing MODULE_ID with its exact existing node id. Link each module you edit so the user can move to it. Keep the conversation node in place.`,
      };
    },
  });

  function resolveNodeMention(itemId: string) {
    const { threadId: key, nodeId } = parseNodeMentionItem(itemId);
    const board = key.startsWith("sec_") ? `, board ${JSON.stringify({ sectionId: key })}` : "";

    return {
      context: `The user mentioned Canvas node ${JSON.stringify(nodeId)} on board ${key}. Read it with canvas_inspect (id ${JSON.stringify(nodeId)}${board}) before you answer or edit; that tool checks that this chat may open the canvas.`,
    };
  }

  api.ui.registerMentionProvider({
    id: selectionMentionProvider,
    label: "Canvas",
    search: () => [],
    resolve: resolveNodeMention,
  });

  api.ui.registerMentionProvider({
    id: nodeMentionProvider,
    label: "Board",
    search: (context) => {
      if (context.threadId === null || !access.isWorkspaceOwnerChat(context.threadId)) return [];
      const actor = access.resolveActor({ kind: "agent", context: { threadId: context.threadId } });

      if (!access.canRead(actor, { board: context.threadId })) return [];

      const board = service.board(projects.resolveBoard(context.threadId));

      if (board === null) return [];

      const query = context.query.toLowerCase();

      return board.nodes
        .filter((node) => `${node.id} ${node.title ?? ""}`.toLowerCase().includes(query))
        .slice(0, 20)
        .map((node) => ({
          id: nodeMentionItem(board.threadId, node.id),
          title: node.title ?? node.id,
          subtitle: `${node.section} · ${node.kind}`,
          icon: "GridView",
        }));
    },
    resolve: resolveNodeMention,
  });

  function carryBoard(context: MessageDispatchHookContext) {
    const from = continuedChat(context);

    if (from === null || !access.isWorkspaceOwnerChat(from)) return;
    const to = context.thread.id;

    try {
      if (projects.inheritLink(from, to) !== null) {
        service.enable(to, "agent");

        return;
      }

      if (service.hasLiveBoard(from)) service.moveBoard(from, to, () => sources.move(from, to));
    } catch (error) {
      api.log.warn(
        `Canvas kept the board in ${from} instead of moving it to ${to}: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }

  function returnBoard(threadId: string) {
    try {
      const home = service.returnTarget(threadId);

      if (home !== null) service.returnBoard(threadId, home, () => sources.move(threadId, home));
    } catch (error) {
      api.log.warn(
        `Canvas could not return the board of deleted chat ${threadId}: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }

  api.experimental_hooks.on("message.dispatch", async (context) => {
    if (!access.isWorkspaceOwnerChat(context.thread.id)) return { action: "proceed" };
    await project.ensureCanvasChat(context.thread);
    carryBoard(context);

    if (hasCanvasMention(context, api.pluginId)) service.enable(context.thread.id, "user");

    return { action: "proceed" };
  });

  api.agents.configure((context) => {
    if (!access.isWorkspaceOwnerChat(context.thread.id)) return { tools: [], skills: [] };
    const brief = project.brief(context.thread.id);

    if (brief !== null)
      return {
        tools: [
          ...Object.values(toolNames),
          "canvas_project",
          "canvas_section",
          "canvas_view",
          "canvas_project_add",
        ],
        skills: ["canvas", "canvas-style"],
        instructions: brief,
      };

    if (service.isCanvas(context.thread.id))
      return { tools: Object.values(toolNames), skills: ["canvas", "canvas-style"], instructions };

    return {
      tools: [],
      skills: [],
      instructions:
        projects.get(context.project.id).revision > 0
          ? `${offer} This project has a canvas. Read it with omnyo canvas project show; join before writing with omnyo canvas project join.`
          : offer,
    };
  });

  api.agents.registerTool({
    name: toolNames.inspect,
    description:
      "Inspect one selected module: complete authored content, current field versions, connected source data and current/stale render measurements.",
    parameters: z
      .object({ id: z.string().min(1).max(40) })
      .strict()
      .extend(boardSelector),
    execute: (input, context) =>
      JSON.stringify(inspect(agentBoard(context, input.board, false), input.id)),
  });
  api.agents.registerTool({
    name: toolNames.edit,
    description:
      "Apply a guarded, undoable edit using expectedVersions returned by canvas_inspect. Only touched fields change; stale or human-protected fields require a fresh inspection.",
    parameters: editInputSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      mutateAgentBoard(context, input.board, (resolvedBoard) =>
        service.edit(resolvedBoard, toolBody(input), "agent"),
      ),
  });
  api.agents.registerTool({
    name: toolNames.verify,
    description:
      "With no arguments, check the whole board for overlaps and report whether geometry is rendered or estimated. Use id or island for detailed render checks. Missing or stale renders stay unverified.",
    parameters: verifyInputSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      JSON.stringify(verifyTarget(agentBoard(context, input.board, false), input)),
  });
  api.agents.registerTool({
    name: toolNames.history,
    description:
      "Read the latest10 attributed edits with bounded field summaries; request changeId for full paged field detail.",
    parameters: historyRequestSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      JSON.stringify(
        historyPreview(service.history(agentBoard(context, input.board, false)), input),
      ),
  });

  for (const action of ["undo", "redo"] as const)
    api.agents.registerTool({
      name: toolNames[action],
      description: `${action === "undo" ? "Undo" : "Redo"} one authored change without overwriting later work. Same-field conflicts fail visibly.`,
      parameters: z.object({ changeId: z.string().optional() }).strict().extend(boardSelector),
      execute: (input, context) =>
        mutateAgentBoard(context, input.board, (resolvedBoard) =>
          service[action](resolvedBoard, input.changeId, "agent"),
        ),
    });
  api.agents.registerTool({
    name: toolNames.sources,
    description:
      "List source metadata and freshness with small dataset previews. Supply id to read one complete saved source definition for editing. Protected credentials are never returned.",
    parameters: z.object({ id: sourceIdSchema.optional() }).strict().extend(boardSelector),
    execute: (input, context) =>
      JSON.stringify(
        withRequiredSourceBoard(agentBoard(context, input.board, false), (board) =>
          readSources(board, input.id),
        ),
      ),
  });
  api.agents.registerTool({
    name: toolNames.source,
    description:
      "Configure a read-only API or agent-pushed dataset source. Default interval0 is manual; positive intervals enable bounded polling. Declare source windows, units and cohorts.",
    parameters: sourceToolSchema,
    execute: (input, context) =>
      JSON.stringify(
        withRequiredSourceBoard(agentSourceBoard(context, input.board), (board) =>
          sourcePreview(sources.upsert(board, sourceInputSchema.parse(toolBody(input)))),
        ),
      ),
  });
  api.agents.registerTool({
    name: toolNames.refresh,
    description:
      "Refresh a configured source once. Preserves authored titles, layout and interpretations. Failures retain explicitly historical data.",
    parameters: z
      .object({ id: z.string().min(1).max(40) })
      .strict()
      .extend(boardSelector),
    execute: async (input, context) =>
      JSON.stringify(
        await withRequiredSourceBoard(agentSourceBoard(context, input.board), async (board) =>
          sourcePreview(await sources.refresh(board, input.id, context.signal)),
        ),
      ),
  });
  api.agents.registerTool({
    name: toolNames.dataset,
    description:
      "Read a source dataset with explicit bounded pagination and selected columns. Supply expectedRevision on later pages to avoid mixing refreshed data.",
    parameters: datasetReadSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      JSON.stringify(readDatasetPage(agentBoard(context, input.board, false), input)),
  });
  api.agents.registerTool({
    name: toolNames.data,
    description:
      "Publish bounded scalar rows into a manual source from any authorized collector. Values stay separate from authored board state; provenance is required for meaningful comparison.",
    parameters: datasetPushInputSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      JSON.stringify(
        withRequiredSourceBoard(agentSourceBoard(context, input.board), (board) =>
          sourcePreview(sources.push(board, toolBody(input))),
        ),
      ),
  });
  api.agents.registerTool({
    name: toolNames.credential,
    description:
      "Import an approved 1Password reference (op://vault/item/field) into server-only source settings through the local 1Password CLI. Accepts references only; returns no credential. The slot's approved reference and HTTPS origin must already be set in Canvas settings.",
    parameters: sourceCredentialInputSchema.safeExtend(boardSelector),
    execute: async (input, context) =>
      JSON.stringify(
        await withRequiredSourceBoard(agentSourceBoard(context, input.board), (board) =>
          sources.importCredential(board, toolBody(input)),
        ),
      ),
  });
  api.agents.registerTool({
    name: toolNames.show,
    description: "Read this chat's Canvas board: sections, node ids, kinds, states and links.",
    parameters: z.object({}).strict().extend(boardSelector),
    execute: (input, context) =>
      describeBoard(service.board(agentBoard(context, input.board, false))),
  });
  api.agents.registerTool({
    name: toolNames.add,
    description:
      "Add 1–20 nodes to this chat's Canvas board. Give each a short stable id, a section and optionally after (order after that node).",
    parameters: addInputSchema.safeExtend(boardSelector),
    presentation: {
      label: { pending: "Adding to the board", completed: "Added to the board" },
      icon: { glyph: "GridView" },
    },
    execute: (input, context) =>
      mutateAgentBoard(context, input.board, (resolvedBoard) =>
        service.add(resolvedBoard, input.nodes),
      ),
  });
  api.agents.registerTool({
    name: toolNames.update,
    description:
      "Update agent-owned fields in place. Human-owned fields require canvas_inspect then canvas_edit with current expectedVersions. Prefer that guarded workflow for existing modules.",
    parameters: updateInputSchema.safeExtend(boardSelector),
    presentation: {
      label: { pending: "Updating the board", completed: "Updated the board" },
      icon: { glyph: "GridView" },
    },
    execute: (input, context) =>
      mutateAgentBoard(context, input.board, (resolvedBoard) =>
        service.update(resolvedBoard, updateInputSchema.parse(toolBody(input))),
      ),
  });
  api.agents.registerTool({
    name: toolNames.compose,
    description:
      "Arrange existing nodes. Send composition for the whole board (nested row, column, wrap or bento groups; islands are groups with id and island {title, question, accent}), or island to replace or add one island in place (after positions a new one). Returns design notes to act on. composition null restores sections; resetPositions clears referenced manual placement.",
    parameters: composeInputSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      mutateAgentBoard(context, input.board, (resolvedBoard) =>
        service.compose(resolvedBoard, toolBody(input)),
      ),
  });
  api.agents.registerTool({
    name: toolNames.link,
    description:
      "Connect two nodes on this chat's Canvas board with an optional short label, or remove the link.",
    parameters: linkInputSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      mutateAgentBoard(context, input.board, (resolvedBoard) =>
        service.link(
          resolvedBoard,
          input.from,
          input.to,
          input.label,
          input.remove === true,
          "agent",
          input.expectedRevision,
        ),
      ),
  });
  api.agents.registerTool({
    name: toolNames.archive,
    description: "Hide superseded nodes from this chat's Canvas board.",
    parameters: archiveInputSchema.safeExtend(boardSelector),
    execute: (input, context) =>
      mutateAgentBoard(context, input.board, (resolvedBoard) =>
        service.archive(resolvedBoard, input.ids),
      ),
  });
  api.agents.registerTool({
    name: toolNames.image,
    description:
      "Store an image or video (PNG, JPEG, GIF, WebP, MP4, MOV or WebM, 20 MiB) from the workspace (relative or absolute path) and add it to this chat's Canvas board as a wide image or video node.",
    parameters: imageInputSchema.safeExtend(boardSelector),
    presentation: {
      label: { pending: "Adding media to the board", completed: "Added media to the board" },
      icon: { glyph: "Image" },
    },
    async execute(input, context) {
      const { path, ...node } = toolBody(input);
      agentBoard(context, input.board, true);
      const bytes = await readMedia(api, context.threadId, path, context.signal);
      const board = agentBoard(context, input.board, true);

      const result = mutateBoard(context, board, (resolvedBoard) =>
        service.addMedia(resolvedBoard, bytes, node),
      );

      const assetId = service.board(board)?.nodes.find((entry) => entry.id === result.id)?.assetId;

      if (assetId && media.isImage(assetId)) await media.prepare(assetId);

      return JSON.stringify(result);
    },
  });

  api.http.route("GET", "/asset-info", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const actor = access.resolveActor({ kind: "http", context: c });

    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const id = c.req.query("id") ?? "";

    if (!/^[a-f0-9]{64}$/u.test(id)) return c.json({ error: "Invalid asset ID" }, 400);

    if (!access.canReadAsset(actor, id) || !media.exists(id))
      return c.json({ error: "Asset not found" }, 404);

    try {
      const manifest = await media.prepare(id);

      if (!access.canReadAsset(actor, id)) return c.json({ error: "Asset not found" }, 404);

      return c.json(manifest, 200, {
        "Cache-Control": "private, no-store",
      });
    } catch (error) {
      api.log.warn(
        JSON.stringify({
          message: "Canvas image preview could not be prepared",
          assetId: id,
          detail: error instanceof Error ? error.message : "Image preparation failed",
        }),
      );

      return c.json({ error: "Image preview could not be prepared. Try again." }, 503);
    }
  });

  api.http.route("GET", "/asset", (c) => {
    c.header("Cache-Control", "private, no-store");
    const actor = access.resolveActor({ kind: "http", context: c });

    if (!actor) return c.text("Authentication required", 401);
    const id = c.req.query("id") ?? "";

    if (!/^[a-f0-9]{64}$/u.test(id)) return c.text("Invalid asset ID", 400);

    if (!access.canReadAsset(actor, id)) return c.text("Asset not found", 404);

    const width = c.req.query("width");

    if (width !== undefined && !/^[1-9][0-9]{0,4}$/u.test(width))
      return c.text("Invalid image width", 400);
    const requestedWidth = width === undefined ? undefined : Number(width);
    const metadata = service.assetMetadata(id, requestedWidth);

    if (metadata === null) return c.text("Asset not found", 404);

    const headers = {
      "Content-Type": metadata.mime,
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
      "Content-Disposition": "inline",
    };

    const total = metadata.byteLength;
    const range = byteRange(c.req.header("range"), total);

    if (range === "unsatisfiable")
      return new Response(null, {
        status: 416,
        headers: { ...headers, "Content-Range": `bytes */${total}` },
      });

    const asset = service.asset(id, range, requestedWidth);

    if (asset === null) return c.text("Asset not found", 404);

    return new Response(new Uint8Array(asset.content), {
      status: range === null ? 200 : 206,
      headers:
        range === null
          ? headers
          : { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${total}` },
    });
  });

  api.events.on("thread.created", async ({ thread }) => project.ensureCanvasChat(thread));

  for (const event of ["thread.archived", "thread.unarchived"] as const)
    api.events.on(event, ({ thread }) => {
      const link = projects.link(thread.id);

      if (link?.role === "spawned")
        projects.resolveChat({
          projectId: link.projectId,
          threadId: thread.id,
          resolved: event === "thread.archived",
          actor: "system",
        });
    });

  api.events.on("thread.deleted", ({ thread }) => {
    if (projects.removeThread(thread.id)) {
      service.remove(thread.id);

      return;
    }

    returnBoard(thread.id);
    sources.remove(thread.id);
    service.remove(thread.id);
  });

  function cliBoard(
    chat: string | undefined,
    context: PluginCliContext,
    write = false,
    selection?: { section?: string; project?: string },
  ): string {
    const actor = access.resolveActor({ kind: "cli", context });

    const key = projects.resolveBoard(
      selection?.section ? { sectionId: selection.section } : cliThread(chat, context),
    );

    access.requireBoard(actor, key, write ? "edit" : "view");

    if (
      write &&
      selection?.section === undefined &&
      context.threadId &&
      projects.link(context.threadId)?.regionId === null
    )
      throw new CanvasError("Create a project section first, then add modules to it");

    const id = projects.boardProject(key);

    if (selection?.project !== undefined && selection.project !== id)
      throw new CanvasError("That section does not belong to the selected project");

    if (
      write &&
      id !== null &&
      context.threadId &&
      (projects.link(context.threadId)?.projectId !== id ||
        (context.projectId !== undefined && context.projectId !== id))
    )
      throw new CanvasError("Join this project canvas before writing to its sections");

    if (write) projects.assertWritable(key, context.threadId ? "agent" : "human");

    return key;
  }

  const chat = [{ name: "chat", description: "Chat ID, or . for the invoking chat" }] as const;

  const selectionOptions = {
    section: { type: "string", description: "Target project canvas section ID" },
    project: {
      type: "string",
      description: "Require the target section to belong to this project",
    },
  } as const;

  const stdinJson = (description: string) =>
    ({
      ...json,
      ...selectionOptions,
      chat: { type: "string", description: "Target chat ID; defaults to the invoking chat" },
      input: { type: "string", required: true, stdin: true, description },
    }) as const;

  const targetOptions = {
    ...json,
    ...selectionOptions,
    chat: { type: "string", description: "Target chat ID; defaults to the invoking chat" },
  } as const;

  const identified = [{ name: "id", description: "Module or source ID", required: true }] as const;

  const change = [
    { name: "changeId", description: "History change ID; defaults to the latest eligible change" },
  ] as const;

  const boardMutate = (
    input: { options: { project?: string; section?: string; chat?: string } },
    context: Parameters<typeof cliSelectedBoard>[1],
    fn: (board: string) => { changeId?: string | null },
  ) => cliJson(() => mutateBoard(context, cliSelectedBoard(input.options, context, true), fn));

  const sourceRun = <Result>(
    input: { options: { project?: string; section?: string; chat?: string } },
    context: Parameters<typeof cliSelectedBoard>[1],
    fn: (board: string) => Result,
  ) =>
    cliJson(() => {
      const key = cliSelectedBoard(input.options, context, true);
      access.requireWorkspaceOwner(access.resolveActor({ kind: "cli", context }));

      return withRequiredSourceBoard(key, fn);
    });

  function requireCliChat(context: PluginCliContext, ...threadIds: string[]): void {
    const actor = access.resolveActor({ kind: "cli", context });

    if (!threadIds.every((threadId) => access.ownerChat(actor, threadId)))
      throw new CanvasError("Canvas not found");
  }

  const parseInputJson = <S extends z.ZodType>(schema: S, raw: string): z.infer<S> =>
    schema.parse(JSON.parse(raw));

  api.cli.register(
    defineCli({
      name: "canvas",
      summary: "Turn Canvas on or off and change a chat's board",
      commands: {
        ...project.commands,
        on: cliCommand({
          summary: "Turn on Canvas for the invoking chat and print how to build the board",
          positionals: chat,
          options: json,
          run(input, context) {
            return guarded(() => {
              const threadId = invokingThread(input.positionals.chat, context);
              requireCliChat(context, threadId);
              const changed = service.enable(threadId, "agent");

              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ ...service.status(threadId), changed, introduction })
                  : introduction,
              };
            });
          },
        }),
        "move-from": cliCommand({
          summary:
            "Move another chat's board into the invoking chat with its layout, history and sources",
          positionals: [
            { name: "chat", description: "Chat whose board moves here", required: true },
          ],
          options: json,
          run(input, context) {
            return guarded(() => {
              const threadId = invokingThread(undefined, context);
              const from = z.string().min(1).parse(input.positionals.chat);
              requireCliChat(context, threadId, from);
              const moved = service.moveBoard(from, threadId, () => sources.move(from, threadId));

              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ ...moved, instructions })
                  : `Moved the board from ${from}: ${moved.modules} modules and ${moved.sources} sources, with their layout and undo history. Canvas is on here; the other chat keeps Canvas off.\n\n${instructions}`,
              };
            });
          },
        }),
        off: cliCommand({
          summary: "Turn off Canvas for a chat; its board is kept for when Canvas is on again",
          positionals: chat,
          options: json,
          run(input, context) {
            return guarded(() => {
              const threadId = cliThread(input.positionals.chat, context);
              requireCliChat(context, threadId);
              const mode = service.disable(threadId);

              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify(mode)
                  : "Canvas is off for this chat. Its board comes back when Canvas is on again.",
              };
            });
          },
        }),
        show: cliCommand({
          summary: "Show a Canvas chat's board or project section",
          positionals: chat,
          options: { ...json, ...selectionOptions },
          run(input, context) {
            return guarded(() => {
              const board = service.board(
                cliBoard(input.positionals.chat, context, false, {
                  section: input.options.section,
                  project: input.options.project,
                }),
              );

              return {
                exitCode: 0,
                stdout: input.options.json ? JSON.stringify({ board }) : describeBoard(board),
              };
            });
          },
        }),
        inspect: cliCommand({
          summary:
            "Inspect authored content, versions, source previews and connected render evidence",
          positionals: identified,
          options: targetOptions,
          run: (input, context) =>
            cliJson(() =>
              inspect(cliSelectedBoard(input.options, context, false), input.positionals.id),
            ),
        }),
        edit: cliCommand({
          summary: "Apply an inspected, undoable field edit with expectedVersions",
          options: stdinJson('JSON {"id":…, "fields":…, "expectedVersions":…}'),
          run: (input, context) =>
            boardMutate(input, context, (board) =>
              service.edit(board, parseInputJson(editInputSchema, input.options.input), "agent"),
            ),
        }),
        verify: cliCommand({
          summary: "Check the board for overlaps or inspect a module or island's render",
          positionals: [
            { name: "id", description: "Module ID; omit to check the board or use --island" },
          ],
          options: {
            ...targetOptions,
            island: { type: "string", description: "Island ID to verify as a whole" },
          },
          run: (input, context) =>
            cliJson(() => {
              const parsed = verifyInputSchema.parse({
                id: input.positionals.id,
                island: input.options.island,
              });

              const thread = cliSelectedBoard(input.options, context, false);

              return verifyTarget(thread, parsed);
            }),
        }),
        history: cliCommand({
          summary: "Read recent edits; request a change ID for full paged field detail",
          positionals: [{ name: "limit", description: "Recent entries, 1–20; defaults to10" }],
          options: {
            ...targetOptions,
            change: {
              type: "string",
              aliases: ["change-id"],
              description: "Change ID for full field detail",
            },
            "field-offset": {
              type: "integer",
              min: 0,
              max: 10000,
              default: 0,
              description: "Field offset for the next full-detail page",
            },
          },
          run: (input, context) =>
            cliJson(() =>
              historyPreview(
                service.history(cliSelectedBoard(input.options, context, false)),
                historyRequestSchema.parse({
                  limit:
                    input.positionals.limit === undefined
                      ? 10
                      : z.coerce.number().parse(input.positionals.limit),
                  changeId: input.options.change,
                  fieldOffset: input.options["field-offset"],
                }),
              ),
            ),
        }),
        undo: cliCommand({
          summary: "Undo one authored change without overwriting later fields",
          positionals: change,
          options: targetOptions,
          run: (input, context) =>
            boardMutate(input, context, (board) =>
              service.undo(board, input.positionals.changeId, "agent"),
            ),
        }),
        redo: cliCommand({
          summary: "Redo one undone change without overwriting later fields",
          positionals: change,
          options: targetOptions,
          run: (input, context) =>
            boardMutate(input, context, (board) =>
              service.redo(board, input.positionals.changeId, "agent"),
            ),
        }),
        duplicate: cliCommand({
          summary: "Copy a module with its authored views and source binding",
          positionals: identified,
          options: targetOptions,
          run: (input, context) =>
            boardMutate(input, context, (board) =>
              service.duplicate(board, input.positionals.id, "agent"),
            ),
        }),
        dataset: cliCommand({
          summary: "Read bounded pages from a source dataset",
          positionals: [{ name: "source", required: true, description: "Source ID" }],
          options: {
            ...targetOptions,
            offset: {
              type: "integer",
              min: 0,
              max: Number.MAX_SAFE_INTEGER,
              default: 0,
              description: "First row",
            },
            limit: { type: "integer", min: 1, max: 200, default: 50, description: "Maximum rows" },
            columns: { type: "string", description: "Comma-separated column keys" },
            "expected-revision": {
              type: "integer",
              min: 0,
              max: Number.MAX_SAFE_INTEGER,
              description: "Require this content revision",
            },
          },
          run: (input, context) =>
            cliJson(() =>
              readDatasetPage(
                cliSelectedBoard(input.options, context, false),
                datasetReadSchema.parse({
                  sourceId: input.positionals.source,
                  offset: input.options.offset,
                  limit: input.options.limit,
                  columns: input.options.columns?.split(",").map((key) => key.trim()),
                  expectedRevision: input.options["expected-revision"],
                }),
              ),
            ),
        }),
        sources: cliCommand({
          summary: "List source metadata; --source ID includes one complete saved definition",
          positionals: chat,
          options: {
            ...json,
            ...selectionOptions,
            source: { type: "string", description: "Read this source's full public configuration" },
          },
          run: (input, context) =>
            cliJson(() => ({
              sources: withRequiredSourceBoard(
                cliSelectedBoard(input.options, context, false, input.positionals.chat),
                (board) =>
                  readSources(board, sourceIdSchema.optional().parse(input.options.source)),
              ),
            })),
        }),
        source: cliCommand({
          summary:
            "Configure a manual, JSON, MCP, Google Search Console, PostHog or Cloudflare source",
          options: stdinJson("SourceInput JSON; provider configuration and provenance"),
          run: (input, context) =>
            sourceRun(input, context, (board) =>
              sourcePreview(
                sources.upsert(board, parseInputJson(sourceInputSchema, input.options.input)),
              ),
            ),
        }),
        refresh: cliCommand({
          summary: "Refresh a source once and return freshness plus a small preview",
          positionals: identified,
          options: targetOptions,
          run: (input, context) =>
            sourceRun(input, context, async (board) =>
              sourcePreview(await sources.refresh(board, input.positionals.id, context.signal)),
            ),
        }),
        data: cliCommand({
          summary: "Push scalar dataset rows into a configured manual source",
          options: stdinJson("DatasetPushInput JSON; sourceId, columns, rows and provenance"),
          run: (input, context) =>
            sourceRun(input, context, (board) =>
              sourcePreview(
                sources.push(board, parseInputJson(datasetPushInputSchema, input.options.input)),
              ),
            ),
        }),
        "source-credential": cliCommand({
          summary: "Import an approved 1Password reference; raw credentials are rejected",
          options: stdinJson("Reference-only JSON with slot, reference and optional origin"),
          run: (input, context) =>
            sourceRun(input, context, (board) =>
              sources.importCredential(
                board,
                parseInputJson(sourceCredentialInputSchema, input.options.input),
              ),
            ),
        }),
        add: cliCommand({
          summary: 'Add nodes: --input-stdin with {"nodes":[…]}',
          options: stdinJson('JSON {"nodes":[…]}, or --input-stdin for piped JSON'),
          run: (input, context) =>
            boardMutate(input, context, (board) =>
              service.add(board, parseInputJson(addInputSchema, input.options.input).nodes),
            ),
        }),
        update: cliCommand({
          summary: 'Update one node: --input-stdin with {"id":…, fields}',
          options: stdinJson('JSON {"id":…}, or --input-stdin for piped JSON'),
          run: (input, context) =>
            boardMutate(input, context, (board) =>
              service.update(board, parseInputJson(updateInputSchema, input.options.input)),
            ),
        }),
        compose: cliCommand({
          summary:
            'Arrange nodes: --input-stdin with {"composition":{"width":1200,"root":{...}}} or {"island":{"id":…,"flow":"bento","island":{"title":…},"children":[…]}}',
          options: stdinJson(
            'JSON {"composition":…} or {"island":…,"after":…}, or --input-stdin for piped JSON',
          ),
          run: (input, context) =>
            boardMutate(input, context, (board) =>
              service.compose(board, parseInputJson(composeInputSchema, input.options.input)),
            ),
        }),
        link: cliCommand({
          summary: "Link two nodes, or remove the link with --remove",
          positionals: [
            { name: "from", description: "Source node id", required: true },
            { name: "to", description: "Target node id", required: true },
          ],
          options: {
            ...json,
            chat: { type: "string", description: "Target chat ID; defaults to the invoking chat" },
            ...selectionOptions,
            label: { type: "string", description: "Short link label" },
            remove: { type: "boolean", description: "Remove the link" },
            "expected-revision": {
              type: "integer",
              min: 0,
              max: Number.MAX_SAFE_INTEGER,
              description: "Require the current board revision",
            },
          },
          run: (input, context) =>
            cliJson(() => {
              const parsed = linkInputSchema.parse({
                from: input.positionals.from,
                to: input.positionals.to,
                label: input.options.label,
                remove: input.options.remove,
                expectedRevision: input.options["expected-revision"],
              });

              return mutateBoard(context, cliSelectedBoard(input.options, context, true), (board) =>
                service.link(
                  board,
                  parsed.from,
                  parsed.to,
                  parsed.label,
                  parsed.remove === true,
                  "agent",
                  parsed.expectedRevision,
                ),
              );
            }),
        }),
        archive: cliCommand({
          summary: "Hide nodes from the board",
          positionals: [{ name: "ids", description: "Node ids", required: true, variadic: true }],
          options: {
            ...json,
            ...selectionOptions,
            chat: { type: "string", description: "Target chat ID; defaults to the invoking chat" },
          },
          run: (input, context) =>
            cliJson(() => {
              const parsed = archiveInputSchema.parse({ ids: input.positionals.ids });

              return mutateBoard(context, cliSelectedBoard(input.options, context, true), (board) =>
                service.archive(board, parsed.ids),
              );
            }),
        }),
        image: cliCommand({
          summary: "Add a workspace image or video to the board",
          positionals: [{ name: "path", description: "Image or video path", required: true }],
          options: {
            ...json,
            chat: { type: "string", description: "Target chat ID; defaults to the invoking chat" },
            id: { type: "string", description: "Node id" },
            title: { type: "string", description: "Node title" },
            caption: { type: "string", description: "Caption below the image or video" },
            section: { type: "string", description: "Module group name" },
            "board-section": { type: "string", description: "Target project canvas section ID" },
            project: selectionOptions.project,
            narrow: { type: "boolean", description: "Use single width instead of wide" },
            after: { type: "string", description: "Place after this node id" },
          },
          async run(input, context) {
            return guarded(async () => {
              const threadId = cliBoard(input.options.chat, context, true, {
                section: input.options["board-section"],
                project: input.options.project,
              });

              const { path, ...node } = imageInputSchema.parse({
                path: input.positionals.path,
                id: input.options.id,
                title: input.options.title,
                body: input.options.caption,
                section: input.options.section,
                wide: input.options.narrow === true ? false : undefined,
                after: input.options.after,
              });

              const workspaceChat =
                input.options.chat ??
                context.threadId ??
                projects.getSection(threadId)?.originThreadId;

              if (!workspaceChat)
                throw new CanvasError(
                  "Supply --chat to select the media workspace for this section",
                );
              const bytes = await readMedia(api, workspaceChat, path, context.signal);

              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  await (async () => {
                    const result = mutateBoard(context, threadId, (resolvedBoard) =>
                      service.addMedia(resolvedBoard, bytes, node),
                    );

                    const assetId = service
                      .board(threadId)
                      ?.nodes.find((entry) => entry.id === result.id)?.assetId;

                    if (assetId && media.isImage(assetId)) await media.prepare(assetId);

                    return result;
                  })(),
                ),
              };
            });
          },
        }),
      },
    }),
  );
}
