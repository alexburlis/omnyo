import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { recipeContract, recipeHandlers } from "./recipe-rpc.js";
import { material } from "./recipe-evidence.js";
import { setup, prepare } from "./recipe-fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  recipeCatalog,
  recipePackage,
  recipeFor,
  starterIds,
} from "./bot-recipes.js";
import { exampleTime, tryExample } from "./recipe-examples.js";
import { createRecipes, type RecipeRequest } from "./recipe-service.js";

const expected = {
  116: ["parser.ts:18", "Empty input", "format.ts"],
  117: ["parser-test", "Reproduce", "Investigate"],
  118: ["ledger", "2.1", "2.2", "unknown"],
  119: ["a64b", "Ada", "parser.ts"],
  120: ["cache-a", "4096", "active reader"],
  121: ["Audit", "passed", "Web"],
  122: ["Timeout", "Hypothesis", "WEB-8"],
  123: ["Timeout", "Ada", "Approve rollback"],
  124: ["Confirm rollout", "Approve rollback"],
  125: ["Completed", "In progress", "Blocked", "WEB-8"],
  128: ["Merged", "Deployment confirmed", "Waiting", "Unknown", "WEB-8"],
  129: ["guide.md", "r4", "Empty input"],
  130: ["Scope", "Open decisions", "Acceptance", "empty file"],
  131: ["WEB-9", "inactive", "WEB-8"],
  132: ["Confirmed", "Missing", "Failed", "build", "lint"],
  133: ["Import", "empty file", "#23"],
  134: ["Failures", "Superseded", "Pending", "parser-test", "lint"],
  135: ["production", "descendant", "a64b"],
  136: ["Import", "High", "empty file", "Draft reply"],
  137: ["Import", "2", "empty file"],
  138: ["Sam", "empty file", "Missing", "browser"],
  139: ["#26", "bug", "duplicate", "WEB-8"],
} as const;

