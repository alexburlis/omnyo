import {
  defineRpcContract,
  type ExperimentalPluginRpcHandlerContext as Context,
  type ExperimentalPluginRpcHandlersWithContext,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "./data.js";
import { sourceLabels, type Source } from "./recipe-evidence.js";
import { assignment, recipeWindow } from "./recipe-source.js";
import {
  createRecipes,
  requestSchema,
  type RecipeAuthority,
  type RecipeRequest,
} from "./recipe-service.js";
import {
  createRecipeDocs,
  recipeDocsRpc,
  requireOwner,
  type DocsAccess,
} from "./recipe-docs.js";

const token = z.string().min(1).max(256);

const digest = z.string().regex(/^[0-9a-f]{64}$/);

const source = z.custom<Source>(
  (value) => typeof value === "string" && Object.hasOwn(sourceLabels, value),
);

const artifact = z.strictObject({
  recipeId: z.int(),
  version: z.int(),
  window: recipeWindow,
  sources: z.array(
    z.strictObject({
      source,
      id: token,
      revision: token,
      at: z.int(),
      link: z.string(),
    }),
  ),
  sections: z.array(
    z.strictObject({
      title: z.string(),
      claims: z.array(
        z.strictObject({
          text: z.string(),
          citations: z.array(z.int().nonnegative()).min(1),
        }),
      ),
    }),
  ),
  omitted: z.array(z.string()),
  status: z.enum(["empty", "partial", "complete"]),
});

const reviewed = z.strictObject({ request: requestSchema, review: digest });

const binding = z.strictObject({
  id: digest,
  disabled: z.literal(true),
  scheduled: z.literal(false),
});

const target = z.strictObject({
  vaultId: token,
  path: z.string().min(1).max(2048),
});

const document = reviewed.extend({ target });

const payload = target.extend({
  expectedSha256: token,
  expectedVersion: z.null(),
  expectedDestination: digest.optional(),
  content: z.string(),
});

const choices = z.array(z.strictObject({ label: token, scope: assignment }));

const checks = z
  .array(z.strictObject({ label: z.string().max(2048), subject: token }))
  .max(500);

const inputs = z.strictObject({
  scope: assignment,
  work: requestSchema.shape.work.unwrap(),
  recipeId: z.union([
    z.literal(129),
    z.literal(130),
    z.literal(133),
    z.literal(135),
  ]),
});

export type WorkInputs = z.infer<typeof inputs>;

export const recipeContract = defineRpcContract({
  bot_recipe_work_inputs: { input: inputs, output: checks },
  bot_recipe_checks: {
    input: z.strictObject({ scope: assignment }),
    output: checks,
  },
  bot_recipe_assignments: {
    input: z.strictObject({ projectId: token }),
    output: choices,
  },
  bot_recipe_preview: {
    input: requestSchema,
    output: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("blocked"),
        missing: z.array(z.union([source, z.literal("simple-notes")])),
      }),
      z.strictObject({
        kind: z.literal("ready"),
        digest,
        artifact,
        checkpoint: z.int().nullable(),
      }),
    ]),
  },
  bot_recipe_run_once: { input: reviewed, output: artifact },
  bot_recipe_result: { input: reviewed, output: artifact.nullable() },
  bot_recipe_save_disabled: { input: reviewed, output: binding },
  bot_recipe_binding: { input: requestSchema, output: binding.nullable() },
  bot_recipe_docs_review: {
    input: document,
    output: z.strictObject({ audience: z.string(), payload, digest }),
  },
  bot_recipe_docs_proposal: {
    input: document.extend({
      digest,
      action: z.enum(["approve", "reconcile"]),
    }),
    output: z.enum(["confirmed", "unconfirmed"]),
  },
});

export interface RecipeOwners {
  authority(context: Context): RecipeAuthority;
  workInputs?(input: WorkInputs, ctx: Context): z.infer<typeof checks>;
  checks?(
    scope: RecipeRequest["scope"],
    context: Context,
  ): Promise<z.infer<typeof checks>>;
  assignments?(projectId: string, context: Context): z.infer<typeof choices>;
  docs?(context: Context): DocsAccess;
}

export function recipeHandlers(
  db: Db,
  plugins: PluginApi["sdk"]["plugins"],
  owners?: RecipeOwners,
): ExperimentalPluginRpcHandlersWithContext<typeof recipeContract> {
  function service(request: RecipeRequest, context: Context, admin = false) {
    const session = requireOwner(context, request.scope);

    if (!owners)
      throw new Error("Assignment access unavailable. Try a local example.");
    const authority = owners.authority(context);

    function check() {
      if (
        requireOwner(context, request.scope) !== session ||
        (admin &&
          !context.experimental_humanActionContext?.ownerAdminInteractive)
      )
        throw new Error("Review this assignment in a verified owner app.");
    }

    check();

    return createRecipes(db, {
      async resolve(input, intent) {
        const live = await authority.resolve(input, intent);

        return {
          ...live,
          current(sources) {
            check();

            return live.current(sources);
          },
        };
      },
      read(input, capability, grant, mode) {
        check();

        return authority.read(input, capability, grant, mode);
      },
    });
  }

  function documents(request: RecipeRequest, context: Context) {
    const recipes = service(request, context);

    if (!owners?.docs) throw new Error("Docs review unavailable.");

    return createRecipeDocs(
      db,
      recipes,
      recipeDocsRpc(plugins),
      owners.docs(context),
    );
  }

  return {
    bot_recipe_work_inputs: (input, ctx) => {
      requireOwner(ctx, input.scope);

      if (!owners?.workInputs) throw new Error("Work inputs unavailable.");

      return owners.workInputs(input, ctx);
    },
    bot_recipe_checks: ({ scope }, ctx) => {
      requireOwner(ctx, scope);

      if (!owners?.checks) throw new Error("Check access unavailable.");

      return owners.checks(scope, ctx);
    },
    bot_recipe_assignments: ({ projectId }, ctx) => {
      if (!owners?.assignments)
        throw new Error("Assignment access unavailable.");

      return owners.assignments(projectId, ctx);
    },
    bot_recipe_preview: (request, ctx) =>
      service(request, ctx).preview(request),
    bot_recipe_run_once: ({ request, review }, ctx) =>
      service(request, ctx).runOnce(request, review),
    bot_recipe_result: ({ request, review }, ctx) =>
      service(request, ctx).reopen(request, review),
    bot_recipe_save_disabled: ({ request, review }, ctx) =>
      service(request, ctx, true).saveDisabled(request, review),
    bot_recipe_binding: (request, ctx) =>
      service(request, ctx, true).bindingStatus(request),
    bot_recipe_docs_review: ({ target, ...source }, ctx) =>
      documents(source.request, ctx).review(source, target, ctx),
    bot_recipe_docs_proposal: ({ target, digest, action, ...source }, ctx) =>
      documents(source.request, ctx).approve(
        source,
        target,
        digest,
        ctx,
        action === "reconcile",
      ),
  };
}
