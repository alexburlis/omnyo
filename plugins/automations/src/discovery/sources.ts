import type { PluginApi } from "@omnyo/plugin-sdk";
import { jobEnrollment } from "./jobs.js";
import type { Db } from "../data.js";
import { createAccessStore } from "../bot-access-store.js";
import { watchTarget } from "../bot-operation-catalog.js";
import { productionSuggestions } from "../bot-suggestion-platform.js";
import {
  sourceCandidate,
  workCandidates,
  type Candidate,
} from "../bot-suggestion-sources.js";
import { privateScope, type Access } from "../bot-upkeep.js";
import { scopeKey } from "../bot-suggestions.js";
import { hash } from "../bot-suggestion-store.js";
import type { EvidenceScope } from "../bot-suggestion-contract.js";
import {
  digest,
  sourceSchema,
  type Source,
  type Mandate,
  type Observation,
  type Reference,
} from "./policy.js";

export function unavailable(): never {
  throw new Error(
    "Refresh the current private assignment and review source access.",
  );
}

export function role(e: EvidenceScope) {
  return digest([e.roleRevision, e.assignmentRevision]);
}

type Row = {
  item: Observation;
  key: string;
  material: string;
  candidate: Candidate;
};

const month = 30 * 86400000;

export type JobScope = ReturnType<
  typeof import("../luna-production.js").productionLuna
>["jobScope"];

export function discoverySources(
  api: PluginApi,
  db: Db,
  access: Access,
  jobScope?: JobScope,
) {
  function lunaBinding(e: EvidenceScope) {
    const scope = jobScope?.(e.ownerId, e.projectId);

    if (
      !scope ||
      scope.workspaceId !== e.workspaceId ||
      scope.ownerId !== e.ownerId ||
      scope.assignment.projectId !== e.projectId
    )
      return null;

    return jobEnrollment(scope);
  }

  const registry = api.experimental_botSources?.suggestions;

  const githubOwner = productionSuggestions(api, db, access);

  const core = api.experimental_investigations;
  const grants = createAccessStore(db);

  function describe(e: EvidenceScope): Source[] {
    const base = {
      assignmentId: e.assignmentId,
      generation: e.generation,
      projectId: e.projectId,
      audience: e.audienceId,
      audienceEpoch: e.audienceEpoch,
      maxReads: 1,
      cursor: "start",
      freshnessMinutes: 90,
    };

    const sources: Source[] = [];

    for (const g of grants.usage(e.ownerId, "workspace-github")) {
      const s = g.request.scope;

      if (
        !core?.watches ||
        !watchTarget(s) ||
        g.request.projectId !== e.projectId ||
        s.assignmentId !== e.assignmentId ||
        s.generation !== e.generation ||
        s.assignmentRevision !== e.assignmentRevision ||
        s.profileId !== e.profileId ||
        s.workspaceId !== e.workspaceId ||
        s.rule ||
        g.duration !== "project" ||
        !g.expiresAt ||
        g.expiresAt <= Date.now() ||
        g.state !== "active"
      )
        continue;
      sources.push({
        ...base,
        operation: "github.watch",
        id: g.id,
        fields: ["watch", "head", "failed check"],
        filter: s.resourceId,
        grantRevision: String(g.revision),
        connectionRevision: g.connectionRevision,
        expiresAt: g.expiresAt,
      });
    }

    const revision = registry?.work()?.background?.inspect(e);

    if (revision)
      sources.push({
        ...base,
        operation: "work.summary",
        id: "work-" + scopeKey(e),
        fields: ["key", "title", "status", "last change"],
        filter: "Open linked tasks unchanged for seven days",
        grantRevision: role(e),
        connectionRevision: revision,
        expiresAt: Math.floor(Date.now() / 86400000) * 86400000 + month,
      });

    return sources.map((s) => sourceSchema.parse(s));
  }

  function scope(m: Mandate, s: Source) {
    const e = privateScope(
      api,
      db,
      { ...s, profileId: m.botId },
      m.ownerId,
      m.workspaceId,
    );

    if (
      (m.mode === "luna"
        ? !m.lunaBinding || lunaBinding(e) !== m.lunaBinding
        : !!m.lunaBinding) ||
      m.roleRevision !== role(e) ||
      s.audience !== "private" ||
      s.audienceEpoch !== e.audienceEpoch
    )
      return unavailable();

    return e;
  }

  function authorized(m: Mandate, s: Source) {
    try {
      const e = scope(m, s);

      return (
        s.expiresAt > Date.now() &&
        describe(e).some(
          (candidate) =>
            candidate.id === s.id &&
            candidate.expiresAt >= s.expiresAt &&
            digest({ ...candidate, expiresAt: s.expiresAt }) === digest(s),
        )
      );
    } catch {
      return false;
    }
  }

  function rows(m: Mandate, s: Source): Row[] {
    if (!authorized(m, s)) return unavailable();
    const e = scope(m, s);
    const github = s.operation === "github.watch";

    const candidates = github
      ? (githubOwner.checks(e, s.id) ?? unavailable()).flatMap((signal) => {
          const c = sourceCandidate("GitHub", signal, false, new Set());

          return c ? [c] : [];
        })
      : workCandidates(
          registry?.work()?.background?.read(e, s.connectionRevision) ??
            unavailable(),
          e,
          new Set(),
        );

    if (candidates.length > 100) return unavailable();

    return candidates.map((c) => {
      const key = hash(scopeKey(e), c.issuer, c.objectId, c.card.action);
      const material = hash(key, c.material);

      const row = db
        .prepare<
          [number, string, string],
          { revision: number; expires: number; dismissed: number }
        >(`SELECT s.revision, s.expires, EXISTS(SELECT 1 FROM bot_suggestion_dismissals d WHERE d.key=s.key AND d.digest=s.digest AND d.until>?) AS dismissed
          FROM bot_suggestions s WHERE s.key=? AND s.digest=?`)
        .get(Date.now(), key, material);

      const blocked =
        row &&
        (row.expires <= Date.now() ||
          row.dismissed ||
          registry?.work()?.accepted(hash(key, row.revision)));

      const ref = {
        sourceId: s.id,
        objectId: c.check?.watchId ?? c.objectId,
        revision: c.revision,
        token: github
          ? c.reference
          : digest([s.connectionRevision, key, c.revision]),
        obligation: c.obligation,
      };

      const item: Observation = {
        ref,
        signal: github ? "failure" : "blocked",
        fact: (c.card.title + " · " + c.card.change).slice(0, 600),
        checkedAt: c.card.observedAt,
        impact: github ? 5 : 3,
        urgency: github ? 5 : 2,
        quality: 5,
        effort: 1,
        status: blocked ? "dismissed" : "open",
        ownerRunId: null,
        dueAt: null,
        missingRead: null,
      };

      return { item, key, material, candidate: c };
    });
  }

  function find(m: Mandate, ref: Reference) {
    const source = m.sources.find((s) => s.id === ref.sourceId);

    if (!source) return;

    try {
      return rows(m, source).find((r) => digest(r.item.ref) === digest(ref));
    } catch {
      return;
    }
  }

  async function page(m: Mandate, s: Source, active: () => boolean) {
    const current = () => active() && authorized(m, s);

    if (!current()) return unavailable();
    const references = rows(m, s).map((row) => row.item.ref);

    if (!current()) return unavailable();

    return {
      kind: "page" as const,
      references,
      upper: digest(references),
      next: null,
    };
  }

  return { describe, scope, authorized, find, page, lunaBinding };
}