describe("Starter catalog", () => {
  it("binds the shortcuts to the same manual role packages and rejects unknown versions", () => {
    expect(starterIds).toEqual({
      Reviewer: 116,
      "Project brief": 128,
      Triage: 138,
    });
    expect(recipeCatalog.map((r) => r.id)).toEqual(
      Array.from({ length: 24 }, (_, i) => 116 + i),
    );
    expect(() => recipeFor(116, 2)).toThrow();
    expect(() => recipeFor(999, 1)).toThrow();
    expect(
      new Set(recipeCatalog.map((r) => JSON.stringify(tryExample(r.id)))).size,
    ).toBe(24);
  });

  it.each([126, 127])("keeps unavailable entry %i inert", async (id) => {
    const { service, request, authority } = setup(id);
    expect(tryExample(id)).toMatchObject({ kind: "unavailable" });
    expect(() => recipePackage(id)).toThrow();
    await expect(service.preview(request)).rejects.toThrow();
    expect(authority.resolve).not.toHaveBeenCalled();
  });

  it.each(Object.entries(expected))(
    "grades %s, retries it and fences every required capability",
    async (key, terms) => {
      const id = Number(key);
      const { service, request, authority, remove, change, db } = setup(id);
      const entry = recipeFor(id, 1);
      expect(recipePackage(id)).toMatchObject({
        kind: "omnyo-profile",
        schemaVersion: 1,
        revision: 1,
        profile: { capabilities: entry.required, skills: [], schedules: [] },
      });
      const preview = await service.preview(request);
      expect(preview.kind).toBe("ready");

      if (preview.kind !== "ready") throw new Error("Missing evidence");
      const result = await service.runOnce(request, preview.digest);
      const text = JSON.stringify(result.sections);

      for (const term of terms) expect(text).toContain(term);
      expect(result.sources.length).toBeGreaterThan(0);

      if (id === 134) {
        expect(text).not.toContain("build");
        expect(result.sections[0]?.claims.map((c) => c.text)).toEqual([
          expect.stringContaining("lint #1"),
        ]);
        expect(result.sections[1]?.claims[0]?.text).toContain("parser-test #1");
        expect(result.sections[2]?.claims[0]?.text).toContain("parser-test #2");
      }

      for (const section of result.sections)
        for (const claim of section.claims) {
          expect(claim.citations.length).toBeGreaterThan(0);

          for (const ref of claim.citations)
            expect(result.sources[ref]?.link).toBeTruthy();
        }

      expect(await service.runOnce(request, preview.digest)).toEqual(result);
      expect(authority.read).toHaveBeenCalledTimes(
        2 *
          (entry.required.filter((s) => s !== "simple-notes").length +
            entry.optional.length),
      );
      const another = { ...request, operationId: "second" };
      const again = await service.preview(another);

      if (again.kind !== "ready") throw new Error("Missing second preview");
      expect(await service.runOnce(another, again.digest)).toEqual(result);
      expect(
        db.prepare("SELECT COUNT(*) FROM recipe_artifacts").pluck().get(),
      ).toBe(1);
      change();
      const newer = { ...request, operationId: "third" };
      const next = await service.preview(newer);

      if (next.kind !== "ready") throw new Error("Missing changed preview");
      expect((await service.runOnce(newer, next.digest)).sources).not.toEqual(
        result.sources,
      );

      const permissions = (
        await authority.resolve(request, { kind: "preview" })
      ).grants;

      for (const source of entry.required) {
        const original = permissions[source];
        remove(source);
        expect(await service.preview(request)).toMatchObject({
          kind: "blocked",
          missing: expect.arrayContaining([source]),
        });
        await expect(
          service.runOnce(request, preview.digest),
        ).rejects.toThrow();
        permissions[source] = original;
      }

      for (const source of entry.optional) remove(source);
      const minimal = { ...request, operationId: "required-only" };
      const ready = await prepare(service, minimal);
      const bounded = await service.runOnce(minimal, ready.digest);
      expect(
        bounded.sources.every((s) => entry.required.includes(s.source)),
      ).toBe(true);
      expect(bounded.omitted).toHaveLength(entry.optional.length);
      expect(bounded.sections.some((s) => s.claims.length)).toBe(true);

      for (const source of entry.required) remove(source);
      expect(await service.preview(request)).toEqual({
        kind: "blocked",
        missing: entry.required,
      });
    },
  );
});

