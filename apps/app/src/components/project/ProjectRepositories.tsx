import { useState, useRef, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  RepositoryAction,
  RepositoryMember,
  RepositoryDraft,
  RepositoryReport,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { sdk } from "@/lib/sdk";
import { NewTabFileSearch } from "@/components/secondary-panel/NewTabFileSearch";
import { RemotePathBrowser } from "@/components/dialogs/RemotePathBrowser";
import {
  useEnvironmentFilePreview,
  useEnvironmentPullRequest,
} from "@/hooks/queries/environment-queries";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

function blank(): RepositoryDraft {
  return {
    label: "",
    source: "",
    remote: "local",
    base: "HEAD",
    branch: "",
    ownership: "create",
  };
}

type Mode =
  | { kind: "loading" }
  | { kind: "edit" }
  | { kind: "preview"; report: RepositoryReport; token: string }
  | { kind: "manage"; report: RepositoryReport }
  | {
      kind: "review";
      report: RepositoryReport;
      id: string;
      action: "remove" | "retain";
    };

export function ProjectRepositories({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");

  const choices = useQuery({
    queryKey: ["repository-parents", projectId],
    enabled: open,
    queryFn: async ({ signal }) => {
      const result = [];

      for (let offset = 0; ; offset += 100) {
        const page = await sdk.environments.list({
          projectId,
          status: "ready",
          limit: 100,
          offset,
          signal,
        });

        result.push(...page);

        if (page.length < 100) return result;
      }
    },
  });

  const env = choices.data?.find((row) => row.id === selected);

  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="min-w-0 text-sm"
    >
      <summary className="cursor-pointer py-2 font-medium">
        Coordinate repositories
      </summary>
      {open && (
        <div className="grid min-w-0 gap-3 py-2">
          {choices.isError ? (
            <p role="alert">
              Couldn’t load environments.{" "}
              <Button type="button" onClick={() => void choices.refetch()}>
                Retry
              </Button>
            </p>
          ) : choices.isPending ? (
            <p role="status">Loading environments…</p>
          ) : choices.data.length === 0 ? (
            <p>Open a project checkout before adding repositories.</p>
          ) : (
            <label>
              Parent environment
              <select
                className="block min-h-9 w-full rounded-md border bg-background px-2"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">Choose a checkout</option>
                {choices.data.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name ?? row.branchName} · {row.path} · {row.hostId}
                  </option>
                ))}
              </select>
            </label>
          )}
          {env && (
            <RepositoryEditor
              key={env.id}
              projectId={projectId}
              environmentId={env.id}
              hostId={env.hostId}
            />
          )}
        </div>
      )}
    </details>
  );
}

