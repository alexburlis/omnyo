import Database from "better-sqlite3";
import { vi, onTestFinished } from "vitest";
import { recipeFor } from "./bot-recipes.js";
import {
  exampleScope,
  exampleTime,
  exampleEvidence,
} from "./recipe-examples.js";
import {
  createRecipes,
  recipeMigration,
  type RecipeAuthority,
  type RecipeRequest,
} from "./recipe-service.js";

export function setup(id: number, db = new Database(":memory:")) {
  db.exec(recipeMigration);
  onTestFinished(() => {
    db.close();
  });
  const entry = recipeFor(id, 1);

  const grants: Awaited<ReturnType<RecipeAuthority["resolve"]>>["grants"] =
    Object.fromEntries(
      [...entry.required, ...entry.optional].map((source) => [
        source,
        "grant-" + source,
      ]),
    );

  const request: RecipeRequest = {
    recipeId: id,
    version: 1,
    scope: exampleScope,
    operationId: "first",
    window:
      entry.window === "selection"
        ? { kind: "selection", subjects: ["import"] }
        : {
            kind: "period",
            from: Date.UTC(2025, 11, 30),
            through: exampleTime,
          },
  };

  const state = {
    rows: [...exampleEvidence],
    omitted: "",
    current: true,
    admin: true,
  };

  const authority: RecipeAuthority = {
    resolve: vi.fn(async () => ({
      scope: exampleScope,
      grants,
      ownerAdminInteractive: state.admin,
      current: () => state.current,
    })),
    read: vi.fn(async (r: RecipeRequest, source: string, grant: string) => ({
      scope: r.scope,
      source,
      grant,
      omitted: state.omitted ? [state.omitted] : [],
      rows: state.rows.filter((row) => row.source === source),
    })),
  };

  return {
    db,
    restore: () => new Database(db.serialize()),
    request,
    authority,
    state,
    service: createRecipes(db, authority),
    remove(source: keyof typeof grants) {
      delete grants[source];
    },
    change() {
      const index = state.rows.findIndex((row) =>
        entry.required.includes(row.source),
      );

      state.rows[index] = { ...state.rows[index]!, revision: "r5" };
    },
  };
}

export async function prepare(
  service: ReturnType<typeof createRecipes>,
  request: RecipeRequest,
) {
  const review = await service.preview(request);

  if (review.kind !== "ready") throw new Error("Missing required sources");

  return review;
}