describe("Protected private results", () => {
  it.each([116, 128])(
    "fences project links before grouping in %i and never infers approval",
    async (id) => {
      const { service, request, state } = setup(id);
      const item = state.rows.find((row) => row.source === "work")!;
      const review = state.rows.find((row) => row.source === "reviews")!;
      state.rows = state.rows.filter((row) => row.source !== "reviews");
      state.rows.push(
        { ...review, id: "hidden-notice", notification: "hidden" },
        { ...review, id: "history", notification: "archived" },
      );
      state.rows.unshift(
        { ...item, projectId: "unassigned", title: "other project" },
        { ...item, assignmentId: "other", title: "foreign link" },
        { ...item, generation: 0, title: "old assignment" },
      );
      state.rows.push(item);
      state.omitted = "Reviewer list incomplete. Notification hidden.";
      const preview = await prepare(service, request);
      const result = await service.runOnce(request, preview.digest);
      expect(result.status).toBe("partial");
      expect(result.sources.some((s) => s.source === "reviews")).toBe(false);
      expect(result.sources.filter((s) => s.id === item.id)).toHaveLength(1);
      expect(JSON.stringify(result)).not.toMatch(
        /unassigned|other project|foreign link|old assignment|approved/,
      );

      if (id === 116)
        expect(JSON.stringify(result)).toContain("review unknown");
      expect(result.omitted.join(" ")).toContain("Reviewer list incomplete");
      await expect(
        service.reopen(
          { ...request, scope: { ...request.scope, projectId: "mobile" } },
          preview.digest,
        ),
      ).rejects.toThrow();
    },
  );

  it("keeps Work optional for investigation and distinguishes no evidence", async () => {
    const { service, request, state, remove } = setup(117);
    remove("work");
    expect(
      JSON.stringify((await prepare(service, request)).artifact.sections),
    ).toContain("Reproduce");
    const empty = setup(124);
    empty.state.rows = [];
    expect((await prepare(empty.service, empty.request)).artifact.status).toBe(
      "empty",
    );
    state.current = false;
    await expect(service.preview(request)).rejects.toThrow();
  });

  it("rejects changed evidence and revoked access before committing. Retries bind one disabled copy", async () => {
    const { service, request, state, db, change } = setup(116);
    const preview = await prepare(service, request);
    state.admin = false;
    await expect(
      service.saveDisabled(request, preview.digest),
    ).rejects.toThrow();
    state.admin = true;
    const saved = await service.saveDisabled(request, preview.digest);
    expect(saved).toMatchObject({ disabled: true, scheduled: false });
    expect(await service.saveDisabled(request, preview.digest)).toEqual(saved);
    expect(
      db.prepare("SELECT COUNT(*) FROM recipe_bindings").pluck().get(),
    ).toBe(1);
    expect(db.prepare("SELECT COUNT(*) FROM recipe_runs").pluck().get()).toBe(
      0,
    );
    change();
    await expect(service.runOnce(request, preview.digest)).rejects.toThrow();
    expect(await service.reopen(request, preview.digest)).toBeNull();
  });

  it("advances through a captured bound only after saving, and preserves earlier artifacts across lost replies, gaps and aborts", async () => {
    const { service, request, state, db, authority } = setup(137);
    const preview = await prepare(service, request);
    const result = await service.runOnce(request, preview.digest);
    const reopened = createRecipes(db, authority);
    expect(await reopened.reopen(request, preview.digest)).toEqual(result);

    const second: RecipeRequest = {
      ...request,
      operationId: "later",
      window: { kind: "period", from: 0, through: exampleTime + 100 },
    };

    const item = state.rows.find((row) => row.source === "conversations")!;
    state.rows.push(
      { ...item, id: "later", at: exampleTime + 1 },
      { ...item, id: "future", at: exampleTime + 101 },
    );
    state.omitted = "Page two missing";
    const partial = await prepare(service, second);
    expect(partial.artifact.window).toMatchObject({ from: exampleTime });
    expect(partial.artifact.sources.map((s) => s.id)).toEqual(["later"]);
    expect((await reopened.runOnce(second, partial.digest)).status).toBe(
      "partial",
    );
    state.omitted = "";
    const next = { ...second, operationId: "retry" };
    const retry = await prepare(service, next);
    expect(retry.artifact.window).toMatchObject({ from: exampleTime });
    db.exec(
      "CREATE TRIGGER stop_checkpoint BEFORE INSERT ON recipe_checkpoints BEGIN SELECT RAISE(ABORT,'disk error'); END",
    );
    await expect(service.runOnce(next, retry.digest)).rejects.toThrow(
      "disk error",
    );
    expect(await reopened.reopen(next, retry.digest)).toBeNull();
    expect(await reopened.reopen(request, preview.digest)).toEqual(result);
    expect(
      db.prepare("SELECT through FROM recipe_checkpoints").pluck().get(),
    ).toBe(exampleTime);
    state.current = false;
    await expect(service.reopen(request, preview.digest)).rejects.toThrow();
  });

  it("fails closed on a malformed page, mismatched grant and a revoked read", async () => {
    const { service, request, authority, state } = setup(125);

    const bad = {
      scope: request.scope,
      source: "work",
      grant: "wrong",
      rows: [],
      omitted: [],
    };

    vi.mocked(authority.read)
      .mockResolvedValueOnce(bad)
      .mockResolvedValueOnce({ ...bad, grant: "grant-work", rows: [{}] });
    await expect(service.preview(request)).rejects.toThrow();
    await expect(service.preview(request)).rejects.toThrow();
    const preview = await prepare(service, request);
    vi.mocked(authority.read).mockImplementationOnce(async () => {
      state.current = false;

      return {
        ...bad,
        grant: "grant-work",
        rows: state.rows.filter((r) => r.source === "work"),
      };
    });
    await expect(service.runOnce(request, preview.digest)).rejects.toThrow();
  });

  it("filters closed and foreign requests, then keeps only one copy per revision", async () => {
    const { service, request, state } = setup(124);
    const question = state.rows.find((row) => row.source === "questions")!;
    state.rows.push(
      question,
      { ...question, id: "answered", state: "answered" },
      { ...question, id: "withdrawn", state: "withdrawn" },
      { ...question, id: "other", owedBy: "someone else" },
    );
    const result = (await prepare(service, request)).artifact;
    expect(result.sources.map((s) => s.id)).toEqual(["question", "wait"]);
    const due = result.sections[0]!;
    expect(due.claims).toHaveLength(2);
    expect(due.claims.map((c) => c.text)).toEqual([
      expect.stringContaining("Confirm rollout"),
      expect.stringContaining("Approve rollback"),
    ]);
  });
});

