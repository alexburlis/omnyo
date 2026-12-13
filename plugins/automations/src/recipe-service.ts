import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db } from "./data.js";
import {
  recipeFor,
  recipePackage,
  renderRecipe,
  type Artifact,
  type Capability,
} from "./bot-recipes.js";
import { proof } from "./bot-suggestion-contract.js";
import { selection } from "./bot-home-contract.js";
import { sourceLabels, type Citation } from "./recipe-evidence.js";
import {
  assignment,
  evidence,
  recipeWindow,
  type Assignment,
  type Evidence,
  type RecipeWindow,
  type Source,
} from "./recipe-source.js";

const token = z.string().trim().min(1).max(256);

export const requestSchema = z.strictObject({
  recipeId: z.int(),
  version: z.literal(1),
  scope: assignment,
  operationId: token,
  work: proof.strict().optional(),
  report: z.strictObject({ selection, reporter: token }).optional(),
  document: z
    .strictObject({ vaultId: token, path: z.string().trim().min(1).max(2048) })
    .optional(),
  window: recipeWindow,
});

export type RecipeRequest = z.infer<typeof requestSchema>;

type Intent =
  | { kind: "preview" | "reopen" }
  | { kind: "run" | "bind"; digest: string };

type Access = {
  scope: Assignment;
  grants: Partial<Record<Capability, string>>;
  ownerAdminInteractive: boolean;
  current: (sources: readonly Citation[]) => boolean;
};

export interface RecipeAuthority {
  resolve(request: RecipeRequest, intent: Intent): Promise<Access>;
  read(
    request: RecipeRequest,
    source: Source,
    grant: string,
    mode: "preview" | "run",
  ): Promise<unknown>;
}

const page = z.strictObject({
  source: token,
  scope: assignment,
  grant: token,
  rows: z.array(evidence).max(500),
  omitted: z.array(z.string().trim().min(1).max(256)).max(32),
});

export const recipeMigration = `
CREATE TABLE recipe_artifacts (
 stream TEXT NOT NULL, digest TEXT NOT NULL, artifact TEXT NOT NULL,
 PRIMARY KEY (stream,digest));
CREATE TABLE recipe_runs (
 stream TEXT NOT NULL, operation TEXT NOT NULL, intent TEXT NOT NULL, digest TEXT NOT NULL,
 PRIMARY KEY (stream,operation),
 FOREIGN KEY (stream,digest) REFERENCES recipe_artifacts(stream,digest));
CREATE TABLE recipe_checkpoints (
 stream TEXT PRIMARY KEY, through INTEGER NOT NULL, digest TEXT NOT NULL,
 FOREIGN KEY (stream,digest) REFERENCES recipe_artifacts(stream,digest));
CREATE TABLE recipe_bindings (
 stream TEXT NOT NULL, selection TEXT NOT NULL, scope TEXT NOT NULL, package TEXT NOT NULL,
 PRIMARY KEY(stream,selection));
CREATE TABLE recipe_proposals (
 operation TEXT PRIMARY KEY, intent TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','confirmed')));`;

