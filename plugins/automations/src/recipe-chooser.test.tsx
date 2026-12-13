// @vitest-environment jsdom

import {
  cleanup,
  render,
  screen,
  fireEvent,
  within,
} from "@testing-library/react";
import { afterEach, describe, it, expect, vi } from "vitest";
import {
  installTestPluginRuntime,
  loadPluginApp,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { setup } from "./recipe-fixture.js";
import type { recipeContract } from "./recipe-rpc.js";
import { recipeCatalog, starterIds } from "./bot-recipes.js";
import {
  RecipeChooser,
  ReportPanel,
  recipeClient,
  starterDraft,
  starterSeed,
  starterRoute,
  type RecipeControls,
} from "./recipe-chooser.js";

installTestPluginRuntime();

afterEach(cleanup);

function choose(id: number) {
  fireEvent.change(screen.getByLabelText("Starter"), {
    target: { value: String(id) },
  });
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function controls() {
  const { request, db, authority, service: recipes } = setup(138);
  const resolve = authority.resolve;

  const props: RecipeControls = {
    revision: "a",
    choices: [{ request, label: "Triage" }],
    create: vi.fn(),
    recipes,
  };

  return { props, db, resolve };
}

describe("Starter chooser", () => {
  it.each([124, 116, 117, 138])(
    "loads current project inputs only after explicit selection for %s",
    async (id) => {
      const { request, service, db, state } = setup(id);

      const selection = {
        kind: "picked",
        threadId: "chat",
        messageId: "2",
        start: 0,
        end: 10,
        revision: "c".repeat(64),
        digest: "b".repeat(64),
      };

      if (id === 138)
        state.rows = state.rows.map((row) =>
          row.subject === "import"
            ? { ...row, subject: selection.digest }
            : row,
        );
      const { scope } = request;
      const assignments = vi.fn(() => [{ label: "Web", scope }]);
      const checks = vi.fn(() => [{ label: "Build #2", subject: "import" }]);
      const preview = vi.fn(service.preview);
      const calls = vi.fn(service.runOnce);

      renderSlot<object, typeof recipeContract>(
        {
          component: () =>
            id === 138 ? (
              <ReportPanel threadId="chat" params={selection} />
            ) : (
              <RecipeChooser projectId={scope.projectId} initialId={id} />
            ),
        },
        {},
        {
          context: { projectId: scope.projectId, threadId: "chat" },
          projectScope: { projectId: "different-sidebar-project" },
          rpc: {
            bot_recipe_assignments: assignments,
            bot_recipe_work_inputs: () => [],
            bot_recipe_checks: checks,
            bot_recipe_preview: preview,
            bot_recipe_run_once: ({ request, review }) =>
              calls(request, review),
            bot_recipe_result: ({ request, review }) =>
              service.reopen(request, review),
            bot_recipe_binding: service.bindingStatus,
            bot_recipe_save_disabled: ({ request, review }) =>
              service.saveDisabled(request, review),
            bot_recipe_docs_review: () => {
              throw new Error("Unexpected Docs review");
            },
            bot_recipe_docs_proposal: () => {
              throw new Error("Unexpected proposal");
            },
          },
        },
      );

      if (id !== 138) {
        click("Try example");
        click("Hide example");
      }

      expect(assignments).not.toHaveBeenCalled();
      click("Use project data");
      fireEvent.change(await screen.findByLabelText("Project assignment"), {
        target: { value: scope.assignmentId },
      });

      const input = await screen.findByLabelText(
        id === 124
          ? "First period"
          : id === 138
            ? "Reported by"
            : "Current check",
      );

      expect(checks).toHaveBeenCalledTimes(id === 116 || id === 117 ? 1 : 0);
      fireEvent.change(input, {
        target: { value: id === 124 ? "7" : "import" },
      });
      expect(preview).not.toHaveBeenCalled();
      click("Preview inputs");
      await screen.findByText("Review the selected inputs.");
      expect(preview).toHaveBeenCalledWith(
        expect.objectContaining({ scope, recipeId: id }),
      );
      expect(calls).not.toHaveBeenCalled();

      if (id === 138) {
        expect(preview).toHaveBeenCalledWith(
          expect.objectContaining({
            report: { reporter: "import", selection },
          }),
        );
        fireEvent.change(input, { target: { value: "Corrected reporter" } });
        expect(screen.queryByText("Use once")).toBeNull();
        click("Preview inputs");
        await screen.findByText("Review the selected inputs.");
      }

      click("Use once");
      await screen.findByText("Private result saved.");
      expect(calls).toHaveBeenCalledTimes(1);
      expect(db.prepare("SELECT COUNT(*) FROM recipe_runs").pluck().get()).toBe(
        1,
      );
      click("Clear selection");
      expect(screen.queryByText("Private result")).toBeNull();
    },
  );
  it("drops the report when a different chat is active", () => {
    renderSlot(
      {
        component: () => (
          <ReportPanel
            threadId="chat"
            params={{
              kind: "picked",
              threadId: "chat",
              messageId: "2",
              start: 0,
              end: 10,
              revision: "c".repeat(64),
              digest: "b".repeat(64),
            }}
          />
        ),
      },
      {},
      {
        context: { projectId: "web", threadId: "other" },
        projectScope: { projectId: "web" },
      },
    );
    expect(screen.queryByText("Use project data")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Select the report",
    );
  });

  it("resolves only versioned, available starter identities for review", () => {
    for (const recipe of recipeCatalog) {
      const seed = starterSeed(starterRoute(recipe.id, recipe.version));

      if (recipe.unavailable) expect(seed).toBeNull();
      else
        expect(seed).toMatchObject({
          name: starterDraft(recipe.id).name,
          role: starterDraft(recipe.id).role,
          starter: { recipeId: recipe.id, version: recipe.version },
        });
    }

    expect(starterSeed("starter-116-v2")).toBeNull();
    expect(starterSeed("starter-9999-v1")).toBeNull();
  });

  it("shows all local examples, with no installation or run for unsupported sources", () => {
    const { props, db, resolve } = controls();
    render(<RecipeChooser controls={props} />);
    expect(screen.getAllByRole("option")).toHaveLength(24);

    for (const entry of recipeCatalog) {
      choose(entry.id);

      if (entry.id === 126 || entry.id === 127) {
        expect(screen.getByRole("status").textContent).toContain(
          entry.id === 126 ? "mailbox" : "calendar",
        );
        expect(screen.queryByText("Try example")).toBeNull();
        expect(screen.queryByText(/Create bot/)).toBeNull();
      } else {
        click("Try example");
        expect(screen.getByText("Example · local data")).toBeTruthy();
        expect(screen.getByText(entry.output)).toBeTruthy();
      }

      expect(screen.queryByText("Use once")).toBeNull();
    }

    expect(resolve).not.toHaveBeenCalled();
    expect(props.create).not.toHaveBeenCalled();

    for (const table of ["recipe_runs", "recipe_artifacts", "recipe_bindings"])
      expect(
        db
          .prepare("SELECT COUNT(*) FROM " + table)
          .pluck()
          .get(),
      ).toBe(0);
  });

  it.each(["cancel", "review"])(
    "keeps the chat and original project intact on %s",
    async (action) => {
      const app = await loadPluginApp(() => import("../app.js"));

      const popup = app.composerCustomizations
        .flatMap((c) => c.experimental_popups ?? [])
        .find((p) => p.id === "starter-recipes")!;

      const slot = renderSlot(
        popup,
        {},
        {
          pluginId: "automations",
          context: { projectId: "web", threadId: "chat" },
          projectScope: { projectId: null },
          composer: {
            text: "Keep my excerpt",
            scope: { kind: "thread", threadId: "chat" },
            mentions: [
              {
                kind: "project",
                projectId: "web",
                label: "excerpt",
                from: 8,
                to: 15,
              },
            ],
          },
        },
      );

      const before = structuredClone(slot.composer.draft);
      const search = screen.getByRole("searchbox");
      fireEvent.change(search, { target: { value: "nothing found" } });
      expect(screen.getByRole("status").textContent).toContain("No matching");
      fireEvent.change(search, { target: { value: "brief" } });
      expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
      fireEvent.keyDown(search, { key: "Escape" });
      expect(screen.getByLabelText<HTMLSelectElement>("Starter").value).toBe(
        "128",
      );
      click("Try example");
      expect(screen.getByText("Deployment confirmed")).toBeTruthy();
      expect(screen.getByText("Use project data")).toBeTruthy();

      if (action === "cancel") click("Close starters");
      else {
        click("Create bot · Review disabled draft");
        expect(slot.navigateCalls).toMatchObject([
          { options: { subPath: "new-bot/starter-128-v1/web" } },
        ]);
      }

      expect(slot.composer.draft).toEqual(before);
      expect(slot.composer.selections).toHaveLength(0);
      expect(slot.composer.scope).toEqual({ kind: "thread", threadId: "chat" });
      expect(slot.composer.submits).toHaveLength(0);
    },
  );

  it("uses the same starter shortcuts and package for a new disabled role draft", () => {
    const { props } = controls();
    render(<RecipeChooser controls={props} />);

    for (const [name, id] of Object.entries(starterIds)) {
      click(name);
      expect(screen.getByLabelText<HTMLSelectElement>("Starter").value).toBe(
        String(id),
      );
      click("Create bot · Review disabled draft");
      expect(props.create).toHaveBeenLastCalledWith(starterDraft(id));
      expect(starterDraft(id).name).toBe(name);
      expect(JSON.parse(starterDraft(id).source.text)).toMatchObject({
        packageId: "starter." + id,
        profile: { schedules: [] },
      });
    }
  });

  it.each([129, 130, 133, 135])(
    "pins one Work input and requires a separate proposal review only for Docs in %i",
    async (id) => {
      const { service, request } = setup(id);
      const { scope } = request;
      const work = { reference: "d".repeat(64), expiresAt: Date.now() + 60000 };
      const read = vi.fn();
      const review = vi.fn();
      const submit = vi.fn();

      renderSlot<object, typeof recipeContract>(
        {
          component: () => (
            <RecipeChooser projectId={scope.projectId} initialId={id} />
          ),
        },
        {},
        {
          sdk: {
            plugins: {
              callRpc: async (args) => {
                read(args.pluginId, args.method);

                return args.outputSchema.parse(work);
              },
            },
          },
          rpc: {
            bot_recipe_assignments: () => [{ scope, label: "Web" }],
            bot_recipe_checks: () => {
              throw new Error("Unexpected check");
            },
            bot_recipe_work_inputs: (input) => {
              expect(input).toEqual({ scope, work, recipeId: id });

              return [{ subject: "import", label: "Release change" }];
            },
            bot_recipe_preview: (input) => {
              expect(input.work).toEqual(work);

              return service.preview(input);
            },
            bot_recipe_run_once: (input) =>
              service.runOnce(input.request, input.review),
            bot_recipe_result: (input) =>
              service.reopen(input.request, input.review),
            bot_recipe_save_disabled: (input) =>
              service.saveDisabled(input.request, input.review),
            bot_recipe_binding: (input) => service.bindingStatus(input),
            bot_recipe_docs_review: (input) => {
              review(input.target);
              expect(input.request.document).toEqual(input.target);

              return {
                audience: "Workspace members @sam",
                digest: "a".repeat(64),
                payload: {
                  ...input.target,
                  content: "Existing plus reviewed changes",
                  expectedSha256: "file",
                  expectedVersion: null,
                },
              };
            },
            bot_recipe_docs_proposal: () => {
              submit();

              return "confirmed";
            },
          },
        },
      );
      click("Use project data");
      expect(read).not.toHaveBeenCalled();
      fireEvent.change(await screen.findByLabelText("Project assignment"), {
        target: { value: scope.assignmentId },
      });
      fireEvent.change(
        await screen.findByLabelText(
          id === 130 ? "Work requirement" : "Linked change",
        ),
        { target: { value: "import" } },
      );
      expect(read).toHaveBeenCalledWith("tasks", "botEvidenceSlice");

      if (id === 135) {
        expect(screen.queryByLabelText("Page path")).toBeNull();
        click("Preview inputs");
        await screen.findByText("Review the selected inputs.");
        click("Use once");
        await screen.findByText("Private result saved.");
        expect(screen.queryByText("Review Docs proposal")).toBeNull();
        expect(review).not.toHaveBeenCalled();
        expect(submit).not.toHaveBeenCalled();

        return;
      }

      expect(screen.queryByText("Preview inputs")).toBeNull();
      fireEvent.change(screen.getByLabelText("Page path"), {
        target: { value: "release.md" },
      });
      click("Preview inputs");
      await screen.findByText("Review the selected inputs.");
      click("Use once");
      await screen.findByText("Review Docs proposal");
      expect(review).not.toHaveBeenCalled();
      click("Review Docs proposal");
      await screen.findByText("Submit Docs proposal");
      expect(review).toHaveBeenCalledWith({
        vaultId: "personal",
        path: "release.md",
      });
      fireEvent.change(screen.getByLabelText("Page path"), {
        target: { value: "other.md" },
      });
      expect(screen.queryByText("Submit Docs proposal")).toBeNull();
      expect(submit).not.toHaveBeenCalled();
    },
  );
  it("shows a separate Docs audience and exact text before sending, then checks only its receipt", async () => {
    const { service, request } = setup(129);
    const target = { vaultId: "guides", path: "guide.md" };
    const actions: string[] = [];

    const proposal = {
      audience: "Writing team",
      digest: "a".repeat(64),
      payload: {
        ...target,
        expectedSha256: "r4",
        expectedVersion: null,
        content: "Existing text and proposed change",
      },
    };

    function Connected() {
      const rpc = useRpc<typeof recipeContract>();

      const controls: RecipeControls = {
        revision: "one",
        choices: [{ label: "Manual", request }],
        create: vi.fn(),
        ...recipeClient(rpc, target),
      };

      return <RecipeChooser initialId={129} controls={controls} />;
    }

    renderSlot<object, typeof recipeContract>(
      { component: Connected },
      {},
      {
        rpc: {
          bot_recipe_assignments: () => [],
          bot_recipe_work_inputs: () => [],
          bot_recipe_checks: () => [],
          bot_recipe_preview: (input) => service.preview(input),
          bot_recipe_result: (input) =>
            service.reopen(input.request, input.review),
          bot_recipe_save_disabled: (input) =>
            service.saveDisabled(input.request, input.review),
          bot_recipe_binding: (input) => service.bindingStatus(input),
          bot_recipe_run_once: (input) =>
            service.runOnce(input.request, input.review),
          bot_recipe_docs_review: (input) => {
            expect(input.target).toEqual(target);

            return proposal;
          },
          bot_recipe_docs_proposal: (input) => {
            expect(input.target).toEqual(target);
            expect(input.digest).toBe(proposal.digest);
            actions.push(input.action);

            return input.action === "approve" ? "unconfirmed" : "confirmed";
          },
        },
      },
    );
    fireEvent.change(screen.getByLabelText("Assignment and inputs"), {
      target: { value: JSON.stringify(request) },
    });
    click("Preview inputs");
    await screen.findByText("Use once");
    click("Use once");
    await screen.findByText("Review Docs proposal");
    click("Review Docs proposal");
    await screen.findByText("Share a proposal with Writing team");
    expect(screen.getByText(proposal.payload.content)).toBeTruthy();
    expect(actions).toEqual([]);
    click("Submit Docs proposal");
    await screen.findByText("Check proposal receipt");
    expect(screen.queryByText("Submit Docs proposal")).toBeNull();
    click("Check proposal receipt");
    await screen.findByText(
      "Docs proposal created. The document is unchanged.",
    );
    expect(actions).toEqual(["approve", "reconcile"]);
  });

  it("reconciles an unacknowledged binding without a second write", async () => {
    const { props } = controls();
    const save = props.recipes.saveDisabled;

    const commit = vi.fn(async (...args: Parameters<typeof save>) => {
      await save(...args);
      throw new Error("Missing response");
    });

    props.recipes.saveDisabled = commit;
    render(<RecipeChooser controls={props} initialId={138} />);
    fireEvent.change(screen.getByLabelText("Assignment and inputs"), {
      target: { value: JSON.stringify(props.choices[0]!.request) },
    });
    click("Preview inputs");
    await screen.findByText("Use once");
    click("Add to existing bot · Disabled");
    await screen.findByText("Check receipt");
    expect(screen.queryByText("Use once")).toBeNull();
    click("Check receipt");
    await screen.findByText("Starter saved · Disabled. No schedule.");
    expect(commit).toHaveBeenCalledOnce();
  });

  it.each(["Use once", "Add to existing bot · Disabled"])(
    "requires an explicit assignment and private preview before %s",
    async (action) => {
      const { props, db } = controls();
      const view = render(<RecipeChooser controls={props} initialId={138} />);
      expect(screen.queryByText("Preview inputs")).toBeNull();
      fireEvent.change(screen.getByLabelText("Assignment and inputs"), {
        target: { value: JSON.stringify(props.choices[0]!.request) },
      });
      click("Preview inputs");
      await screen.findByText("Use once");
      expect(screen.getByText(/Selected report · report @ r4/)).toBeTruthy();

      if (action === "Use once")
        fireEvent.keyDown(screen.getByText("Cancel"), { key: "Escape" });
      else click("Cancel");
      expect(document.activeElement).toBe(screen.getByText("Preview inputs"));
      expect(db.prepare("SELECT COUNT(*) FROM recipe_runs").pluck().get()).toBe(
        0,
      );
      click("Preview inputs");
      await screen.findByText("Use once");
      click(action);
      await screen.findByText(
        action === "Use once"
          ? "Private result saved."
          : "Starter saved · Disabled. No schedule.",
      );
      expect(within(view.container).getAllByRole("status")).toHaveLength(1);
      expect(db.prepare("SELECT COUNT(*) FROM recipe_runs").pluck().get()).toBe(
        action === "Use once" ? 1 : 0,
      );
      expect(
        db.prepare("SELECT COUNT(*) FROM recipe_bindings").pluck().get(),
      ).toBe(action === "Use once" ? 0 : 1);
      view.rerender(
        <RecipeChooser
          initialId={138}
          controls={{ ...props, revision: "b", choices: [] }}
        />,
      );
      expect(screen.queryByText(/Sam/)).toBeNull();
    },
  );
});