export function RepositoryEditor({
  projectId,
  environmentId,
  hostId,
}: {
  projectId: string;
  environmentId: string;
  hostId: string;
}) {
  const [mode, setMode] = useState<Mode>({ kind: "loading" });
  const [members, setMembers] = useState([blank(), blank()]);
  const [picker, setPicker] = useState<number | null>(null);
  const [issue, setIssue] = useState("");

  const [operation, setOperation] = useState<
    RepositoryAction["action"] | "stopping" | "stopped" | null
  >(null);

  const busy = operation !== null && operation !== "stopped";
  const [selected, setSelected] = useState<string | null>(null);

  const [observations, setObservations] = useState<
    Record<string, NonNullable<RepositoryReport["observation"]>>
  >({});

  const stop = useRef(false);
  const pending = useRef(false);
  const status = useRef<HTMLParagraphElement>(null);

  const choose = (report: RepositoryReport) =>
    setMode(
      report.members.length ? { kind: "manage", report } : { kind: "edit" },
    );

  useEffect(() => {
    const controller = new AbortController();
    void sdk.environments
      .repositories({
        environmentId,
        request: { action: "list" },
        signal: controller.signal,
      })
      .then(
        (report) => {
          if (!controller.signal.aborted) choose(report);
        },
        () => {
          if (!controller.signal.aborted)
            setIssue("Couldn’t load this repository group.");
        },
      );

    return () => {
      stop.current = true;
      controller.abort();
    };
  }, [environmentId]);

  async function run(request: RepositoryAction) {
    if (pending.current) return;
    pending.current = true;
    stop.current = false;
    setOperation(request.action);
    setIssue("");
    setPicker(null);
    setSelected(null);

    const send = (next: RepositoryAction) =>
      sdk.environments.repositories({ environmentId, request: next });

    try {
      let result = await send(request);

      if (request.action === "preview" && result.token) {
        setMode({ kind: "preview", report: result, token: result.token });

        return;
      }

      if (request.action === "reserve") {
        choose(result);

        for (const row of result.members) {
          if (stop.current) break;
          result = await send({
            action: "prepare",
            id: row.id,
            revision: row.revision,
          });
          choose(result);
        }
      }

      const observation = result.observation;

      if (observation) {
        setObservations((prev) => ({ ...prev, [observation.id]: observation }));

        if (request.action === "reviewRemoval") {
          setMode({
            kind: "review",
            id: observation.id,
            action: result.token ? "remove" : "retain",
            report: result,
          });

          return;
        }

        setSelected(observation.id);
      }

      choose(result);
    } catch (error) {
      setIssue(
        getMutationErrorMessage({
          error,
          fallbackMessage:
            "Couldn’t confirm the operation. Refresh before retrying.",
        }),
      );
    } finally {
      pending.current = false;
      setOperation(
        stop.current && request.action === "reserve" ? "stopped" : null,
      );
      status.current?.focus();
    }
  }

  function change(i: number, values: Partial<RepositoryDraft>) {
    setMembers((old) => old.map((m, j) => (j === i ? { ...m, ...values } : m)));
  }

  const report = "report" in mode ? mode.report : null;

  const target = report?.members.find(
    (m) => m.id === selected && m.checkoutId !== null,
  );

  return (
    <section
      aria-label="Repository group"
      className="grid min-w-0 gap-3 [overflow-wrap:anywhere]"
    >
      <p role="status" tabIndex={-1} ref={status}>
        {busy
          ? operation === "stopping"
            ? "Stopping after the current repository…"
            : "Updating repositories…"
          : issue ||
            (operation === "stopped"
              ? "Preparation stopped. Review cleanup for each repository. All files have been kept."
              : mode.kind === "edit"
                ? "Choose the repositories this task needs."
                : mode.kind === "preview"
                  ? "Review the paths and pinned commits."
                  : mode.kind === "loading"
                    ? "Loading repositories…"
                    : report?.ready
                      ? "All repositories ready."
                      : "Full task on hold. Inspect any ready repository.")}
      </p>
      {mode.kind === "edit" ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run({ action: "preview", members });
          }}
        >
          {members.map((m, i) => (
            <fieldset
              key={i}
              disabled={busy}
              className="grid min-w-0 gap-2 rounded-md border p-3"
            >
              <legend>Repository {i + 1}</legend>
              <label>
                Label
                <Input
                  required
                  maxLength={80}
                  value={m.label}
                  onChange={(e) => change(i, { label: e.target.value })}
                />
              </label>
              <label>
                Source folder
                <Input
                  required
                  value={m.source}
                  onChange={(e) => change(i, { source: e.target.value })}
                />
              </label>
              <Button
                type="button"
                variant="outline"
                aria-expanded={picker === i}
                onClick={() => setPicker(picker === i ? null : i)}
              >
                {picker === i ? "Use selected folder" : "Browse folders"}
              </Button>
              {picker === i && (
                <RemotePathBrowser
                  hostId={hostId}
                  allowCreateFolder={false}
                  initialPath={m.source || null}
                  onDirectoryChange={(value) => {
                    if (value && value !== m.source)
                      change(i, { source: value });
                  }}
                />
              )}
              <label>
                Checkout
                <select
                  className="block min-h-9 w-full rounded-md border bg-background px-2"
                  value={m.ownership}
                  onChange={(e) =>
                    change(i, {
                      ownership:
                        e.target.value === "create" ? "create" : "adopt",
                    })
                  }
                >
                  <option value="create">Create a new worktree</option>
                  <option value="adopt">
                    Use this checkout and keep its files
                  </option>
                </select>
              </label>
              <label>
                {m.ownership === "adopt" ? "Current branch" : "New branch"}
                <Input
                  required
                  value={m.branch}
                  onChange={(e) => change(i, { branch: e.target.value })}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label>
                  Remote or local
                  <Input
                    required
                    value={m.remote}
                    onChange={(e) => change(i, { remote: e.target.value })}
                  />
                </label>
                <label>
                  Base ref
                  <Input
                    required
                    value={m.base}
                    onChange={(e) => change(i, { base: e.target.value })}
                  />
                </label>
              </div>
              {members.length > 2 && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setMembers(members.filter((_, index) => index !== i));
                    setPicker(null);
                  }}
                >
                  Remove row
                </Button>
              )}
            </fieldset>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy || members.length >= 12}
              onClick={() => setMembers([...members, blank()])}
            >
              Add repository
            </Button>
            <Button disabled={busy} type="submit">
              Preview repositories
            </Button>
          </div>
        </form>
      ) : null}
      {report?.members.map((m) => {
        const args = { id: m.id, revision: m.revision };
        const observation = observations[m.id];

        return (
          <article
            key={m.id}
            className="grid min-w-0 gap-2 rounded-md border p-3"
          >
            <strong>
              {m.label} · {m.state}
            </strong>
            <p>
              {m.ownership === "create" ? "New worktree" : "Adopted checkout"} ·{" "}
              {m.path}
            </p>
            <p className="text-xs text-muted-foreground">
              {m.source} · {m.remote} · {m.base} at {m.pin.slice(0, 12)} →{" "}
              {m.branch}
            </p>
            {m.error && <p>{m.error}</p>}
            {m.checkoutId && <PullRequest environmentId={m.checkoutId} />}
            {observation && m.checkoutId && (
              <p>
                {observation.dirty ? "Local changes" : "Clean"} ·{" "}
                {observation.ahead} ahead · {observation.behind} behind ·{" "}
                {new Date(observation.checkedAt).toLocaleTimeString()}
              </p>
            )}
            {mode.kind === "manage" && !busy && (
              <div className="flex flex-wrap gap-2">
                {(m.state === "failed" || m.state === "planned") && (
                  <Button
                    type="button"
                    onClick={() =>
                      void run({
                        ...args,
                        action: m.state === "failed" ? "retry" : "prepare",
                      })
                    }
                  >
                    {m.state === "failed" ? "Retry" : "Prepare"} {m.label}
                  </Button>
                )}
                {m.checkoutId && (
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => void run({ ...args, action: "inspect" })}
                  >
                    Inspect {m.label}
                  </Button>
                )}
                {m.state === "ready" ||
                m.state === "planned" ||
                m.state === "failed" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      m.checkoutId
                        ? void run({ ...args, action: "reviewRemoval" })
                        : setMode({
                            kind: "review",
                            report: mode.report,
                            id: m.id,
                            action: "retain",
                          })
                    }
                  >
                    Review cleanup for {m.label}
                  </Button>
                ) : null}
              </div>
            )}
            {mode.kind === "review" && mode.id === m.id && (
              <section aria-label="Confirm cleanup">
                <p>
                  {mode.action === "remove"
                    ? "Remove only this clean worktree? Keep its branch."
                    : "Keep this checkout and remove the link? " +
                      (observation?.retain ?? "No files will change.")}
                </p>
                <ul aria-label="Retained repositories">
                  {mode.report.members
                    .filter((row) => row.id !== m.id)
                    .map((row) => (
                      <li key={row.id}>
                        {row.label} · {row.path} ·{" "}
                        {row.ownership === "adopt"
                          ? "Adopted checkout"
                          : row.state === "uncertain"
                            ? "Ownership unconfirmed"
                            : row.state === "planned"
                              ? "Not prepared"
                              : "Outside this cleanup"}
                      </li>
                    ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <Button
                    autoFocus
                    type="button"
                    disabled={busy}
                    variant="outline"
                    onClick={() => choose(mode.report)}
                  >
                    Cancel cleanup
                  </Button>
                  <Button
                    type="button"
                    disabled={busy}
                    variant="outline"
                    onClick={() =>
                      void run(
                        mode.action === "remove"
                          ? {
                              action: "remove",
                              ...args,
                              token: mode.report.token!,
                            }
                          : { action: "retain", ...args },
                      )
                    }
                  >
                    {mode.action === "remove"
                      ? "Remove worktree"
                      : "Keep files and unlink"}
                  </Button>
                </div>
              </section>
            )}
          </article>
        );
      })}
      {mode.kind === "preview" && (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy}
            type="button"
            variant="outline"
            onClick={() => setMode({ kind: "edit" })}
          >
            Edit repositories
          </Button>
          <Button
            disabled={busy}
            type="button"
            onClick={() =>
              void run({ action: "reserve", members, token: mode.token })
            }
          >
            Prepare repositories
          </Button>
        </div>
      )}
      {operation === "reserve" && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            stop.current = true;
            setOperation("stopping");
          }}
        >
          Stop after current repository
        </Button>
      )}
      {!busy && (mode.kind === "manage" || issue) && (
        <Button
          type="button"
          variant="outline"
          onClick={() => void run({ action: "list" })}
        >
          Refresh repositories
        </Button>
      )}
      {target?.checkoutId && mode.kind === "manage" && (
        <InspectFiles
          key={target.checkoutId}
          projectId={projectId}
          member={target}
          environmentId={target.checkoutId}
        />
      )}
    </section>
  );
}

