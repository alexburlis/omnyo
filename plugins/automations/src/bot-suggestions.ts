import type {
  ExperimentalPluginRpcHandlerContext as Context,
  ExperimentalPluginRpcHandlersWithContext,
  PluginApi,
  BotEvidenceOwner,
} from "@omnyo/plugin-sdk";
import type {
  EvidenceScope,
  WorkProof,
  WorkSlice,
} from "./bot-suggestion-contract.js";
import type { Db } from "./data.js";
import {
  type Card,
  type Choice,
  type Inbox,
  type Problem,
  type Selection,
  type SuggestionRequest,
  reasons,
  suggestionContract,
} from "./bot-suggestion-contract.js";
import {
  type Candidate,
  type Signal,
  type Source,
  sourceCandidate,
  workCandidates,
} from "./bot-suggestion-sources.js";
import {
  changed,
  hash,
  suggestionStore,
  suggestionMigration,
} from "./bot-suggestion-store.js";

export type { Signal } from "./bot-suggestion-sources.js";

export { suggestionMigration };

type Assignment = {
  scope: EvidenceScope;
  state: "active" | "paused";
  expiresAt: number;
};

export type Slice = {
  scope: EvidenceScope;
  issuer: Source;
  issuerRevision: string;
  expiresAt: number;
  current(): readonly Signal[] | null;
  incomplete?: boolean;
};

type Pinned = SuggestionRequest & { pin: Card["pin"] };

type RankingScope = Pick<
  EvidenceScope,
  "workspaceId" | "projectId" | "assignmentId" | "generation"
> & {
  botId: string;
  audience: string;
  membershipEpoch: number;
  permissionEpoch: number;
};

type RankingItem = {
  id: string;
  version: number;
  summary: string;
  sources: { issuer: string; object: string; revision: string }[];
};

type RankedInbox = {
  order(
    scope: RankingScope,
    items: RankingItem[],
  ): {
    method: "deterministic" | "model";
    items: readonly { id: string }[];
  };
};

export type RankingReader = (
  input: SuggestionRequest,
  ctx: Context,
) => Promise<
  () => { binding: RankingScope; suggestions: RankingItem[] } | null
>;

export interface SuggestionReader {
  bindRanking?(read: RankingReader): () => void;
  /** Return the live assignment permission epoch only for an authorized ranking. */
  rankingEpoch?(scope: EvidenceScope): number | null;
  list(projectId: string, ctx: Context): readonly Choice[];
  assignment(target: Selection, ctx: Context): Assignment | null;
  read(
    source: Source,
    scope: EvidenceScope,
    ctx: Context,
  ): Promise<Slice | null>;
  work?(scope: EvidenceScope, proof: WorkProof, ctx: Context): WorkSlice | null;
  accepted?(key: string): boolean;
  github?(scope: EvidenceScope, ctx: Context): Slice | null;
  resolve?: BotEvidenceOwner["resolve"];
}

const sources = ["GitHub", "Questions", "Bots"] as const;

function owner(ctx: Context) {
  const human = ctx.experimental_humanActionContext;
  const user = ctx.experimental_callerUser;

  if (
    ctx.experimental_caller.kind !== "client" ||
    ctx.callerSurface !== "app" ||
    ctx.experimental_signal.aborted ||
    user?.role !== "owner" ||
    !user.userId ||
    !human?.ownerInteractive ||
    !human.ownerKey ||
    !human.sessionId ||
    !(human.expiresAt > Date.now())
  )
    changed();

  return {
    id: user.userId,
    workspaceId: human.ownerKey,
    session: human.sessionId,
    expiresAt: human.expiresAt,
  };
}

export function scopeKey(s: EvidenceScope) {
  return hash(
    s.workspaceId,
    s.ownerId,
    s.profileId,
    s.projectId,
    s.assignmentId,
    s.generation,
    s.audienceId,
    s.audienceEpoch,
  );
}

function version(s: EvidenceScope) {
  return hash(scopeKey(s), s.roleRevision, s.assignmentRevision);
}

