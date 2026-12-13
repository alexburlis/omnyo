import type {
  ExperimentalPluginRpcHandlerContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "./data.js";
import { recipeFor, type Artifact } from "./bot-recipes.js";
import { digest, type RecipeRequest, type Recipes } from "./recipe-service.js";

type Target = { vaultId: string; path: string };

type Payload = Target & {
  content: string;
  expectedSha256: string;
  expectedVersion: null;
  expectedDestination?: string;
};

export type DocsReview = { audience: string; payload: Payload; digest: string };

type Source = { request: RecipeRequest; review: string };

type Decision =
  | { kind: "review" | "reconcile" }
  | { kind: "approve"; digest: string };

export interface DocsAccess {
  resolve(
    source: Source,
    target: Target,
    artifact: Artifact,
    decision: Decision,
  ): Promise<{
    audience: string;
    destinationRevision?: string;
    expectedSha256?: string;
    current: () => boolean;
  }>;
}

const proposal = z.object({
  vaultId: z.string(),
  path: z.string(),
  content: z.string(),
  baseSha256: z.string(),
  status: z.string(),
  version: z.int().positive(),
});

const file = z.object({
  contentEncoding: z.literal("utf8"),
  sha256: z.string().min(1),
  content: z.string(),
});

export function recipeDocsRpc(plugins: PluginApi["sdk"]["plugins"]) {
  const pluginId = "simple-notes";

  return {
    destination: (vaultId: string) =>
      plugins.callRpc({
        pluginId,
        method: "proposalDestination",
        input: { vaultId },
        outputSchema: z.strictObject({
          audience: z.string().trim().min(1),
          revision: z.string().regex(/^[a-f0-9]{64}$/u),
        }),
      }),
    readNote: (input: Target) =>
      plugins.callRpc({
        pluginId,
        method: "readNote",
        input,
        outputSchema: file,
      }),
    readProposal: (input: Target) =>
      plugins.callRpc({
        pluginId,
        method: "readProposal",
        input,
        outputSchema: proposal.nullable(),
      }),
    proposeNote: (input: Payload) =>
      plugins.callRpc({
        pluginId,
        method: "proposeNote",
        input,
        outputSchema: proposal,
      }),
  };
}

export function requireOwner(
  context: ExperimentalPluginRpcHandlerContext,
  owner: Pick<RecipeRequest["scope"], "ownerId" | "workspaceId">,
) {
  const action = context.experimental_humanActionContext;

  if (
    context.experimental_caller.kind !== "client" ||
    context.callerSurface !== "app" ||
    context.experimental_callerUser?.role !== "owner" ||
    !owner.ownerId ||
    context.experimental_callerUser.userId !== owner.ownerId ||
    context.experimental_signal.aborted ||
    action?.ownerInteractive !== true ||
    !action.sessionId ||
    !("ownerKey" in action) ||
    !owner.workspaceId ||
    action.ownerKey !== owner.workspaceId ||
    !Number.isFinite(action.expiresAt) ||
    action.expiresAt <= Date.now()
  )
    throw new Error("Open a verified owner app to review this proposal.");

  return action.sessionId;
}

export function createRecipeDocs(
  db: Db,
  recipes: Recipes,
  docs: ReturnType<typeof recipeDocsRpc>,
  access: DocsAccess,
) {
  async function inspect(
    source: Source,
    target: Target,
    decision: Decision,
    context: ExperimentalPluginRpcHandlerContext,
  ) {
    const { request } = source;
    const owner = request.scope;
    const session = requireOwner(context, owner);
    const artifact = await recipes.reopen(request, source.review);

    if (
      !artifact ||
      artifact.status !== "complete" ||
      recipeFor(artifact.recipeId, artifact.version).destination !== "Docs"
    )
      throw new Error("Choose a complete private Docs draft.");
    const binding = await access.resolve(source, target, artifact, decision);

    function check() {
      if (
        !binding.audience?.trim() ||
        !binding.current() ||
        requireOwner(context, owner) !== session
      )
        throw new Error("Verify the Docs destination and audience.");
    }

    check();

    const [note, existing] = await Promise.all([
      docs.readNote(target),
      docs.readProposal(target),
    ]);

    check();

    if (binding.expectedSha256 && note.sha256 !== binding.expectedSha256)
      throw new Error("The document changed. Preview the source again.");

    const body = artifact.sections
      .flatMap((section) =>
        section.claims.map((claim) => section.title + " · " + claim.text),
      )
      .join("\n");

    const payload: Payload = {
      vaultId: target.vaultId,
      path: target.path,
      content: note.content + "\n\n" + body,
      expectedSha256: note.sha256,
      ...(binding.destinationRevision && {
        expectedDestination: binding.destinationRevision,
      }),
      expectedVersion: null,
    };

    const audience = binding.audience;

    const review = {
      audience,
      payload,
      digest: digest([session, source.review, audience, payload]),
    };

    return { review, existing, check };
  }

  async function review(
    source: Source,
    target: Target,
    context: ExperimentalPluginRpcHandlerContext,
  ): Promise<DocsReview> {
    const result = await inspect(source, target, { kind: "review" }, context);

    if (result.existing)
      throw new Error("This page already has a proposal. Choose another page.");

    return result.review;
  }

  async function approve(
    source: Source,
    target: Target,
    approved: string,
    context: ExperimentalPluginRpcHandlerContext,
    reconcileOnly = false,
  ) {
    const { review, existing, check } = await inspect(
      source,
      target,
      reconcileOnly
        ? { kind: "reconcile" }
        : { kind: "approve", digest: approved },
      context,
    );

    if (!reconcileOnly && review.digest !== approved)
      throw new Error("The proposal changed. Review it again.");

    const operation = digest([source.review, target.vaultId, target.path]);

    const receipt = db
      .prepare<[string], { intent: string; status: string }>(
        "SELECT intent,status FROM recipe_proposals WHERE operation=?",
      )
      .get(operation);

    const { payload } = review;
    const intent = digest([source.review, review.audience, payload]);

    if (receipt && receipt.intent !== intent)
      throw new Error("The reviewed proposal changed.");

    if (receipt?.status === "confirmed") return "confirmed";

    if (!receipt && reconcileOnly) return "unconfirmed";

    if (!receipt && existing)
      throw new Error("This page already has a proposal.");
    check();
    let result = existing;

    if (!receipt) {
      db.prepare("INSERT INTO recipe_proposals VALUES (?,?,'pending')").run(
        operation,
        intent,
      );

      try {
        result = await docs.proposeNote(payload);
      } catch {
        return "unconfirmed";
      }
    }

    check();

    if (
      !result ||
      result.vaultId !== payload.vaultId ||
      result.path !== payload.path ||
      result.status !== "pending" ||
      result.version !== 1 ||
      result.baseSha256 !== payload.expectedSha256 ||
      result.content !== payload.content
    )
      return "unconfirmed";
    db.prepare(
      "UPDATE recipe_proposals SET status='confirmed' WHERE operation=? AND intent=?",
    ).run(operation, intent);

    return "confirmed";
  }

  return { review, approve };
}
