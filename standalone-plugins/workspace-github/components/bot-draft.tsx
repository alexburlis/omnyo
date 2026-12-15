import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@omnyo/shared-ui/dialog";
import type { DraftCommand, DraftState, DraftView } from "../bot-draft-contract.js";
import type { githubRpcContract } from "../server.js";

type Target = { repo: string; number: number };

type Review =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready" | "pending"; view: DraftView };

type Action = DraftCommand["action"];

function heading(state: DraftState) {
  switch (state.phase) {
    case "review":
      return "Push a branch and open a draft?";
    case "stale":
      return "Publication stopped before push";
    case "private":
      return "Patch kept private";
    case "pushing":
      return "Branch push unconfirmed";
    case "branch":
      return "Branch pushed · Draft not opened";
    case "drafting":
      return "Branch pushed · Draft unknown";
    case "verified":
      return "Draft PR #" + state.number + " opened · Private link pending";
    case "delivered":
      return "Draft PR #" + state.number + " opened";
  }
}

const reasons = {
  changed: "The evidence or access changed. Check the current patch and grants.",
  conflict: "GitHub differs from the review. Check the branch and pull request.",
  access: "Publication access changed. Check the account and grants.",
  unavailable: "The publisher could not confirm the result. Check the receipt.",
};

const actionStyle = "min-h-11 h-auto whitespace-normal rounded-md px-3 py-2 text-sm";

