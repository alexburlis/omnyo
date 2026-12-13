import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { SelectedLineRange } from "@pierre/diffs";
import type { WorkspaceDiffTarget } from "@omnyo/domain";
import type { DiffFileEntry } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { useThreads } from "@/hooks/queries/thread-queries";
import type { DiffPatchState } from "@/hooks/queries/use-environment-diff-patches";
import { useTeamMe } from "@/lib/team";
import { fetchResourceGrants } from "@/lib/sharing";
import { getHttpErrorCode } from "@/lib/http-error";
import { sdk } from "@/lib/sdk";
import { createRandomUuid } from "@/lib/random-uuid";
import { holdWebInterfaceRefresh } from "@/lib/web-interface-refresh-blockers";
import {
  anchorLabel,
  anchorRange,
  noteOrder,
  prepareReview,
  resolveAnchor,
  reviewKey,
  reviewPatch,
  reviewText,
  type ReviewAnchor,
  type ReviewBook,
  type ReviewBatch,
  type ReviewNote,
  type ReviewScope,
  type ReviewTarget,
} from "./diff-review-drafts";
import {
  checkoutIdentity,
  deliverReview,
  fetchReviewPatch,
  hasUnsavedReview,
  loadBook,
  saveBook,
} from "./diff-review-delivery";

export interface DraftSelection {
  open: (
    file: DiffFileEntry,
    range: SelectedLineRange,
    patch: DiffPatchState,
  ) => void;
}

interface Props {
  ref: Ref<DraftSelection>;
  onReady?: (ready: boolean) => void;
  environmentId: string;
  target: WorkspaceDiffTarget;
  mergeBaseRef: string | null;
  files: DiffFileEntry[];
  filesUpdatedAt: number;
  jump: (path: string) => boolean;
}

const field =
  "min-h-7 w-full min-w-0 pointer-coarse:min-h-11 rounded-md border bg-background px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-foreground";

const control =
  "h-auto min-h-7 max-w-full whitespace-normal rounded-md text-xs pointer-coarse:min-h-11 focus-visible:ring-foreground";

type Stage =
  | { kind: "closed" }
  | { kind: "edit" }
  | { kind: "preview"; batch: ReviewBatch };

type Operation = "checking" | "sending" | "preparing";

function message(error: unknown) {
  return error instanceof Error ? error.message : "Couldn’t load the review.";
}

export function DiffReview(props: Props) {
  const account = useTeamMe();
  const user = account.data;
  const { environmentId, target, mergeBaseRef, onReady } = props;

  const query = useQuery<{ scope: ReviewScope; baseRef: string | null }>({
    queryKey: [
      "diff-review-scope",
      user?.userId,
      user?.relayUserId,
      environmentId,
      target,
      mergeBaseRef,
      props.filesUpdatedAt,
    ],
    enabled: !!user,
    placeholderData: (previous) =>
      previous &&
      previous.scope.reviewer.authorId === user?.userId &&
      previous.scope.reviewer.relayUserId === user.relayUserId &&
      previous.scope.environmentId === environmentId &&
      JSON.stringify(previous.scope.target) === JSON.stringify(target)
        ? previous
        : undefined,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const [contract, environment, status] = await Promise.all([
        sdk.threads.submissions.contract({ review: true }),
        sdk.environments.get({ environmentId, signal }),
        sdk.environments.status({ environmentId, signal }),
      ]);

      if (
        !contract.reviewer ||
        contract.reviewer.authorId !== user?.userId ||
        contract.reviewer.relayUserId !== user.relayUserId ||
        !environment.path ||
        status.outcome !== "available"
      )
        throw new Error("Check your account, app version and checkout.");

      const identity = checkoutIdentity(
        status.workspace.checkout,
        target,
        mergeBaseRef,
      );

      if (!identity)
        throw new Error("Reload the checkout before drafting notes.");

      const scope: ReviewScope = {
        reviewer: contract.reviewer,
        storeId: contract.storeId,
        projectId: environment.projectId,
        environmentId,
        hostId: environment.hostId,
        repository: environment.path,
        branch: identity.branch,
        target,
      };

      loadBook(scope);

      return { scope, baseRef: identity.baseRef };
    },
  });

  const ready =
    !!user &&
    !!query.data &&
    !query.isError &&
    !account.isError &&
    !query.isPlaceholderData &&
    query.isFetchedAfterMount;

  useEffect(() => {
    onReady?.(ready);

    return () => onReady?.(false);
  }, [onReady, ready]);

  if (account.isError || query.isError)
    return (
      <Button
        className={control}
        variant="ghost"
        size="sm"
        onClick={() =>
          void (account.isError ? account.refetch() : query.refetch())
        }
      >
        Review unavailable · Retry
      </Button>
    );

  if (!query.data || (!query.isFetchedAfterMount && !query.isPlaceholderData))
    return <span className="px-4 text-xs">Loading review notes…</span>;

  return (
    <ReviewPanel
      {...props}
      key={reviewKey(query.data.scope)}
      {...query.data}
      ref={query.isPlaceholderData ? null : props.ref}
      rechecking={query.isPlaceholderData}
    />
  );
}