function PullRequest({ environmentId }: { environmentId: string }) {
  const pr = useEnvironmentPullRequest(environmentId);
  const out = pr.data;

  return (
    <p className="text-xs">
      {pr.isError ? (
        "PR status unknown"
      ) : out?.outcome === "available" ? (
        <a href={out.pullRequest.url}>
          #{out.pullRequest.number} · {out.pullRequest.state}
        </a>
      ) : out?.outcome === "absent" ? (
        "No PR"
      ) : pr.isPending ? (
        "Checking PR…"
      ) : (
        "PR unavailable"
      )}
      {pr.dataUpdatedAt > 0 &&
        " · " + new Date(pr.dataUpdatedAt).toLocaleTimeString()}
    </p>
  );
}

function InspectFiles({
  projectId,
  member,
  environmentId,
}: {
  projectId: string;
  member: RepositoryMember;
  environmentId: string;
}) {
  const [file, setFile] = useState<string | null>(null);

  const preview = useEnvironmentFilePreview(environmentId, file, {
    kind: "working-tree",
  });

  return (
    <div className="grid min-w-0 gap-2">
      <strong>
        Inspecting {member.label} · {member.path}
      </strong>
      <NewTabFileSearch
        projectId={projectId}
        environmentId={environmentId}
        currentThreadId=""
        recentItemsThreadId={null}
        autoFocus={false}
        actions={[]}
        onAutoFocusHandled={() => {}}
        onSelect={(selection) => {
          if (selection.source !== "workspace") return;

          const position =
            "position" in selection ? selection.position : undefined;

          if (
            position !== undefined &&
            (!position ||
              typeof position !== "object" ||
              !("environmentId" in position) ||
              position.environmentId !== environmentId)
          )
            return;
          setFile(selection.path);
        }}
      />
      {file && (
        <div>
          <p>
            {member.label} · {file}
          </p>
          {preview.isError ? (
            <p>File unavailable.</p>
          ) : preview.data?.kind === "text" ? (
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap">
              {preview.data.content}
            </pre>
          ) : (
            <p>
              {preview.isPending ? "Opening…" : "No text preview available."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
