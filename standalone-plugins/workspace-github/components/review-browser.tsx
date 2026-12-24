import { useEffect, useMemo, useRef, useState } from "react";
import { experimental_Diff as Diff, Markdown, UrlLink, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { errorText, type PullDetail } from "../data.js";
import type { githubRpcContract } from "../server.js";
import { annotate, discussions, groupFiles, type Discussion } from "../review-files.js";
import type { Anchor, ReviewContext, ReviewFocus } from "../pull-review.js";
import { control, type Draft } from "./review-form.js";
import { DiffNumbers } from "./glyphs.js";

export type ReviewTools = {
  pull: PullDetail;
  context: ReviewContext | null;
  edit: ((draft: Draft) => void) | null;
  ask: ((target: ReviewFocus["target"]) => void) | null;
};

function Thread({
  thread,
  edit,
  ask,
  url,
}: { thread: Discussion; url: string } & Pick<ReviewTools, "edit" | "ask">) {
  const { id, status } = thread;

  return (
    <details
      data-review-thread={id}
      open={status !== "resolved" && status !== "outdated"}
      className="my-2 rounded-md border border-border bg-surface-recessed px-3 py-2 text-sm"
    >
      <summary className="cursor-pointer break-all text-xs font-medium">
        {thread.path}
        {thread.line !== null
          ? " · " + (thread.side ?? "") + " " + thread.line
          : thread.originalLine
            ? " · Original line " + thread.originalLine
            : ""}{" "}
        · {status === "unknown" ? "Status unavailable" : status}
      </summary>
      {thread.comments.map((comment, index) => (
        <div key={index} className="mt-2 border-t border-border-seam pt-2">
          <p className="text-xs font-medium">
            @{comment.author} · {new Date(comment.createdAt).toLocaleString()}
          </p>
          <Markdown content={comment.body} />
        </div>
      ))}
      {id && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          {edit && (
            <Button variant="outline" size="sm" onClick={() => edit({ kind: "reply", id })}>
              Reply
            </Button>
          )}
          {ask && status === "open" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => ask({ kind: "address", commentId: id })}
            >
              Address with agent
            </Button>
          )}
          <UrlLink href={url + "#discussion_r" + id}>View thread ↗</UrlLink>
        </div>
      )}
    </details>
  );
}

type Comparison =
  | { kind: "all" }
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "since"; paths: Set<string> };