function Publication({ repo, number, requestId }: { requestId: string } & Target) {
  const rpc = useRpc<typeof githubRpcContract>();
  const [review, setReview] = useState<Review>({ kind: "idle" });
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const view = "view" in review ? review.view : undefined;
  const state = view?.state;
  const intent = view?.intent;
  const confirmed = state && ["branch", "drafting", "verified", "delivered"].includes(state.phase);
  const uncertain = state?.phase === "pushing" || state?.phase === "drafting";
  const pending = review.kind === "pending";

  const status =
    review.kind === "failed"
      ? "Review unavailable. Reopen to check the saved result."
      : pending
        ? "Checking publication…"
        : state
          ? heading(state)
          : "Checking the tested patch…";

  const destination = "https://github.com/" + repo;

  const changeOpen = (next: boolean) => {
    setOpen(next);

    if (next && !busy.current) void act("review");
  };

  async function act(action: Action) {
    if (busy.current || (action !== "review" && !view)) return;
    busy.current = true;
    setReview(view && action !== "review" ? { kind: "pending", view } : { kind: "loading" });

    try {
      const target = { repo, number, requestId };

      const next = await rpc.call(
        "botDraft",
        action === "review" ? { ...target, action } : { ...target, action, digest: view!.digest },
      );

      setReview({ kind: "ready", view: next });
    } catch {
      setReview({ kind: "failed" });
    } finally {
      busy.current = false;
      title.current?.focus();
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          ref={trigger}
          variant="outline"
          className={actionStyle + " w-full [overflow-wrap:anywhere]"}
        >
          {state ? heading(state) : "Review tested patch"} · {requestId}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] w-full max-w-4xl overflow-auto [overflow-wrap:anywhere]"
        onEscapeKeyDown={(event) => {
          if (expanded && view?.patch) {
            event.preventDefault();
            setExpanded(false);
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          title.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <DialogTitle tabIndex={-1} ref={title} className="pr-6">
          Publish a draft PR
        </DialogTitle>
        <DialogDescription>
          {repo} · Pull request #{number}
        </DialogDescription>
        <p role="status" className="font-medium">
          {status}
          {view?.problem && " · " + reasons[view.problem]}
        </p>
        {review.kind === "failed" && (
          <Button className={actionStyle} onClick={() => void act("review")}>
            Reopen review
          </Button>
        )}
        {intent && state && view && (
          <div className="@container min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">
            <div className="grid min-w-0 gap-4 @[40rem]:grid-cols-[minmax(0,1fr)_16rem]">
              <section aria-label="Reviewed publication" className="grid min-w-0 gap-2">
                <p>
                  {intent.projectId} ·{" "}
                  {intent.identity.mode === "app" ? "GitHub App" : "Personal GitHub"} ·{" "}
                  {intent.identity.login} (ID {intent.identity.actorId})
                </p>
                <p>
                  {intent.repo} · Repository ID {intent.repositoryId}
                </p>
                <p>
                  Base <code>{intent.baseBranch}</code> at <code>{intent.baseSha}</code>
                </p>
                <p>
                  New branch <code>{intent.branch}</code>
                </p>
                <p>
                  Commit to push <code>{intent.publishedHead}</code>
                </p>
                <strong>Draft · {intent.title}</strong>
                <pre className="min-w-0 whitespace-pre-wrap rounded-md border p-3 text-xs select-text">
                  {intent.body}
                </pre>
                <p>
                  Patch <code>{intent.patchDigest}</code>
                </p>
                <ul>
                  {intent.checks.map((test, index) => (
                    <li key={index}>{test.name} · Passed</li>
                  ))}
                </ul>
                <p>Files ({intent.files.length})</p>
                <ul>
                  {intent.files.map((file) => (
                    <li key={file}>
                      <code>{file}</code>
                    </li>
                  ))}
                </ul>
                {view.patch && (
                  <details
                    open={expanded}
                    onToggle={(event) => setExpanded(event.currentTarget.open)}
                  >
                    <summary className="min-h-11 cursor-pointer py-3 focus-visible:outline">
                      Review exact change
                    </summary>
                    <pre className="whitespace-pre-wrap text-xs select-text">{view.patch}</pre>
                  </details>
                )}
              </section>
              <div className="flex min-w-0 flex-col gap-2">
                {confirmed && (
                  <a
                    className="min-h-11 underline focus-visible:outline"
                    href={destination + "/tree/" + intent.branch}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View pushed branch {intent.branch}
                  </a>
                )}
                {(state.phase === "delivered" || state.phase === "verified") && (
                  <a
                    className="min-h-11 underline focus-visible:outline"
                    href={destination + "/pull/" + state.number}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open draft PR #{state.number}
                  </a>
                )}
                {state.phase === "review" && (
                  <>
                    <p>
                      Repository readers will see the new branch, commit and draft PR. The original
                      branch stays unchanged.
                    </p>
                    <Button
                      className={actionStyle}
                      disabled={pending || Boolean(view.problem) || !view.patch}
                      onClick={() => void act("approve")}
                    >
                      Push branch and open draft PR
                    </Button>
                    <Button
                      className={actionStyle}
                      variant="outline"
                      disabled={pending}
                      onClick={() => void act("decline")}
                    >
                      Keep patch private
                    </Button>
                  </>
                )}
                {uncertain && (
                  <>
                    <p>
                      GitHub may have received this request. Checking the receipt makes no changes.
                    </p>
                    <Button
                      className={actionStyle}
                      disabled={pending}
                      onClick={() => void act("check")}
                    >
                      {state.phase === "pushing" ? "Check branch receipt" : "Check draft receipt"}
                    </Button>
                    <Button
                      className={actionStyle}
                      variant="outline"
                      onClick={() => changeOpen(false)}
                    >
                      Leave on hold
                    </Button>
                  </>
                )}
                {state.phase === "branch" && (
                  <>
                    <p>The branch remains on GitHub. Repository readers can see it.</p>
                    {view.problem && (
                      <p>Review the branch on GitHub before taking any further action.</p>
                    )}
                    {!view.problem && (
                      <Button
                        className={actionStyle}
                        disabled={pending}
                        onClick={() => void act("continue")}
                      >
                        Open approved draft PR
                      </Button>
                    )}
                    <Button
                      className={actionStyle}
                      variant="outline"
                      onClick={() => changeOpen(false)}
                    >
                      Keep branch
                    </Button>
                  </>
                )}
                {state.phase === "private" && (
                  <p>The tested patch stays available privately. Nothing was pushed.</p>
                )}
                {state.phase === "stale" && (
                  <Button
                    className={actionStyle}
                    disabled={pending}
                    onClick={() => void act("review")}
                  >
                    Review current patch
                  </Button>
                )}
                {state.phase === "verified" && (
                  <Button
                    className={actionStyle}
                    disabled={pending}
                    onClick={() => void act("check")}
                  >
                    Update private request link
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function BotDraftInspector({ repo, number }: Target) {
  const rpc = useRpc<typeof githubRpcContract>();
  const [ids, setIds] = useState<string[] | null>([]);
  const generation = useRef(0);

  const load = useCallback(() => {
    const request = ++generation.current;
    void rpc.call("draftRequests", { repo, number }).then(
      (result) => {
        if (generation.current === request) setIds(result);
      },
      () => {
        if (generation.current === request) setIds(null);
      },
    );
  }, [rpc, repo, number]);

  useEffect(() => {
    load();

    return () => {
      generation.current++;
    };
  }, [load]);
  useRealtime("data-changed", load);

  if (!ids) return <p role="status">Patch reviews unavailable. Refresh GitHub to try again.</p>;

  if (!ids.length) return null;

  return (
    <section aria-label="Tested patches" className="grid min-w-0 gap-2 p-3">
      {ids.map((id) => (
        <Publication key={id} requestId={id} repo={repo} number={number} />
      ))}
    </section>
  );
}
