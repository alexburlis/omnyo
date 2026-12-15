import { createHash } from "node:crypto";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type { SuggestionReader } from "./bot-suggestions.js";
import type { EvidenceScope } from "./bot-suggestion-contract.js";
import { reviewInput } from "./recipe-review.js";
import type { createBotAccess } from "./bot-access.js";
import { recipeFor } from "./bot-recipes.js";
import { recipeDocsRpc, requireOwner } from "./recipe-docs.js";
import type { RecipeOwners, WorkInputs } from "./recipe-rpc.js";
import { digest, type RecipeRequest } from "./recipe-service.js";
import { assignment, type Evidence, type Source } from "./recipe-source.js";

function scopeFor(scope: EvidenceScope) {
  const { audienceId, audienceEpoch, ...fields } = scope;

  if (audienceId !== "private")
    throw new Error("Choose a private project assignment.");

  return assignment.parse({ ...fields, audience: audienceId, audienceEpoch });
}

function changed(): never {
  throw new Error(
    "Project access or evidence changed. Review the starter again.",
  );
}

export function projectRecipes(
  api: PluginApi,
  access: Pick<ReturnType<typeof createBotAccess>, "reviewAccess">,
  reader: SuggestionReader,
): RecipeOwners {
  const privateAsk = api.experimental_botSubmissions?.privateAsk;
  const directory = api.experimental_botSources?.suggestions;

  function active({ scope }: Pick<RecipeRequest, "scope">, ctx: Context) {
    requireOwner(ctx, scope);

    const live = reader.assignment(scope, ctx);

    if (
      !live ||
      live.state !== "active" ||
      live.expiresAt <= Date.now() ||
      digest(scopeFor(live.scope)) !== digest(scope)
    )
      return changed();

    return live.scope;
  }

  function selectedWork(
    { scope, work: pin, recipeId }: WorkInputs,
    ctx: Context,
  ) {
    const current = active({ scope }, ctx);

    const work = directory?.work();

    if (!work) return changed();

    const slice = work.verify(
      current,
      pin,
      ctx,
      recipeId === 130 ? "recipe" : "briefing",
    );

    if (
      !slice?.items ||
      slice.problems.includes("links") ||
      slice.reference !== pin.reference ||
      slice.expiresAt <= Date.now()
    )
      return changed();

    return slice.items.slice(0, 500).flatMap((row) => {
      if (recipeId !== 130 && !row.merge) return [];
      const merge = row.merge;

      const label = merge
        ? row.title +
          " · " +
          merge.repo +
          " #" +
          String(merge.number) +
          " · " +
          merge.sha.slice(0, 10) +
          "^1…" +
          merge.sha.slice(0, 10)
        : row.taskKey + " · " + row.title;

      return [
        {
          row,
          label: label.slice(0, 2048),
          subject: digest([row.taskId, merge?.id, merge?.sha]),
        },
      ];
    });
  }

  function docsSource(request: RecipeRequest, ctx: Context) {
    const { work, recipeId, scope, window, document } = request;

    if (
      !document ||
      !work ||
      (recipeId !== 129 && recipeId !== 130 && recipeId !== 133) ||
      window.kind !== "selection" ||
      window.subjects.length !== 1
    )
      return changed();

    const selection = selectedWork({ work, scope, recipeId }, ctx).find(
      (s) => s.subject === window.subjects[0],
    );

    if (!selection) return changed();

    return selection;
  }

  function currentDocs() {
    const registration = api.experimental_botSources?.inspect(
      "simple-notes",
      "0.2.3",
    );

    return registration?.kind === "active" ? registration.registrationId : null;
  }

  async function resolveDocs(request: RecipeRequest, ctx: Context) {
    const target = request.document;
    const registration = currentDocs();

    if (!registration || !target) return null;
    const selection = docsSource(request, ctx);
    const doc = recipeDocsRpc(api.sdk.plugins);

    const [destination, note] = await Promise.all([
      doc.destination(target.vaultId),
      doc.readNote(target),
    ]);

    const proof = digest([
      registration,
      destination,
      target,
      note.sha256,
      selection.row,
    ]);

    function current() {
      return (
        currentDocs() === registration &&
        digest(docsSource(request, ctx).row) === digest(selection.row)
      );
    }

    if (!current()) return changed();

    return { current, proof, destination, sha: note.sha256 };
  }

  type Page = NonNullable<Awaited<ReturnType<typeof resolveDocs>>>;

  function draftRows(
    request: RecipeRequest,
    ctx: Context,
    page: Page,
    source: Source,
  ): Evidence[] {
    const { projectId, assignmentId, generation } = request.scope;
    const { row, subject } = docsSource(request, ctx);
    const { merge } = row;

    const common = {
      projectId,
      assignmentId,
      generation,
      id: row.taskId,
      revision: digest(row),
      subject,
      at: Date.parse(row.updated),
      link: "/plugins/tasks/tasks/task/" + encodeURIComponent(row.taskKey),
    };

    if (source === "requirements")
      return [
        {
          ...common,
          source,
          origin: "work",
          requirement: row.title,
          decision: null,
          acceptance: null,
        },
      ];

    if (!merge || !request.document) return changed();
    const base = merge.sha + "^1";
    const head = merge.sha;

    switch (source) {
      case "page":
        return [
          {
            ...common,
            source,
            id: digest(request.document),
            revision: page.sha,
            path: request.document.path,
            anchor: "End of page",
            link: "/plugins/simple-notes",
          },
        ];
      case "changes":
        return [
          {
            ...common,
            source,
            revisionRange: base + "…" + head,
            summary:
              row.title + " · " + merge.repo + " #" + String(merge.number),
          },
        ];
      case "range":
        return [{ ...common, source, base, head, requiredChecks: [] }];
      case "pulls":
        return [
          {
            ...common,
            source,
            number: merge.number,
            category: merge.repo,
            effect: row.title,
          },
        ];
      default:
        return changed();
    }
  }

  async function selectedReport(request: RecipeRequest) {
    const { scope, report, window } = request;

    if (
      !report ||
      request.recipeId !== 138 ||
      window.kind !== "selection" ||
      window.subjects.length !== 1
    )
      return changed();

    const {
      threadId,
      messageId,
      revision,
      start,
      end,
      digest: subject,
    } = report.selection;

    const seq = Number(messageId);

    if (
      !Number.isSafeInteger(seq) ||
      String(seq) !== messageId ||
      seq < 1 ||
      end <= start ||
      end - start > 2048 ||
      window.subjects[0] !== subject
    )
      return changed();
    const id = threadId + "#msg=" + messageId;

    const current = () =>
      privateAsk?.source(scope.projectId, id, revision) === true;

    if (!current()) return changed();

    const { message } = await api.sdk.threads.message({
      threadId,
      seq,
      before: 0,
      after: 0,
    });

    const symptom = message.text.slice(start, end);

    const sha = (text: string) =>
      createHash("sha256").update(text).digest("hex");

    if (
      message.messageSeq !== seq ||
      message.threadId !== threadId ||
      end > message.text.length ||
      sha(message.text) !== revision ||
      sha(symptom) !== subject ||
      !symptom.trim() ||
      /[\uD800-\uDFFF]/u.test(symptom) ||
      !current()
    )
      return changed();

    const row: Evidence = {
      source: "reports",
      id,
      subject,
      revision,
      projectId: scope.projectId,
      assignmentId: scope.assignmentId,
      generation: scope.generation,
      at: message.createdAt,
      link: "/threads/" + encodeURIComponent(threadId) + "#msg=" + messageId,
      reporter: report.reporter,
      symptom,
      missing: ["Reproduction evidence not attached"],
    };

    return { row, current };
  }

  type CheckPage = Awaited<ReturnType<SuggestionReader["read"]>>;

  function checks(page: CheckPage, scope: EvidenceScope) {
    if (
      !page ||
      page.issuer !== "GitHub" ||
      page.expiresAt <= Date.now() ||
      digest(scopeFor(page.scope)) !== digest(scopeFor(scope))
    )
      return null;

    const current = page.current();

    if (!current) return null;

    return current.flatMap((check) => {
      if (
        check.kind !== "check" ||
        check.dismissed ||
        !check.latest ||
        check.currentHead !== check.head ||
        !/^[a-f0-9]{40}$/u.test(check.head)
      )
        return [];

      const {
        name,
        attempt,
        title,
        head,
        revision,
        reference,
        objectId,
        changedAt,
      } = check;

      const subject = digest([objectId, head, revision, reference]);
      const label = title + " · " + name + " #" + String(attempt);

      const status = check.pending
        ? "pending"
        : ["failure", "timed_out"].includes(check.conclusion)
          ? "failed"
          : check.conclusion === "success"
            ? "passed"
            : "unknown";

      return [
        {
          check,
          label,
          subject,
          name,
          attempt,
          head,
          revision,
          id: objectId,
          at: changedAt,
          status,
          link:
            "/plugins/workspace-github/workspace-github/pulls/" +
            check.repo.split("/").map(encodeURIComponent).join("/") +
            "/" +
            String(check.prNumber),
        } as const,
      ];
    });
  }

  function slice(
    request: RecipeRequest,
    ctx: Context,
    source: Source,
    page: CheckPage,
  ): Evidence[] | null {
    const live = active(request, ctx);
    const { projectId, assignmentId, generation } = request.scope;
    const base = { projectId, assignmentId, generation };

    if (source === "github.checks.read") {
      const current = checks(page, live);
      const selection = request.window;

      if (
        !current ||
        selection.kind !== "selection" ||
        !selection.subjects.every((subject) =>
          current.some((check) => check.subject === subject),
        )
      )
        return null;

      return current
        .filter((check) => selection.subjects.includes(check.subject))
        .map(({ label, check: _check, ...row }) => ({
          ...base,
          source,
          ...row,
          detail: label,
        }));
    }

    if (source === "merges" || source === "work" || source === "deployments") {
      const work = directory?.work();

      if (!request.work || !work) return null;

      const verified = work.verify(
        live,
        request.work,
        ctx,
        request.recipeId === 128 || request.recipeId === 135
          ? "briefing"
          : "recipe",
      );

      if (
        !verified?.items ||
        verified.problems.includes("links") ||
        verified.expiresAt <= Date.now() ||
        verified.reference !== request.work.reference
      )
        return null;

      const { window } = request;
      const selection = request.recipeId === 135;

      const subjectFor = (
        taskId: string,
        merge: { id: string; sha: string },
      ) =>
        selection
          ? digest([taskId, merge.id, merge.sha])
          : digest([taskId, merge.id]);

      let items = verified.items;

      if (selection) {
        if (window.kind !== "selection" || window.subjects.length !== 1)
          return null;
        items = items
          .slice(0, 500)
          .filter(
            (row) =>
              row.merge &&
              subjectFor(row.taskId, row.merge) === window.subjects[0],
          );

        if (!items.length) return null;
      }

      if (source === "merges") {
        if (!selection) return null;

        return items.flatMap((row) => {
          const { merge } = row;

          if (!merge) return [];
          const subject = subjectFor(row.taskId, merge);

          return [
            {
              ...base,
              source,
              id: subject,
              subject,
              revision: digest([merge.id, merge.sha, merge.at]),
              at: Date.parse(merge.at),
              merge: merge.sha,
              head: null,
              link:
                "/plugins/tasks/tasks/task/" + encodeURIComponent(row.taskKey),
            },
          ];
        });
      }

      if (source === "deployments") {
        return items.flatMap((row) => {
          const proof = row.merge?.deployment;

          if (!row.merge || !proof) return [];

          return [
            {
              ...base,
              source,
              id: digest([row.taskId, row.merge.id, proof.identity]),
              subject: subjectFor(row.taskId, row.merge),
              revision: digest(row.merge),
              at: Date.parse(proof.at),
              environment: proof.environment,
              proof: proof.proof,
              detail: proof.sha,
              merge: row.merge.sha,
              link:
                "/plugins/tasks/tasks/task/" + encodeURIComponent(row.taskKey),
            },
          ];
        });
      }

      return verified.items.map((row) => ({
        ...base,
        source,
        id: row.merge ? digest([row.taskId, row.merge.id]) : row.taskId,
        subject: row.merge ? digest([row.taskId, row.merge.id]) : row.taskKey,
        revision: digest(row),
        at: Date.parse(row.updated),
        key: row.taskKey,
        title: row.title,
        link: "/plugins/tasks/tasks/task/" + encodeURIComponent(row.taskKey),
        status: row.merge
          ? "merged"
          : row.status === "done"
            ? "completed"
            : row.status === "blocked"
              ? "blocked"
              : row.status === "in_progress" || row.status === "in_review"
                ? "active"
                : "open",
        dependencies: [],
        owner: null,
        head: row.merge?.sha ?? null,
      }));
    }

    if (source === "waits" && privateAsk?.openWaits)
      return privateAsk.openWaits(projectId).map((w) => ({
        ...base,
        source,
        id: w.id,
        subject: w.threadId,
        revision: digest(w),
        at: w.changedAt,
        link: "/threads/" + encodeURIComponent(w.threadId),
        question: "Waiting for " + w.kind,
        state: "open",
        owedBy: "unknown",
      }));

    if (source === "questions" && privateAsk?.questions)
      return privateAsk.questions(projectId, null).map((q) => ({
        ...base,
        source,
        id: q.id,
        subject: q.threadId,
        revision: digest(q),
        at: q.updatedAt,
        link: "/threads/" + encodeURIComponent(q.threadId),
        question: "Answer an open question",
        state: "open",
        owedBy: live.ownerId,
      }));

    return null;
  }

  return {
    workInputs(input, ctx) {
      const choices = new Map(
        selectedWork(input, ctx).map(({ subject, label }) => [subject, label]),
      );

      return Array.from(choices, ([subject, label]) => ({ subject, label }));
    },
    docs(ctx) {
      return {
        async resolve({ request }, target) {
          if (
            !request.document ||
            request.document.vaultId !== target.vaultId ||
            request.document.path !== target.path
          )
            return changed();
          const resolved = await resolveDocs(request, ctx);

          if (!resolved) return changed();

          return {
            audience: resolved.destination.audience,
            destinationRevision: resolved.destination.revision,
            expectedSha256: resolved.sha,
            current: resolved.current,
          };
        },
      };
    },
    async checks(scope, ctx) {
      const current = active({ scope }, ctx);
      const page = await reader.read("GitHub", current, ctx);
      const rows = checks(page, active({ scope }, ctx));

      if (!rows) return changed();

      return rows
        .slice(0, 500)
        .map(({ label, subject }) => ({ label, subject }));
    },
    assignments(projectId, ctx) {
      return reader.list(projectId, ctx).flatMap((choice) => {
        const live = reader.assignment(choice, ctx);

        if (!live || live.state !== "active" || live.expiresAt <= Date.now())
          return [];
        const scope = scopeFor(live.scope);
        requireOwner(ctx, scope);

        return [{ label: choice.name, scope }];
      });
    },
    authority(ctx) {
      function review(request: RecipeRequest) {
        return reviewInput(api, access, request, () => {
          const window = request.window;

          if (window.kind !== "selection" || window.subjects.length !== 1)
            return;

          const matches = checks(checksPage, active(request, ctx))?.filter(
            (item) => item.subject === window.subjects[0],
          );

          return matches?.length === 1 ? matches[0] : undefined;
        });
      }

      let checksPage: CheckPage = null;
      let page: Page | null = null;
      let report: Awaited<ReturnType<typeof selectedReport>> | null = null;

      function snapshot(request: RecipeRequest, source: Source) {
        if (report && !report.current()) return changed();

        const rows =
          request.recipeId === 116 && source === "github.checks.read"
            ? (review(request)?.checks ??
              slice(request, ctx, source, checksPage))
            : report && source === "reports"
              ? [report.row]
              : page
                ? draftRows(request, ctx, page, source)
                : slice(request, ctx, source, checksPage);

        if (!rows) return null;

        return {
          source,
          scope: request.scope,
          grant: digest([source, request.scope, rows]),
          rows: rows.slice(0, 500),
          omitted:
            rows.length > 500
              ? ["Only the 500 most recent records are available."]
              : [],
        };
      }

      return {
        async resolve(request) {
          const current = active(request, ctx);
          const spec = recipeFor(request.recipeId, request.version);

          const sources = [
            ...new Set([...spec.required, ...spec.optional]),
          ].filter((name): name is Source => name !== "simple-notes");

          if (request.report) report = await selectedReport(request);

          if (spec.destination === "Docs")
            page = await resolveDocs(request, ctx);
          else if (request.document) return changed();

          if (
            sources.includes("github.checks.read") ||
            request.recipeId === 119
          )
            checksPage = await reader.read("GitHub", current, ctx);

          function grants() {
            const result: Partial<Record<Source | "simple-notes", string>> = {};

            if (page) {
              if (!page.current()) return changed();
              result["simple-notes"] = page.proof;
            }

            for (const source of sources) {
              const page =
                source === "github.diff.read"
                  ? review(request)
                  : snapshot(request, source);

              if (page) result[source] = page.grant;
            }

            return result;
          }

          const initial = grants();

          return {
            scope: request.scope,
            grants: initial,
            ownerAdminInteractive:
              ctx.experimental_humanActionContext?.ownerAdminInteractive ===
              true,
            current: () => {
              active(request, ctx);

              return digest(initial) === digest(grants());
            },
          };
        },
        async read(request, source, grant) {
          if (source === "github.diff.read") {
            const selected = review(request);

            if (!selected || selected.grant !== grant) return changed();

            return selected.read();
          }

          const page = snapshot(request, source);

          if (!page || page.grant !== grant) return changed();

          return page;
        },
      };
    },
  };
}