export function ReviewFiles({
  pull,
  context,
  edit,
  ask,
  reanchor,
}: ReviewTools & { reanchor?: (anchor: Anchor) => void }) {
  const rpc = useRpc<typeof githubRpcContract>();
  const root = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLButtonElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const [comparison, setComparison] = useState<Comparison>({ kind: "all" });
  const [search, setSearch] = useState("");
  const [selected, select] = useState("");
  const [split, setSplit] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [viewed, setViewed] = useState(new Set<string>());
  const [folded, setFolded] = useState(new Map<string, boolean>());
  const [threadId, setThreadId] = useState<number | null>(null);

  const byFile = useMemo(() => {
    const groups = new Map<string, Discussion[]>();

    for (const note of discussions(pull.reviewThreads, context)) {
      const group = groups.get(note.path) ?? [];
      group.push(note);
      groups.set(note.path, group);
    }

    return groups;
  }, [pull, context]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();

    return groupFiles(
      pull.files.filter(
        (file) =>
          (comparison.kind !== "since" || comparison.paths.has(file.path)) &&
          (!q ||
            file.path.toLowerCase().includes(q) ||
            file.patch?.toLowerCase().includes(q) ||
            byFile
              .get(file.path)
              ?.some((t) => t.comments.some((c) => c.body.toLowerCase().includes(q)))),
      ),
    );
  }, [pull, search, comparison, byFile]);

  const files = useMemo(() => groups.flatMap(([, items]) => items), [groups]);

  const index = Math.max(
    0,
    files.findIndex((f) => f.path === selected),
  );

  const file = files[index];
  const path = file?.path;
  const fileNotes = useMemo(() => (path ? (byFile.get(path) ?? []) : []), [byFile, path]);

  const { sections, unplaced } = useMemo(
    () => (file ? annotate(file, fileNotes) : { sections: [], unplaced: [] }),
    [file, fileNotes],
  );

  const open = useMemo(
    () =>
      files.flatMap((f) => (byFile.get(f.path) ?? []).filter((t) => t.status === "open" && t.id)),
    [files, byFile],
  );

  const collapsed =
    file &&
    (folded.get(file.path) ??
      (!fileNotes.length &&
        (/lock(\.json|\.yaml)?$/.test(file.path) || (file.patch?.length ?? 0) > 12000)));

  function choose(next: string) {
    select(next);
    setThreadId(null);
    const code = root.current?.querySelector("[data-code]");

    if (code) code.scrollTop = 0;
  }

  function toggleFold() {
    if (!path) return;
    header.current?.focus();
    setThreadId(null);
    setFolded(new Map(folded).set(path, !collapsed));
  }

  function step(delta: number) {
    const next = files[index + delta];

    if (next) {
      root.current?.focus({ preventScroll: true });
      choose(next.path);
    }
  }

  function thread(delta: number) {
    const i = open.findIndex((t) => t.id === threadId);

    if (!open.length) return;
    const next = open[((i === -1 && delta === -1 ? 0 : i) + delta + open.length) % open.length];

    if (!next?.id) return;
    select(next.path);
    setFolded((current) => new Map(current).set(next.path, false));
    setThreadId(next.id);
  }

  useEffect(() => {
    if (!threadId) return;

    const target = root.current?.querySelector<HTMLDetailsElement>(
      '[data-review-thread="' + threadId + '"]',
    );

    if (!target) return;
    target.open = true;
    target.querySelector("summary")?.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center" });
  }, [threadId, path]);

  async function compare() {
    if (comparison.kind === "since") {
      setComparison({ kind: "all" });

      return;
    }

    if (!context?.previous || !pull.headRefOid || !pull.baseRefOid) return;
    setComparison({ kind: "loading" });

    try {
      const { paths } = await rpc.call("reviewChanges", {
        repo: pull.repo,
        number: pull.number,
        head: pull.headRefOid,
        base: pull.baseRefOid,
        previous: context.previous,
      });

      setComparison({ kind: "since", paths: new Set(paths) });
    } catch (error) {
      setComparison({ kind: "failed", message: errorText(error) });
    }
  }

  const renderThread = (t: Discussion) => (
    <Thread key={t.id} thread={t} edit={edit} ask={ask} url={pull.url} />
  );

  return (
    <div
      ref={root}
      tabIndex={-1}
      data-review-files=""
      className="flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={(e) => {
        if (
          e.ctrlKey ||
          e.altKey ||
          e.metaKey ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLTextAreaElement
        )
          return;

        switch (e.key) {
          case "/":
            filter.current?.focus();
            break;
          case "[":
            step(-1);
            break;
          case "]":
            step(1);
            break;
          case "n":
            thread(1);
            break;
          case "N":
            thread(-1);
            break;
          case "s":
            setSplit(!split);
            break;
          case "w":
            setWrap(!wrap);
            break;
          case "x":
            toggleFold();
            break;
          default:
            return;
        }

        e.preventDefault();
      }}
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border-seam p-2 text-xs">
        <input
          type="search"
          aria-label="Filter changed files"
          ref={filter}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setSearch("");
            root.current?.focus({ preventScroll: true });
          }}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Find file, code or comment"
          className={cn(control, "min-w-0 flex-1 basis-40")}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={!index}
          onClick={() => step(-1)}
          aria-label="Previous file"
        >
          ←
        </Button>
        <span className="tabular-nums">
          {file ? index + 1 : 0} / {files.length}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={index >= files.length - 1}
          onClick={() => step(1)}
          aria-label="Next file"
        >
          →
        </Button>
        <Button size="sm" variant="outline" disabled={!open.length} onClick={() => thread(1)}>
          Next thread · {open.length}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="aria-pressed:bg-state-active"
          aria-pressed={split}
          onClick={() => setSplit(!split)}
        >
          Split
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="aria-pressed:bg-state-active"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
        >
          Wrap
        </Button>
        {context?.previous && (
          <Button
            size="sm"
            variant="outline"
            disabled={comparison.kind === "loading"}
            className="aria-pressed:bg-state-active"
            aria-busy={comparison.kind === "loading"}
            aria-pressed={comparison.kind === "since"}
            onClick={() => void compare()}
          >
            Since my last review
          </Button>
        )}
      </div>
      {comparison.kind === "failed" && (
        <p role="alert" className="p-2 text-xs text-destructive-text">
          {comparison.message}
        </p>
      )}
      {comparison.kind === "since" && (
        <p className="p-2 text-xs">
          Showing current PR diffs for files changed since {context?.previous?.slice(0, 8)}.{" "}
          {comparison.paths.size} paths changed, including files no longer in this PR.
        </p>
      )}
      {pull.files.length !== pull.changedFiles && (
        <p role="alert" className="p-2 text-xs">
          Loaded {pull.files.length} of {pull.changedFiles} files.{" "}
          <UrlLink href={pull.url + "/files"}>See GitHub</UrlLink>
        </p>
      )}
      {file ? (
        <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] @[48rem]/review:grid-cols-[15rem_minmax(0,1fr)] @[48rem]/review:grid-rows-1">
          <select
            aria-label="Changed file"
            value={file.path}
            className={cn(control, "m-2 min-w-0 @[48rem]/review:hidden")}
            onChange={(event) => choose(event.target.value)}
          >
            {files.map((f) => (
              <option key={f.path} value={f.path}>
                {f.path}
              </option>
            ))}
          </select>
          <nav
            aria-label="File tree"
            className="hidden overflow-y-auto border-r border-border-seam bg-sidebar p-2 text-xs @[48rem]/review:block"
          >
            <p className="mb-2 px-2 text-subtle-foreground">
              {viewed.size} of {pull.files.length} viewed
            </p>
            {groups.map(([folder, entries]) => (
              <details open key={folder}>
                <summary className="cursor-pointer truncate px-1 py-1 font-medium" title={folder}>
                  {folder || "Root"}
                </summary>
                {entries.map((f) => (
                  <button
                    type="button"
                    className={cn(
                      "flex w-full items-center gap-1 rounded px-2 py-1.5 text-left hover:bg-state-active",
                      file.path === f.path && "bg-state-active font-medium",
                    )}
                    title={f.path}
                    key={f.path}
                    aria-current={file.path === f.path}
                    onClick={() => choose(f.path)}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {viewed.has(f.path) ? "✓ " : ""}
                      {f.path.slice(folder.length)}
                    </span>
                    <span className="tabular-nums text-foreground">
                      +{f.additions} −{f.deletions}
                    </span>
                  </button>
                ))}
              </details>
            ))}
          </nav>
          <div data-code="" className="min-w-0 overflow-auto">
            <div className="flex flex-wrap items-center gap-2 border-b border-border-seam bg-surface-recessed p-2 text-xs">
              <button
                type="button"
                className="min-w-0 flex-1 break-all text-left font-mono"
                aria-expanded={!collapsed}
                ref={header}
                onClick={toggleFold}
              >
                {collapsed ? "▸ " : "▾ "}
                {file.path}
              </button>
              <span>{file.status}</span>
              <DiffNumbers additions={file.additions} deletions={file.deletions} />
              <label>
                <input
                  type="checkbox"
                  checked={viewed.has(file.path)}
                  onChange={() => {
                    const next = new Set(viewed);

                    if (!next.delete(file.path)) next.add(file.path);
                    setViewed(next);
                  }}
                />{" "}
                Viewed
              </label>
            </div>
            {!collapsed && (
              <>
                {!sections.length && (
                  <div className="p-3 text-xs">
                    Patch unavailable or too large.{" "}
                    <UrlLink href={pull.url + "/files"}>Open files on GitHub ↗</UrlLink>
                  </div>
                )}
                {sections.map((section, i) => (
                  <div key={file.path + i} className="border-b border-border-seam">
                    <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-xs">
                      {ask && (
                        <Button
                          variant="ghost"
                          aria-label={"Explain hunk in " + file.path + " " + section.hunk}
                          size="sm"
                          onClick={() =>
                            ask({ kind: "explain", path: file.path, hunk: section.hunk })
                          }
                        >
                          Explain hunk
                        </Button>
                      )}
                      {(edit || reanchor) && !!section.anchors.length && (
                        <select
                          className={control}
                          aria-label={
                            (reanchor ? "Move draft to line in " : "Comment on line in ") +
                            file.path +
                            " " +
                            section.hunk
                          }
                          value=""
                          onChange={(e) => {
                            const anchor = section.anchors[Number(e.target.value)];

                            if (!anchor || !e.target.value) return;

                            if (reanchor) reanchor(anchor);
                            else edit?.({ kind: "line", anchor });
                          }}
                        >
                          <option value="">
                            {reanchor ? "Move draft to line…" : "Comment on line…"}
                          </option>
                          {section.anchors.map((a, j) => (
                            <option key={j} value={j}>
                              {a.side === "LEFT" ? "Old" : "New"} line {a.line}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <Diff
                      path={file.path}
                      patch={section.patch}
                      view={split ? "split" : "unified"}
                      overflow={wrap ? "wrap" : "scroll"}
                    />
                    {section.threads.map(renderThread)}
                  </div>
                ))}
                {unplaced.length > 0 && (
                  <div className="p-2">
                    <p className="text-xs text-subtle-foreground">Other discussions on this file</p>
                    {unplaced.map(renderThread)}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <p className="p-4 text-sm">No matching files.</p>
      )}
    </div>
  );
}