function Excerpt({ anchor }: { anchor: ReviewAnchor }) {
  return (
    <pre className="whitespace-pre-wrap rounded-md bg-muted p-2 text-xs [overflow-wrap:anywhere]">
      {anchor.before !== null && (
        <span className="text-muted-foreground">
          {anchor.before}
          {"\n"}
        </span>
      )}
      {anchor.lines.join("\n")}
      {anchor.after !== null && (
        <span className="text-muted-foreground">
          {"\n"}
          {anchor.after}
        </span>
      )}
    </pre>
  );
}

function ReviewPanel({
  rechecking,
  scope,
  baseRef,
  files,
  filesUpdatedAt,
  jump,
  ref,
}: Props & {
  scope: ReviewScope;
  baseRef: string | null;
  rechecking: boolean;
}) {
  const [book, setBook] = useState(() => loadBook(scope));
  const [stage, setStage] = useState<Stage>({ kind: "closed" });
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [destination, setDestination] = useState("");
  const [status, setStatus] = useState("");
  const [moving, setMoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const firstNote = useRef<HTMLInputElement>(null);
  const chatSelect = useRef<HTMLSelectElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const inserted = useRef<string | null>(null);
  const moveStart = useRef<HTMLInputElement>(null);
  const moveButton = useRef<HTMLButtonElement | null>(null);
  const firstCandidate = useRef<HTMLButtonElement>(null);
  const current = useRef({ active: true, filesUpdatedAt });
  const waiting = useRef(false);
  const key = reviewKey(scope);
  const open = stage.kind !== "closed";

  const threads = useThreads(
    { projectId: scope.projectId, archived: false },
    { enabled: open },
  );

  const choices =
    threads.data?.filter(
      (t) =>
        t.environmentId === scope.environmentId &&
        t.visibility === "visible" &&
        !t.archivedAt &&
        !t.deletedAt,
    ) ?? [];

  const paths = [...new Set(book.notes.map((n) => n.anchor.path))];

  const entries = paths
    .map((path) => files.find((f) => f.path === path))
    .filter((f): f is DiffFileEntry => !!f);

  const patches = useQueries({
    queries: entries.map((entry) => ({
      queryKey: ["diff-review-patch", key, entry.path, baseRef, filesUpdatedAt],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchReviewPatch(scope, entry, baseRef, signal),
      enabled:
        !rechecking && open && !entry.binary && entry.loadMode !== "too_large",
      retry: false,
      gcTime: 0,
    })),
  });

  const rows = book.notes
    .map((note) => {
      const index = entries.findIndex(
        (entry) => entry.path === note.anchor.path,
      );

      const patch = patches[index];

      const resolution = resolveAnchor(
        note.anchor,
        patch?.isFetching || patch?.isError ? undefined : patch?.data,
      );

      return {
        note,
        ...resolution,
        checking: patch?.isFetching,
        error: patch?.isError,
      };
    })
    .sort((a, b) => noteOrder(a.note, b.note));

  const selected = rows
    .flatMap(({ note, current }) =>
      current && note.text.trim() && !excluded.has(note.id)
        ? [{ ...note, anchor: current }]
        : [],
    )
    .sort(noteOrder);

  const fresh =
    stage.kind === "preview" &&
    JSON.stringify(selected) === JSON.stringify(stage.batch.notes);

  const unsaved = hasUnsavedReview(scope);

  useEffect(() => {
    current.current = { active: true, filesUpdatedAt };

    return () => {
      current.current.active = false;
    };
  }, [filesUpdatedAt]);
  useEffect(() => {
    const update = () => setBook(loadBook(scope));

    const changed = (e: StorageEvent) => {
      if (!e.key || e.key === key) update();
    };

    const local = (e: Event) => {
      if ((e as CustomEvent).detail === key) update();
    };

    window.addEventListener("storage", changed);
    window.addEventListener("omnyo:review-changed", local);

    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("omnyo:review-changed", local);
    };
  }, [key, scope]);
  useEffect(() => {
    if (
      stage.kind === "preview" ||
      (stage.kind === "edit" && !inserted.current)
    )
      title.current?.focus();
  }, [stage.kind]);
  useEffect(() => {
    if (stage.kind !== "edit" || !inserted.current) return;
    const editor = document.getElementById("diff-note-" + inserted.current);

    if (editor) {
      inserted.current = null;
      editor.focus();
    }
  }, [book.notes, stage.kind]);

  useEffect(() => {
    if (moving) (firstCandidate.current ?? moveStart.current)?.focus();
    else {
      moveButton.current?.focus();
      moveButton.current = null;
    }
  }, [moving]);

  function save(next: ReviewBook) {
    if (!saveBook(scope, next)) setBook(next);
  }

  function change(
    note: ReviewNote,
    patch: Partial<Pick<ReviewNote, "text" | "anchor">>,
  ) {
    const latest = loadBook(scope);

    if (
      !latest.notes.find(
        (n) => n.id === note.id && n.revision === note.revision,
      )
    ) {
      setStatus("The note changed elsewhere. Check the latest draft.");

      return;
    }

    save({
      ...latest,
      notes: latest.notes.map((n) =>
        n.id === note.id ? { ...n, ...patch, revision: n.revision + 1 } : n,
      ),
    });
  }

  async function draft(
    file: DiffFileEntry,
    range: SelectedLineRange,
    loaded?: DiffPatchState,
  ) {
    setStage({ kind: "edit" });
    const release = holdWebInterfaceRefresh();

    try {
      if (
        file.binary ||
        file.loadMode === "too_large" ||
        (loaded &&
          (loaded.status !== "loaded" || !loaded.patch || loaded.truncated))
      )
        throw new Error(
          "Line notes require a complete text hunk. Binary and partial files can’t be anchored.",
        );

      const patch = loaded?.patch
        ? await reviewPatch(file, loaded.patch, baseRef)
        : await fetchReviewPatch(scope, file, baseRef);

      if (
        !current.current.active ||
        current.current.filesUpdatedAt !== filesUpdatedAt
      )
        return;
      const anchor = anchorRange(patch, range);
      const latest = loadBook(scope);

      if (moving) {
        const note = book.notes.find((n) => n.id === moving);

        if (note) change(note, { anchor });
        setMoving(null);
        setStatus("Moved to " + anchorLabel(anchor));

        return;
      }

      const id = createRandomUuid();
      inserted.current = id;
      save({
        ...latest,
        notes: [
          ...latest.notes,
          {
            id,
            anchor,
            text: "",
            authorId: scope.reviewer.authorId,
            revision: 1,
          },
        ],
      });
      setStatus("");
    } catch (error) {
      setStatus(message(error));
    } finally {
      release();
    }
  }

  useImperativeHandle(ref, () => ({
    open: (entry, range, patch) => {
      void draft(entry, range, patch);
    },
  }));

  async function preview() {
    if (waiting.current) return;

    if (!selected.length) {
      setStatus("Select at least one current note with text.");
      (firstNote.current ?? title.current)?.focus();

      return;
    }

    const chat = choices.find((t) => t.id === destination);

    if (!chat) {
      setStatus("Choose a destination chat.");
      chatSelect.current?.focus();

      return;
    }

    const release = holdWebInterfaceRefresh();
    waiting.current = true;
    setBusy("preparing");
    setStatus("");

    try {
      const { grants } = await fetchResourceGrants("thread", chat.id);

      const target: ReviewTarget = {
        title: chat.title ?? chat.titleFallback ?? chat.id,
        threadId: chat.id,
        providerId: chat.providerId,
        grantIds: grants.map((g) => g.id),
        audience: grants.length
          ? grants
              .map((g) =>
                g.subjectType === "workspace"
                  ? "Everyone in the workspace"
                  : g.subjectId,
              )
              .join(", ")
          : "Only you",
      };

      const request = await prepareReview(scope, target, selected);

      if (current.current.active)
        setStage({
          kind: "preview",
          batch: { notes: selected, target, request },
        });
    } catch {
      setStatus(
        "Couldn’t verify sharing. Choose a chat you own and try again.",
      );
    } finally {
      waiting.current = false;
      setBusy(null);
      release();
    }
  }

  async function deliver(batch: ReviewBatch, send = false) {
    if (waiting.current) return;
    waiting.current = true;
    setBusy(send ? "sending" : "checking");
    setCanRetry(false);
    setStatus("");

    try {
      const receipt = await deliverReview(
        scope,
        batch.request,
        send
          ? {
              notes: batch.notes,
              target: batch.target,
              files,
              stillCurrent: () =>
                current.current.active &&
                current.current.filesUpdatedAt === filesUpdatedAt,
            }
          : undefined,
      );

      setStatus("Notes received by " + receipt.threadId + ".");
      setStage({ kind: "edit" });
    } catch (error) {
      const missing = getHttpErrorCode(error) === "submission_not_received";
      const latest = loadBook(scope);
      setCanRetry(missing);
      setStatus(
        missing
          ? "No receipt yet. Check again or retry the same batch."
          : latest.pending
            ? "Delivery is uncertain. Check the receipt before sending again."
            : message(error),
      );
    } finally {
      setBook(loadBook(scope));
      waiting.current = false;
      setBusy(null);
    }
  }

  const recover = useRef(book.pending);
  useEffect(() => {
    if (recover.current) void deliver(recover.current);
    recover.current = null;

    // oxlint-disable-next-line react/exhaustive-deps
  }, []);

  function close() {
    setStage({ kind: "closed" });
    setMoving(null);
    toggle.current?.focus();
  }

  const pending = book.pending;

  return (
    <section
      aria-label="Diff review"
      hidden={rechecking}
      className="mx-4 mb-2 max-h-[50%] shrink-0 overflow-y-auto rounded-md border text-xs [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();

        if (stage.kind === "preview") setStage({ kind: "edit" });
        else if (moving) setMoving(null);
        else close();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-1 px-2">
        <Button
          type="button"
          ref={toggle}
          className={control}
          variant="ghost"
          size="sm"
          aria-expanded={open}
          onClick={() => (open ? close() : setStage({ kind: "edit" }))}
        >
          Review notes · {book.notes.length}
        </Button>
        <span role="status">
          {busy
            ? busy === "sending"
              ? "Sending notes…"
              : busy === "checking"
                ? "Checking receipt…"
                : "Checking sharing…"
            : status || (pending ? "Delivery needs checking" : "")}
        </span>
      </div>
      {unsaved && (
        <div role="alert" className="px-2">
          Couldn’t save on this device. Keep this tab open.
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={control}
            onClick={() => save(book)}
          >
            Retry save
          </Button>
        </div>
      )}
      {open && (
        <div className="space-y-2 border-t p-2">
          <h3 ref={title} tabIndex={-1} className="font-medium">
            {stage.kind === "preview"
              ? "Send " +
                stage.batch.notes.length +
                " to " +
                stage.batch.target.title +
                "?"
              : "Local review · " + scope.repository}
          </h3>
          {pending && (
            <div className="flex flex-wrap items-center gap-1">
              <span>
                Waiting for a receipt from {pending.target.title} ·{" "}
                {pending.target.threadId}.
              </span>
              <Button
                type="button"
                variant="soft"
                className={control}
                disabled={!!busy}
                size="sm"
                onClick={() => void deliver(pending)}
              >
                Check receipt
              </Button>
              {canRetry && (
                <div className="w-full space-y-1">
                  <p>
                    Retry the original notes with {pending.target.providerId} ·{" "}
                    {pending.target.audience}. Later edits stay in drafts.
                  </p>
                  <pre className="whitespace-pre-wrap rounded-md bg-muted p-2 [overflow-wrap:anywhere]">
                    {reviewText(pending.notes)}
                  </pre>
                  <Button
                    type="button"
                    className={control}
                    disabled={!!busy}
                    size="sm"
                    onClick={() => void deliver(pending, true)}
                  >
                    Retry same batch
                  </Button>
                </div>
              )}
            </div>
          )}
          {stage.kind === "preview" ? (
            <>
              <div>
                {stage.batch.target.threadId} · {stage.batch.target.providerId}{" "}
                · {stage.batch.target.audience}
              </div>
              <div>
                One chat message. Normal agent usage applies. Nothing goes to
                GitHub.
              </div>
              <pre className="whitespace-pre-wrap rounded-md bg-muted p-2 [overflow-wrap:anywhere]">
                {reviewText(stage.batch.notes)}
              </pre>
              {book.notes
                .filter(
                  (n) =>
                    !stage.batch.notes.some((included) => included.id === n.id),
                )
                .map((n) => (
                  <div key={n.id}>Excluded · {anchorLabel(n.anchor)}</div>
                ))}
              {!fresh && !pending && (
                <span>The selection changed. Review it again.</span>
              )}
              <div className="flex flex-wrap gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  className={control}
                  size="sm"
                  onClick={() => setStage({ kind: "edit" })}
                >
                  Back to notes
                </Button>
                <Button
                  type="button"
                  className={control}
                  size="sm"
                  disabled={!!pending || !!busy || !fresh || unsaved}
                  onClick={() => void deliver(stage.batch, true)}
                >
                  Send to chat
                </Button>
              </div>
            </>
          ) : (
            <>
              {files.length ? (
                <details open={moving ? true : undefined}>
                  <summary className="cursor-pointer py-2">
                    {moving
                      ? "Choose the new line"
                      : "Add a note by line number"}
                  </summary>
                  <form
                    className="grid gap-1"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const data = new FormData(event.currentTarget);

                      const file = files.find(
                        (f) => f.path === data.get("path"),
                      );

                      if (!file) return;
                      const start = Number(data.get("start"));
                      void draft(file, {
                        start,
                        end: Number(data.get("end")) || start,
                        side:
                          data.get("side") === "old"
                            ? "deletions"
                            : "additions",
                      });
                    }}
                  >
                    <label>
                      File
                      <select className={field} name="path">
                        {files.map((f) => (
                          <option key={f.path} value={f.path}>
                            {f.path}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="grid grid-cols-3 gap-1">
                      <label>
                        Side
                        <select className={field} name="side">
                          <option value="new">New</option>
                          <option value="old">Old</option>
                        </select>
                      </label>
                      <label>
                        From
                        <input
                          type="number"
                          required
                          ref={moveStart}
                          name="start"
                          min={1}
                          className={field}
                        />
                      </label>
                      <label>
                        To
                        <input
                          type="number"
                          name="end"
                          min={1}
                          className={field}
                        />
                      </label>
                    </div>
                    <Button
                      className={control}
                      size="sm"
                      variant="soft"
                      type="submit"
                    >
                      {moving ? "Move note" : "Add line note"}
                    </Button>
                    {moving && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={control}
                        onClick={() => setMoving(null)}
                      >
                        Cancel move
                      </Button>
                    )}
                  </form>
                </details>
              ) : (
                <span>
                  No changed files remain. Saved drafts stay here until you move
                  or dismiss them.
                </span>
              )}
              {files.length > 0 && !rows.length && (
                <span>Select lines in the diff and choose Draft note.</span>
              )}
              {rows.map(
                ({ note, current, candidates, checking, error }, index) => {
                  const anchor = current ?? note.anchor;
                  const label = anchorLabel(anchor);

                  return (
                    <div key={note.id} className="space-y-1">
                      {rows[index - 1]?.note.anchor.path !== anchor.path && (
                        <h4 className="border-t pt-2 font-medium">
                          {anchor.path} ·{" "}
                          {
                            rows.filter(
                              (r) => r.note.anchor.path === anchor.path,
                            ).length
                          }
                        </h4>
                      )}
                      <label className="flex min-h-7 items-center gap-2 pointer-coarse:min-h-11">
                        <input
                          type="checkbox"
                          ref={
                            current &&
                            !rows.slice(0, index).some((r) => r.current)
                              ? firstNote
                              : undefined
                          }
                          checked={!!current && !excluded.has(note.id)}
                          disabled={!current}
                          onChange={() =>
                            setExcluded((prev) => {
                              const next = new Set(prev);

                              if (next.has(note.id)) next.delete(note.id);
                              else next.add(note.id);

                              return next;
                            })
                          }
                        />
                        {label} ·{" "}
                        {current
                          ? "Current"
                          : checking
                            ? "Checking…"
                            : error
                              ? "Unavailable"
                              : "Stale"}
                      </label>
                      <Excerpt anchor={anchor} />
                      <textarea
                        data-web-interface-refresh-managed=""
                        id={"diff-note-" + note.id}
                        aria-label={"Note on " + label}
                        value={note.text}
                        className={field}
                        rows={2}
                        placeholder="Write a review note"
                        onChange={(event) =>
                          change(note, { text: event.target.value })
                        }
                      />
                      {!current && !checking && (
                        <span>
                          {error
                            ? "Couldn’t load the diff."
                            : candidates.length > 1
                              ? "Several lines match. Choose one."
                              : "The line or its context changed. Move or dismiss this note."}
                        </span>
                      )}
                      {moving === note.id &&
                        candidates.map((c, position) => (
                          <div key={c.start} className="border-l pl-2">
                            <Excerpt anchor={c} />
                            <Button
                              type="button"
                              className={control}
                              size="sm"
                              variant="soft"
                              ref={position === 0 ? firstCandidate : undefined}
                              onClick={() => {
                                change(note, { anchor: c });
                                setMoving(null);
                                setStatus("Moved to " + anchorLabel(c));
                              }}
                            >
                              Move to line {c.start}
                            </Button>
                          </div>
                        ))}
                      <div className="flex flex-wrap gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className={control}
                          aria-label={"Jump to " + label}
                          onClick={() => {
                            if (!jump(anchor.path))
                              setStatus(
                                "Clear the file filter or reload the diff.",
                              );
                          }}
                        >
                          Jump to file
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className={control}
                          aria-label={
                            (moving === note.id
                              ? "Cancel move for "
                              : "Move ") + label
                          }
                          aria-expanded={moving === note.id}
                          disabled={!files.length}
                          onClick={(event) => {
                            moveButton.current = event.currentTarget;
                            setMoving(moving === note.id ? null : note.id);
                          }}
                        >
                          {moving === note.id ? "Cancel move" : "Move"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className={control}
                          aria-label={"Dismiss " + label}
                          onClick={() => {
                            save({
                              ...book,
                              notes: book.notes.filter((n) => n.id !== note.id),
                            });

                            if (moving === note.id) setMoving(null);
                          }}
                        >
                          Dismiss
                        </Button>
                      </div>
                    </div>
                  );
                },
              )}
              {rows.length > 0 && (
                <>
                  <label>
                    Destination chat
                    <select
                      className={field}
                      ref={chatSelect}
                      value={destination}
                      onChange={(e) => setDestination(e.target.value)}
                    >
                      <option value="">Choose a chat in this checkout</option>
                      {choices.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title ?? t.titleFallback ?? t.id} · {t.providerId}{" "}
                          · {t.id}
                        </option>
                      ))}
                    </select>
                  </label>
                  {threads.isError ? (
                    <span>Couldn’t load chats. Reopen this review.</span>
                  ) : !choices.length && !threads.isLoading ? (
                    <span>Open a chat in this checkout first.</span>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span>
                      {selected.length} included ·{" "}
                      {rows.length - selected.length} excluded
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      className={control}
                      disabled={!!busy || !!pending || unsaved}
                      onClick={() => void preview()}
                    >
                      Review selected notes
                    </Button>
                  </div>
                </>
              )}
              {book.sent.length > 0 && (
                <details>
                  <summary className="cursor-pointer py-2">
                    Received · {book.sent.length}
                  </summary>
                  {book.sent.map((n) => (
                    <div key={n.id} className="space-y-1 border-t py-2">
                      <strong>
                        {anchorLabel(n.anchor)} ·{" "}
                        {n.resolved ? "Resolved" : "Open"}
                      </strong>
                      <p>{n.text}</p>
                      <span>
                        Chat {n.receipt.threadId} · {n.receipt.queuedMessageId}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={control}
                        aria-label={
                          (n.resolved ? "Reopen " : "Resolve ") +
                          anchorLabel(n.anchor)
                        }
                        onClick={() =>
                          save({
                            ...book,
                            sent: book.sent.map((s) =>
                              s.id === n.id
                                ? { ...s, resolved: !s.resolved }
                                : s,
                            ),
                          })
                        }
                      >
                        {n.resolved ? "Reopen" : "Resolve"}
                      </Button>
                    </div>
                  ))}
                </details>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
