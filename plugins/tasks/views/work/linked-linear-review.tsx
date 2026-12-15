import { useState, useEffect, useEffectEvent } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type {
  publicationContract,
  linearReview,
} from "../../shared/publication";
import { listAllTasks, useTasksRpc } from "../../shell/data";
import { projectsInAppScope } from "../../shell/project-scope";
import { LinearTriage, type LinearRule, type Triage } from "./linear-triage";
import type { LinearWork, LinearSource } from "./linear-review";
import type { z } from "zod";

type Verified = NonNullable<z.infer<typeof linearReview>>;

function source(issue: Verified): LinearSource {
  return {
    appProjectId: issue.appProjectId,
    assignmentId: issue.assignmentId,
    generation: issue.generation,
    audience: issue.audience,
    bindingRevision: issue.bindingRevision,
    organizationId: issue.organizationId,
    issueId: issue.issueId,
    identifier: issue.evidence.identifier,
    reference: issue.request,
    fingerprint: issue.fingerprint,
  };
}

type State =
  | { kind: "loading" }
  | { kind: "held" }
  | { kind: "ready"; rule: LinearRule; triage: Triage };

export function LinkedLinearReview({ request }: { request: string }) {
  const rpc = useRpc<typeof publicationContract>();
  const tasks = useTasksRpc();
  const [state, set] = useState<State>({ kind: "loading" });
  const [attempt, retry] = useState(0);

  async function directory(projectId: string, appProjectId: string) {
    const projects = projectsInAppScope(
      (await tasks.call("listProjects", {})).projects,
      appProjectId,
    );

    const scope = projectId
      ? projects.filter((p) => p.id === projectId)
      : projects;

    const items = await Promise.all(
      scope.map((p) => listAllTasks(tasks, { projectId: p.id })),
    );

    return { projects: scope, tasks: items.flat() };
  }

  const read = () => rpc.call("workLinear", { request });

  const load = useEffectEvent(async (isCurrent: () => boolean) => {
    try {
      const issue = await read();

      if (!isCurrent()) return;

      if (!issue) {
        set({ kind: "held" });

        return;
      }

      const linked = await directory("", issue.appProjectId);

      if (!isCurrent()) return;
      const evidence = issue.evidence;

      const triage: Triage = {
        state: "draft",
        evidence,
        source: source(issue),
        directory: linked,
        body: "Review the issue reference before sharing it with your team.",
      };

      set({
        kind: "ready",
        triage,
        rule: {
          workspace: issue.organizationId,
          project: issue.appProjectId,
          teams: [evidence.team],
          status: evidence.current,
          enabled: [evidence.kind],
          account: issue.account,
          assignee: evidence.assignee,
        },
      });
    } catch {
      if (isCurrent()) set({ kind: "held" });
    }
  });

  useEffect(() => {
    let active = true;
    void load(() => active);

    return () => {
      active = false;
    };
  }, [request, attempt]);

  function refresh() {
    set({ kind: "loading" });
    retry((n) => n + 1);
  }

  if (state.kind === "loading")
    return <p role="status">Checking Linear access…</p>;

  if (state.kind === "held")
    return (
      <div className="space-y-2">
        <p role="status">
          The issue or its access changed. Check the connection in Bots.
        </p>
        <Button
          type="button"
          className="min-h-11"
          variant="outline"
          onClick={refresh}
        >
          Check again
        </Button>
      </div>
    );
  const { triage, rule } = state;

  const work: LinearWork = {
    verify: async (reference) => {
      if (reference !== request) return null;

      try {
        const issue = await read();

        if (issue) return source(issue);
      } catch {
        set({ kind: "held" });

        return null;
      }

      set({ kind: "held" });

      return null;
    },
    directory: (projectId) => directory(projectId, rule.project),
    call: rpc.call,
  };

  return (
    <>
      <LinearTriage
        triage={triage}
        rule={rule}
        refresh={async () => refresh()}
        work={work}
      />
      {triage.state === "draft" && (
        <Button
          type="button"
          className="min-h-11"
          variant="outline"
          onClick={refresh}
        >
          Refresh Linear access
        </Button>
      )}
    </>
  );
}