it("supports a local extension that lists blocked Work without any delivery capability", () => {
  const { state, request } = setup(125);
  const { get, cite } = material(state.rows, request.scope, exampleTime);

  const blocked = get("work")
    .filter((item) => item.status === "blocked")
    .map((item) => cite(item.key + " · " + item.title, item));

  expect(blocked.map((item) => item.text)).toEqual([
    "WEB-11 · Handle an empty file",
  ]);
});

it("checks session and assignment again at the protected RPC boundary", async () => {
  const { authority, request, db } = setup(117);
  const host = createFakePluginHost({ pluginId: "automations" });

  const context = {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_callerUser: { role: "owner", userId: request.scope.ownerId },
    experimental_humanActionContext: {
      ownerKey: request.scope.workspaceId,
      sessionId: "session",
      expiresAt: Date.now() + 60_000,
      ownerInteractive: true,
      ownerAdminInteractive: true,
    },
    experimental_signal: new AbortController().signal,
  } as const;

  try {
    const plugins = host.api.sdk.plugins;

    const handlers = recipeHandlers(db, plugins, {
      authority: () => authority,
      docs: () => {
        throw new Error("No Docs route");
      },
    });

    const unavailable = recipeHandlers(db, plugins);
    expect(() => unavailable.bot_recipe_preview(request, context)).toThrow();
    expect(() =>
      handlers.bot_recipe_preview(request, {
        ...context,
        callerSurface: "agent",
      }),
    ).toThrow();

    const mismatch = {
      ...context,
      experimental_humanActionContext: {
        ...context.experimental_humanActionContext,
        ownerKey: "a-different-owner",
      },
    };

    expect(() => handlers.bot_recipe_preview(request, mismatch)).toThrow(
      "verified owner",
    );
    expect(authority.resolve).not.toHaveBeenCalled();

    const preview = recipeContract.bot_recipe_preview.output.parse(
      await handlers.bot_recipe_preview(request, context),
    );

    if (preview.kind !== "ready")
      throw new Error("Unexpected missing capability");
    const reviewed = { request, review: preview.digest };
    const result = await handlers.bot_recipe_run_once(reviewed, context);
    expect(
      recipeContract.bot_recipe_result.output.parse(
        await handlers.bot_recipe_result(reviewed, context),
      ),
    ).toEqual(result);

    const other = {
      ...context,
      experimental_callerUser: {
        role: "owner" as const,
        userId: "someone-else",
      },
    };

    expect(() => handlers.bot_recipe_result(reviewed, other)).toThrow();
    expect(() =>
      handlers.bot_recipe_save_disabled(reviewed, {
        ...context,
        experimental_humanActionContext: {
          ...context.experimental_humanActionContext!,
          ownerAdminInteractive: false,
        },
      }),
    ).toThrow();
    expect(await handlers.bot_recipe_binding(request, context)).toBeNull();
    const saved = await handlers.bot_recipe_save_disabled(reviewed, context);
    expect(await handlers.bot_recipe_binding(request, context)).toEqual(saved);
    expect(host.harness.sdk.calls).toHaveLength(0);
  } finally {
    await host.harness.dispose();
  }
});