export function compare(a: Candidate, b: Candidate) {
  const left = a.issuer + ":" + a.objectId;
  const right = b.issuer + ":" + b.objectId;

  return (
    Number(b.decision) - Number(a.decision) ||
    reasons.indexOf(a.card.reason) - reasons.indexOf(b.card.reason) ||
    b.changedAt - a.changedAt ||
    (left < right ? -1 : left > right ? 1 : 0)
  );
}

function pinBinding(
  stamp: string,
  session: string,
  issuerRevision: string | undefined,
  candidate: Candidate,
) {
  return hash(
    stamp,
    session,
    issuerRevision,
    candidate.reference,
    candidate.revision,
    candidate.card.link,
  );
}

type Entry = { card: Card; candidate: Candidate };

export function createSuggestions(
  db: Db,
  platform: SuggestionReader,
  maintenance?: RankedInbox,
) {
  const ledger = suggestionStore(db);

  function active(target: Selection, ctx: Context) {
    const current = owner(ctx);
    const assignment = platform.assignment(target, ctx);

    if (
      !assignment ||
      assignment.state !== "active" ||
      !(assignment.expiresAt > Date.now())
    )
      changed();
    const { scope } = assignment;

    if (
      scope.ownerId !== current.id ||
      scope.workspaceId !== current.workspaceId ||
      scope.projectId !== target.projectId ||
      scope.profileId !== target.profileId ||
      scope.assignmentId !== target.assignmentId ||
      scope.generation !== target.generation
    )
      changed();

    return {
      scope,
      session: current.session,
      expiresAt: Math.min(current.expiresAt, assignment.expiresAt),
    };
  }

  async function collect(input: SuggestionRequest, ctx: Context) {
    const { scope, session, expiresAt: deadline } = active(input.target, ctx);
    const stamp = version(scope);

    const reads = await Promise.allSettled(
      sources.map(async (source) => platform.read(source, scope, ctx)),
    );

    return () => {
      const live = active(input.target, ctx);

      if (live.session !== session || version(live.scope) !== stamp) changed();
      const now = Date.now();
      let expiresAt = Math.min(live.expiresAt, deadline);
      const problems = new Set<Problem>();
      const candidates: Candidate[] = [];
      let work: WorkSlice | null = null;

      if (input.work && input.work.expiresAt > now && platform.work) {
        try {
          const slice = platform.work(scope, input.work, ctx);

          if (
            slice &&
            slice.reference === input.work.reference &&
            slice.expiresAt === input.work.expiresAt
          )
            work = slice;
        } catch {
          problems.add("Work");
        }
      }

      if (work) {
        expiresAt = Math.min(expiresAt, work.expiresAt);
        candidates.push(...workCandidates(work, scope, problems));
      } else problems.add("Work");
      const revisions = new Map<Source, string>();

      for (const [index, read] of reads.entries()) {
        const issuer = sources[index];
        const slice = read.status === "fulfilled" ? read.value : null;

        if (
          !slice ||
          !slice.issuerRevision ||
          slice.issuer !== issuer ||
          version(slice.scope) !== stamp ||
          !(slice.expiresAt > now)
        ) {
          problems.add(issuer);
          continue;
        }

        let signals;

        try {
          signals = slice.current();
        } catch {
          problems.add(issuer);
          continue;
        }

        if (!signals) {
          problems.add(issuer);
          continue;
        }

        expiresAt = Math.min(expiresAt, slice.expiresAt);

        if (slice.incomplete) problems.add(issuer);
        revisions.set(issuer, slice.issuerRevision);

        for (const signal of signals) {
          const item = sourceCandidate(
            issuer,
            signal,
            !!work?.destinations.length && !work.problems.includes("links"),
            problems,
          );

          if (item) candidates.push(item);
        }
      }

      const projected = active(input.target, ctx);
      expiresAt = Math.min(expiresAt, projected.expiresAt);

      if (
        !(expiresAt > Date.now()) ||
        projected.session !== session ||
        version(projected.scope) !== stamp
      )
        changed();
      const seen = new Set<string>();
      const entries: Entry[] = [];

      const inbox: Inbox = {
        decisions: [],
        suggestions: [],
        problems: [...problems],
        omitted: 0,
        suppressed: 0,
        expiresAt,
      };

      db.transaction(() => {
        for (const candidate of candidates.sort(compare)) {
          const { obligation, issuer, objectId, material, card } = candidate;

          if (seen.has(obligation)) continue;
          seen.add(obligation);
          const key = hash(scopeKey(scope), issuer, objectId, card.action);

          if (candidate.decision) {
            inbox.decisions.push({ ...card, key });
            continue;
          }

          const row = ledger.observe(key, hash(key, material), now);

          if (!row) {
            inbox.suppressed++;
            continue;
          }

          const binding = pinBinding(
            stamp,
            session,
            issuer === "Work" ? work?.reference : revisions.get(issuer),
            candidate,
          );

          if (card.shareable && platform.accepted?.(hash(key, row.revision)))
            delete card.shareable;

          const view = {
            ...card,
            pin: { key, revision: row.revision, binding },
          };

          entries.push({ card: view, candidate });

          inbox.expiresAt = Math.min(inbox.expiresAt, row.expires);

          if (inbox.suggestions.length < 5) inbox.suggestions.push(view);
          else inbox.omitted++;
        }
      })();

      return { scope, inbox, entries, work };
    };
  }

  function rankingSnapshot({
    scope,
    entries,
    inbox,
  }: ReturnType<Awaited<ReturnType<typeof collect>>>) {
    const permissionEpoch = platform.rankingEpoch?.(scope);

    if (
      permissionEpoch == null ||
      !Number.isSafeInteger(permissionEpoch) ||
      permissionEpoch < 0 ||
      inbox.problems.length ||
      inbox.suggestions.some((card) => card.hold)
    )
      return null;

    const binding: RankingScope = {
      workspaceId: scope.workspaceId,
      botId: scope.profileId,
      projectId: scope.projectId,
      assignmentId: scope.assignmentId,
      generation: scope.generation,
      audience: scope.audienceId,
      membershipEpoch: scope.audienceEpoch,
      permissionEpoch,
    };

    const suggestions: RankingItem[] = entries
      .slice(0, inbox.suggestions.length)
      .map(({ card, candidate }) => ({
        id: card.pin.key,
        version: card.pin.revision,
        summary: card.title,
        sources: [
          {
            issuer: candidate.issuer,
            object: candidate.objectId,
            revision: candidate.revision,
          },
        ],
      }));

    if (
      suggestions.some(
        (item) =>
          !item.summary ||
          item.summary.length > 400 ||
          item.sources.some(
            (source) =>
              source.object.length > 200 || source.revision.length > 200,
          ),
      )
    )
      return null;

    return { binding, suggestions };
  }

  async function ranking(input: SuggestionRequest, ctx: Context) {
    const { scope } = active(input.target, ctx);
    const epoch = platform.rankingEpoch?.(scope);

    if (epoch == null || !Number.isSafeInteger(epoch) || epoch < 0)
      return () => null;
    const read = await collect(input, ctx);

    return () => {
      if (platform.rankingEpoch?.(scope) !== epoch) return null;
      const snapshot = rankingSnapshot(read());

      return snapshot?.binding.permissionEpoch === epoch ? snapshot : null;
    };
  }

  async function pinned(input: Pinned, ctx: Context) {
    const read = await collect(input, ctx);

    return () => {
      const { scope, entries, work } = read();
      const { pin } = input;

      const item = entries.find(
        ({ card }) =>
          card.pin.key === pin.key &&
          card.pin.revision === pin.revision &&
          card.pin.binding === pin.binding,
      );

      if (!item) changed();

      return { ...item, scope, work };
    };
  }

  const verify: BotEvidenceOwner["verify"] = (input, ctx) => {
    const { scope, session } = active(input.target, ctx);
    const slice = platform.github?.(scope, ctx);

    if (!slice || slice.expiresAt <= Date.now()) changed();
    const signals = slice.current();

    const signal = signals?.find(
      (s) =>
        s.kind === "check" &&
        s.watchId === input.watchId &&
        s.head === input.head &&
        s.revision === input.revision &&
        s.epoch === input.epoch,
    );

    if (!signal || signal.kind !== "check" || !signal.publicRepository)
      changed();

    const candidate =
      sourceCandidate("GitHub", signal, true, new Set()) ?? changed();

    const key = hash(
      scopeKey(scope),
      "GitHub",
      candidate.objectId,
      candidate.card.action,
    );

    const binding = pinBinding(
      version(scope),
      session,
      slice.issuerRevision,
      candidate,
    );

    if (
      !candidate.card.shareable ||
      candidate.card.hold ||
      input.pin.key !== key ||
      input.pin.binding !== binding ||
      !ledger.current(input.pin, hash(key, candidate.material), Date.now())
    )
      changed();

    return hash(key, input.pin.revision);
  };

  const handlers: ExperimentalPluginRpcHandlersWithContext<
    typeof suggestionContract
  > = {
    botSuggestionTargets({ projectId }, ctx) {
      owner(ctx);

      return platform.list(projectId, ctx).filter((choice) => {
        if (choice.projectId !== projectId) return false;
        const assignment = platform.assignment(choice, ctx);

        return (
          assignment?.state === "active" &&
          assignment.expiresAt > Date.now() &&
          assignment.scope.ownerId === owner(ctx).id &&
          assignment.scope.workspaceId === owner(ctx).workspaceId &&
          assignment.scope.assignmentId === choice.assignmentId &&
          assignment.scope.profileId === choice.profileId &&
          assignment.scope.projectId === projectId &&
          assignment.scope.generation === choice.generation
        );
      });
    },
    async botSuggestions(input, ctx) {
      const page = (await collect(input, ctx))();
      const { inbox } = page;

      if (!maintenance) return inbox;
      const snapshot = rankingSnapshot(page);

      if (!snapshot) return inbox;
      const ordered = maintenance.order(snapshot.binding, snapshot.suggestions);

      const live = active(input.target, ctx);

      if (
        version(live.scope) !== version(page.scope) ||
        platform.rankingEpoch?.(live.scope) !==
          snapshot.binding.permissionEpoch ||
        inbox.expiresAt <= Date.now()
      )
        changed();

      if (ordered.method === "deterministic") return inbox;

      if (
        ordered.items.length !== inbox.suggestions.length ||
        new Set(ordered.items.map((item) => item.id)).size !==
          ordered.items.length
      )
        changed();

      const cards = new Map(
        inbox.suggestions.map((card) => [card.pin.key, card]),
      );

      return {
        ...inbox,
        ordering: "model" as const,
        suggestions: ordered.items.map(
          (item) => cards.get(item.id) ?? changed(),
        ),
      };
    },
    async botSuggestionAction(input, ctx) {
      const current = await pinned(input, ctx);
      const item = current();

      if (input.command === "dismiss") {
        ledger.dismiss(input.pin, Date.now());

        return { state: "dismissed" };
      }

      const { card, candidate, work } = item;

      if (!candidate.check || card.action !== "investigate" || card.hold)
        changed();
      const { watchId, head, epoch, revision } = candidate.check;
      const publish = input.command === "publish";

      if (publish && (!card.shareable || !work?.destinations.length)) changed();

      return {
        state: "review",
        action: publish ? "publish" : "investigate",
        check: { watchId, head, epoch, revision },
        destinations: publish && work ? work.destinations : [],
      };
    },
  };

  return { handlers, verify, ranking };
}

export function registerSuggestions(
  api: PluginApi,
  db: Db,
  platform: SuggestionReader,
  maintenance?: RankedInbox,
) {
  const { handlers, verify, ranking } = createSuggestions(
    db,
    platform,
    maintenance,
  );

  api.rpc.register(suggestionContract, handlers, {
    experimental_discoverable: false,
  });

  if (maintenance && platform.bindRanking)
    api.onDispose(platform.bindRanking(ranking));

  if (platform.resolve)
    api.experimental_botSources?.suggestions?.register({
      resolve: platform.resolve,
      verify,
    });

  return handlers;
}
