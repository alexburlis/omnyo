import { useEffect, useRef, useState, type ReactNode } from "react";
import { UrlLink, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { errorText, useSpawn, type PullDetail } from "../data.js";
import type { githubRpcContract } from "../server.js";
import type { ReviewContext } from "../pull-review.js";
import { ReviewFiles, type ReviewTools } from "./review-browser.js";
import { ReviewForm, type Draft } from "./review-form.js";

const tabs = ["Conversation", "Files changed", "Commits", "Checks"] as const;

type Tab = (typeof tabs)[number];

type Detail =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; context: ReviewContext; pull: PullDetail };

type Props = {
  pull: PullDetail;
  initial: "conversation" | "files";
  onShowShortcuts?: () => void;
  close: () => void;
  reload: () => void;
  stale: boolean;
  children: ReactNode;
  checks: (tools: ReviewTools) => ReactNode;
};

export function ReviewWorkspace({
  pull,
  initial,
  onShowShortcuts,
  close,
  reload,
  stale,
  checks,
  children,
}: Props) {
  const { headRefOid: head, baseRefOid: base, repo, number } = pull;
  const rpc = useRpc<typeof githubRpcContract>();
  const [tab, setTab] = useState<Tab>(initial === "files" ? "Files changed" : "Conversation");
  const [detail, setDetail] = useState<Detail>({ kind: "loading" });

  const [pending, setPending] = useState<{
    draft: Draft;
    head: string | undefined;
    base: string | undefined;
    login: string;
  } | null>(null);

  const draft = pending?.draft;
  const [minimized, setMinimized] = useState(false);
  const [notice, setNotice] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const { spawn, spawningKey } = useSpawn();
  useEffect(() => {
    let current = true;

    if (!head || !base) {
      setDetail({
        kind: "failed",
        message: "Missing commit information. Reload the pull request.",
      });

      return;
    }

    setDetail({ kind: "loading" });
    rpc.call("reviewContext", { repo, number, head, base }).then(
      (context) => {
        if (current) setDetail({ kind: "ready", context, pull });
      },
      (error) => {
        if (current) setDetail({ kind: "failed", message: errorText(error) });
      },
    );

    return () => {
      current = false;
    };
  }, [rpc, pull, repo, number, head, base]);
  useEffect(() => {
    const node = root.current;

    if (!node) return;

    if (draft && !minimized)
      node
        .querySelector<HTMLElement>("form textarea,form input,form select,form [data-cancel]")
        ?.focus();
    else if (tab === "Files changed")
      node.querySelector<HTMLElement>("[data-review-files]")?.focus({ preventScroll: true });
    else node.focus({ preventScroll: true });
  }, [tab, draft, minimized]);
  const context = detail.kind === "ready" && detail.pull === pull ? detail.context : null;
  const open = pull.state === "OPEN" || pull.state === "DRAFT";
  const canAct = !stale && !!context?.personal && !draft;

  const changed = pending && (pending.head !== head || pending.base !== base);

  const verified = !!(
    pending &&
    open &&
    !stale &&
    context?.personal &&
    context.login === pending.login &&
    head &&
    base
  );

  const tools: ReviewTools = {
    pull,
    context,
    edit:
      canAct && open
        ? (next) => {
            setPending({ draft: next, head, base, login: context?.login ?? "" });
            setNotice("");
            setMinimized(false);
          }
        : null,
    ask:
      canAct && head && !spawningKey
        ? (target) => spawn("pr", repo, number, { head, target })
        : null,
  };

  const failures = pull.checks.filter((c) => c.status === "failure").length;

  const counts = [
    pull.comments.length + pull.reviewThreads.length,
    pull.changedFiles,
    context?.commits.length,
    failures ? failures + " failed" : pull.checks.length,
  ];

  return (
    <div
      ref={root}
      tabIndex={-1}
      data-review-workspace=""
      className="@container/review flex h-full min-h-0 flex-col outline-none"
      onKeyDown={(e) => {
        if (
          e.ctrlKey ||
          e.altKey ||
          e.metaKey ||
          e.defaultPrevented ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLSelectElement ||
          !(e.target instanceof HTMLElement) ||
          e.target.closest("[role=dialog],[role=menu],form,[contenteditable=true]")
        )
          return;
        const dest = e.key === "d" ? tabs[1] : tabs[Number(e.key) - 1];

        if (dest) {
          e.preventDefault();
          setTab(dest);
        }
      }}
    >
      <div
        className={cn(
          "shrink-0 overflow-auto border-b border-border-seam",
          draft && !minimized ? "max-h-[75%]" : "max-h-[55%]",
        )}
      >
        <div className="flex flex-wrap items-center gap-2 p-2 text-sm">
          <Button size="sm" variant="ghost" onClick={close} disabled={!!draft}>
            ← Preview
          </Button>
          <div className="min-w-0 flex-1 basis-44">
            <h2 className="truncate font-semibold" title={pull.title}>
              {pull.title}
            </h2>
            <UrlLink className="text-xs text-muted-foreground" href={pull.url}>
              {repo}#{number} · {head?.slice(0, 8)} ↗
            </UrlLink>
          </div>
          <Button size="sm" variant="outline" onClick={reload}>
            Reload
          </Button>
          {pending && (
            <Button
              size="sm"
              variant="outline"
              aria-expanded={!minimized}
              onClick={() => setMinimized(!minimized)}
            >
              {minimized ? "Resume draft" : "Hide draft"}
            </Button>
          )}
          {onShowShortcuts && (
            <Button
              size="sm"
              variant="ghost"
              aria-label="Keyboard shortcuts"
              onClick={onShowShortcuts}
            >
              ?
            </Button>
          )}
          {tools.edit && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => tools.edit?.({ kind: "reviewer" })}
              >
                Reviewers
              </Button>
              <Button size="sm" variant="outline" onClick={() => tools.edit?.({ kind: "draft" })}>
                {pull.state === "DRAFT" ? "Ready for review…" : "Convert to draft…"}
              </Button>
              <Button size="sm" onClick={() => tools.edit?.({ kind: "review" })}>
                Review changes
              </Button>
            </>
          )}
        </div>
        {notice && (
          <p role="status" className="px-3 text-xs">
            {notice}
          </p>
        )}
        {stale && (
          <p role="status" className="px-3 text-xs">
            Showing last loaded details. Reload to verify this revision.
          </p>
        )}
        {detail.kind === "failed" && (
          <p role="alert" className="px-3 text-xs text-destructive-text">
            Review details unavailable. {detail.message}
          </p>
        )}
        {context?.partial && (
          <p className="px-3 text-xs">
            Showing the latest 100 entries per category.{" "}
            <UrlLink href={pull.url}>See full history</UrlLink>
          </p>
        )}
        {context && !context.personal && (
          <p className="px-3 text-xs">
            GitHub App · Read only. <UrlLink href={pull.url}>Review on GitHub</UrlLink>
          </p>
        )}
        {pending && context && pending.login !== context.login && (
          <p role="alert">Switch back to @{pending.login} and reload to continue this draft.</p>
        )}
        {pending && !open && (
          <p role="alert">This pull request is closed. You can still copy your draft.</p>
        )}
        {pending && (
          <div hidden={minimized}>
            <ReviewForm
              pull={pull}
              draft={pending.draft}
              login={pending.login}
              disabled={!verified}
              previousHead={changed ? pending.head : undefined}
              confirmRevision={() => setPending({ ...pending, head, base })}
              close={() => setPending(null)}
              sent={() => {
                setPending(null);
                setNotice("Sent to GitHub.");
                reload();
              }}
            />
          </div>
        )}
        <nav
          aria-label="Review sections"
          className="grid grid-cols-2 @[32rem]/review:flex @[32rem]/review:flex-wrap"
        >
          {tabs.map((name, i) => (
            <button
              type="button"
              key={name}
              onClick={() => setTab(name)}
              aria-current={tab === name ? "page" : undefined}
              className={cn(
                "min-w-0 break-words border-b-2 px-1 py-2 text-xs @[32rem]/review:px-3",
                tab === name
                  ? "border-timeline-accent font-semibold"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {name}{" "}
              <span
                className={cn("tabular-nums", i === 3 && failures > 0 && "text-destructive-text")}
              >
                {counts[i]}
              </span>
            </button>
          ))}
        </nav>
      </div>
      <div hidden={tab !== "Conversation"} inert={!!draft} className="min-h-0 overflow-y-auto">
        {children}
      </div>
      <div className={tab === "Files changed" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <ReviewFiles
          key={head + "-" + base}
          {...tools}
          reanchor={
            verified && changed && pending?.draft.kind === "line"
              ? (anchor) => {
                  setPending({ ...pending, head, base, draft: { kind: "line", anchor } });
                  setMinimized(false);
                }
              : undefined
          }
        />
      </div>
      {tab === "Checks" && (
        <div className="overflow-auto p-4">
          {pull.checks.length ? checks(tools) : <p className="text-sm">No checks reported.</p>}
        </div>
      )}
      {tab === "Commits" && (
        <div className="overflow-auto px-4 text-sm">
          {detail.kind === "loading" && <p>Loading commits…</p>}
          {context && !context.commits.length && <p>No commits reported.</p>}
          {context?.commits.map(({ commit }, i) => {
            const day = new Date(commit.committedDate).toLocaleDateString();
            const prior = context.commits[i - 1]?.commit;

            return (
              <div key={commit.oid}>
                {(!prior || day !== new Date(prior.committedDate).toLocaleDateString()) && (
                  <h3 className="mt-4 text-xs text-subtle-foreground">{day}</h3>
                )}
                <div className="flex items-center gap-3 border-b border-border-seam py-3">
                  <span className="min-w-0 flex-1 break-words">
                    {commit.messageHeadline}
                    <small className="block text-muted-foreground">{commit.author?.name}</small>
                  </span>
                  <UrlLink className="font-mono text-xs" href={commit.url}>
                    {commit.oid.slice(0, 8)} ↗
                  </UrlLink>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