export function digest(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

function streamKey(r: RecipeRequest) {
  return digest([r.recipeId, r.version, r.scope]);
}

function requireCurrent(access: Access, sources: Citation[]) {
  if (!access.current(sources))
    throw new Error("Access changed. Review the assignment again.");
}

function included(row: Evidence, scope: Assignment, window: RecipeWindow) {
  return (
    row.assignmentId === scope.assignmentId &&
    row.generation === scope.generation &&
    row.projectId === scope.projectId &&
    (window.kind === "selection"
      ? window.subjects.includes(row.subject)
      : row.at > window.from && row.at <= window.through)
  );
}

function collect(
  request: RecipeRequest,
  pages: z.infer<typeof page>[],
  omitted: string[],
) {
  const records = new Map<string, Evidence>();

  for (const slice of pages) {
    for (const reason of slice.omitted)
      omitted.push(slice.source + " · " + reason);

    for (const row of slice.rows) {
      if (row.source !== slice.source) throw new Error("Source changed.");

      if (!included(row, request.scope, request.window)) continue;

      if (
        request.recipeId === 124 &&
        (row.source === "questions" || row.source === "waits") &&
        (row.state !== "open" || row.owedBy !== request.scope.ownerId)
      )
        continue;

      if (row.source === "reviews" && row.notification !== "visible") continue;
      const key = JSON.stringify([row.source, row.id, row.revision]);
      const prior = records.get(key);

      if (prior && digest(row) !== digest(prior))
        throw new Error("Conflicting revisions. Refresh the source.");
      records.set(key, row);
    }
  }

  const reviewsIncomplete = pages.some(
    (slice) => slice.source === "reviews" && slice.omitted.length > 0,
  );

  const rows = [...records.values()]
    .map((item): Evidence =>
      reviewsIncomplete &&
      item.source === "reviews" &&
      item.status === "approved"
        ? { ...item, status: "unknown" }
        : item,
    )
    .sort(
      (a, b) =>
        a.at - b.at ||
        a.source.localeCompare(b.source) ||
        a.id.localeCompare(b.id) ||
        a.revision.localeCompare(b.revision),
    );

  return renderRecipe(
    request.recipeId,
    request.scope,
    request.window,
    rows,
    omitted,
  );
}

export function createRecipes(db: Db, authority: RecipeAuthority) {
  const readCheckpoint = db.prepare<[string], { through: number }>(
    "SELECT through FROM recipe_checkpoints WHERE stream=?",
  );

  const readRun = db.prepare<
    [string, string],
    { intent: string; digest: string; artifact: string }
  >(`
    SELECT r.intent,r.digest,a.artifact FROM recipe_runs r JOIN recipe_artifacts a USING(stream,digest)
    WHERE r.stream=? AND r.operation=?`);

  async function resolve(input: RecipeRequest, intent: Intent) {
    const request = requestSchema.parse(input);
    const entry = recipeFor(request.recipeId, request.version);

    if (entry.unavailable) throw new Error(entry.unavailable);

    if (entry.window !== request.window.kind)
      throw new Error("Choose the required period or selection.");

    if (request.window.kind === "period" && request.window.through > Date.now())
      throw new Error("Choose a period ending no later than now.");
    const access = await authority.resolve(request, intent);

    if (digest(assignment.parse(access.scope)) !== digest(request.scope))
      throw new Error("Choose an eligible assignment.");
    requireCurrent(access, []);
    const missing = entry.required.filter((s) => !access.grants[s]);
    const stream = streamKey(request);

    const grants = [...entry.required, ...entry.optional].map((source) => [
      source,
      access.grants[source] ?? null,
    ]);

    return { entry, request, stream, access, missing, grants };
  }

  type Context = Awaited<ReturnType<typeof resolve>>;

  async function prepare(context: Context, mode: "preview" | "run") {
    const { entry, request, stream, access, missing, grants } = context;

    if (missing.length) return { kind: "blocked", missing } as const;
    const checkpoint = readCheckpoint.get(stream)?.through ?? null;
    let window = request.window;

    if (
      window.kind === "period" &&
      checkpoint !== null &&
      window.through > checkpoint
    ) {
      window = { ...window, from: checkpoint };
    }

    const bounded = { ...request, window };

    const omitted = entry.optional
      .filter((s) => !access.grants[s])
      .map((s) => sourceLabels[s] + " unavailable");

    const slices = await Promise.all(
      [...entry.required, ...entry.optional].flatMap((source) => {
        const grant = access.grants[source];

        if (!grant || source === "simple-notes") return [];

        return [
          authority.read(bounded, source, grant, mode).then((raw) => {
            const result = page.parse(raw);

            if (
              result.source !== source ||
              result.grant !== grant ||
              digest(result.scope) !== digest(request.scope)
            )
              throw new Error("Evidence is outside this assignment.");

            return result;
          }),
        ];
      }),
    );

    const artifact = collect(bounded, slices, omitted);
    requireCurrent(access, artifact.sources);

    return {
      kind: "ready",
      artifact,
      digest: digest([request, grants, artifact]),
      checkpoint,
    } as const;
  }

  function recovered(context: Context, review: string) {
    const { request, stream, access, grants, missing } = context;

    if (missing.length) throw new Error("Required input unavailable.");
    const row = readRun.get(stream, request.operationId);

    if (!row) return null;

    if (row.intent !== digest([request, grants, review]))
      throw new Error("The requested operation changed.");
    const artifact: Artifact = JSON.parse(row.artifact);

    if (digest(artifact) !== row.digest)
      throw new Error("Invalid private artifact.");
    requireCurrent(access, artifact.sources);

    return artifact;
  }

  async function preview(request: RecipeRequest) {
    return prepare(await resolve(request, { kind: "preview" }), "preview");
  }

  async function reopen(request: RecipeRequest, review: string) {
    return recovered(await resolve(request, { kind: "reopen" }), review);
  }

  async function runOnce(input: RecipeRequest, review: string) {
    const context = await resolve(input, { kind: "run", digest: review });
    const { stream, request, access, grants } = context;
    const prior = recovered(context, review);

    if (prior) return prior;
    const run = await prepare(context, "run");

    if (run.kind !== "ready" || run.digest !== review)
      throw new Error("Evidence changed. Preview again.");
    const { artifact, checkpoint } = run;
    const key = digest(artifact);

    return db
      .transaction(() => {
        const earlier = recovered(context, review);

        if (earlier) return earlier;
        requireCurrent(access, artifact.sources);

        if (
          artifact.window.kind === "period" &&
          (readCheckpoint.get(stream)?.through ?? null) !== checkpoint
        )
          throw new Error("The previous digest changed. Preview again.");
        db.prepare("INSERT OR IGNORE INTO recipe_artifacts VALUES (?,?,?)").run(
          stream,
          key,
          JSON.stringify(artifact),
        );
        db.prepare("INSERT INTO recipe_runs VALUES (?,?,?,?)").run(
          stream,
          request.operationId,
          digest([request, grants, review]),
          key,
        );

        if (
          artifact.window.kind === "period" &&
          artifact.status !== "partial"
        ) {
          db.prepare(`INSERT INTO recipe_checkpoints VALUES (?,?,?)
          ON CONFLICT(stream) DO UPDATE SET through=excluded.through,digest=excluded.digest
          WHERE excluded.through>recipe_checkpoints.through`).run(
            stream,
            artifact.window.through,
            key,
          );
        }

        return artifact;
      })
      .immediate();
  }

  async function bindingStatus(input: RecipeRequest) {
    const { access, request, stream, missing } = await resolve(input, {
      kind: "reopen",
    });

    if (missing.length || !access.ownerAdminInteractive)
      throw new Error("Open a verified owner app.");
    const selection = JSON.stringify(request.window);

    const row = db
      .prepare("SELECT 1 FROM recipe_bindings WHERE stream=? AND selection=?")
      .get(stream, selection);

    return row
      ? ({
          id: digest([stream, selection]),
          disabled: true,
          scheduled: false,
        } as const)
      : null;
  }

  async function saveDisabled(input: RecipeRequest, review: string) {
    const context = await resolve(input, { kind: "bind", digest: review });
    const { access, request, stream } = context;

    if (!access.ownerAdminInteractive)
      throw new Error("Open a verified owner app.");
    const result = await prepare(context, "preview");

    if (result.kind !== "ready" || result.digest !== review)
      throw new Error("Review the inputs again.");
    const manifest = recipePackage(request.recipeId);
    const selection = JSON.stringify(request.window);
    requireCurrent(access, result.artifact.sources);
    db.prepare("INSERT OR IGNORE INTO recipe_bindings VALUES (?,?,?,?)").run(
      stream,
      selection,
      JSON.stringify(request.scope),
      JSON.stringify(manifest),
    );

    return {
      id: digest([stream, selection]),
      disabled: true,
      scheduled: false,
    } as const;
  }

  return { preview, runOnce, reopen, saveDisabled, bindingStatus };
}

export type Recipes = ReturnType<typeof createRecipes>;
