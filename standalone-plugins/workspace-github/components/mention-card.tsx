import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import type { MentionGroup, MentionView } from "../mentions.js";
import type { githubRpcContract } from "../server.js";

type Target = { repo: string; kind: "issue" | "pr"; number: number };

type Save = (draft: MentionView, body: string) => Promise<void>;

type Edit = { state: "editing" | "saving" | "failed" | "saved"; body: string; version: number };

function Draft({
  draft,
  mode,
  handle,
  save,
}: {
  draft: MentionView;
  mode: MentionGroup["mode"];
  handle: string;
  save: Save;
}) {
  const [edit, setEdit] = useState<Edit>({
    state: "editing",
    body: draft.body,
    version: draft.version,
  });

  const changed = edit.state !== "saving" && draft.version > edit.version;
  const editor = useRef<HTMLTextAreaElement>(null);
  const title = `Private reply to @${draft.author} for ${draft.sourceId}`;

  async function submit() {
    if (changed || !edit.body.trim() || edit.state === "saving") return;
    setEdit({ ...edit, state: "saving" });

    try {
      await save({ ...draft, version: edit.version }, edit.body);
      setEdit({ ...edit, state: "saved", version: edit.version + 1 });
    } catch {
      setEdit({ ...edit, state: "failed" });
      editor.current?.focus();
    }
  }

  return (
    <article className="grid min-w-0 gap-2">
      <strong>
        @{draft.author} mentioned @{handle}
      </strong>
      {draft.previousRevision && (
        <p>The comment changed after {draft.previousRevision}. This draft uses the new revision.</p>
      )}
      <a
        className="flex min-h-11 items-center underline focus-visible:outline"
        href={draft.url}
        target="_blank"
        rel="noreferrer"
      >
        {draft.kind === "review" ? "Review" : "Comment"} {draft.sourceId} · {draft.revision}
      </a>
      <p>Verified {new Date(draft.verified).toLocaleString()}</p>
      <details>
        <summary className="min-h-11 cursor-pointer py-3 focus-visible:outline">
          How this arrived
        </summary>
        <p>
          {mode === "app" ? "GitHub App" : "Personal GitHub"} ·{" "}
          {draft.transport === "both"
            ? "Relay and refresh found the same revision."
            : draft.transport === "relay"
              ? "Relay prompted a fresh read."
              : "Verified during refresh."}
        </p>
      </details>
      <label className="grid gap-1">
        Private reply draft
        <textarea
          className="min-h-24 w-full min-w-0 resize-y rounded-md border border-border bg-background p-2 text-foreground focus-visible:outline"
          aria-label={title}
          ref={editor}
          value={edit.body}
          maxLength={65536}
          readOnly={edit.state === "saving"}
          onChange={(event) => setEdit({ ...edit, state: "editing", body: event.target.value })}
        />
      </label>
      <p>Only you can see this draft. Nothing is posted to GitHub.</p>
      <Button
        className="min-h-11"
        variant="outline"
        aria-label={`Save ${title}`}
        disabled={
          changed ||
          edit.state === "saving" ||
          !edit.body.trim() ||
          (edit.state === "saved" && edit.body === draft.body)
        }
        onClick={() => void submit()}
      >
        Save private draft
      </Button>
      <span role="status">
        {changed
          ? "This draft was edited elsewhere. Copy your changes before loading the saved version."
          : edit.state === "failed"
            ? "Draft held. Refresh the comment before saving again."
            : edit.state === "saving"
              ? "Checking the current comment…"
              : edit.state === "saved"
                ? "Saved privately."
                : ""}
      </span>
      {changed && (
        <Button
          variant="outline"
          className="min-h-11"
          aria-label={`Load saved version for ${draft.sourceId}`}
          onClick={() => {
            setEdit({ state: "editing", body: draft.body, version: draft.version });
            editor.current?.focus();
          }}
        >
          Load saved version
        </Button>
      )}
    </article>
  );
}

export function MentionCard({
  target,
  group,
  save,
  refresh,
}: {
  target: Target;
  group: MentionGroup;
  save: Save;
  refresh: () => void;
}) {
  if (group.state === "current" && !group.drafts.length) return null;
  const destination = `${target.repo} · ${target.kind === "pr" ? "PR" : "Issue"} #${target.number}`;

  return (
    <section
      aria-label={`Private mentions for @${group.handle} on ${destination}`}
      className="grid min-w-0 gap-3 border-b border-border-seam p-3 text-sm text-foreground [overflow-wrap:anywhere]"
    >
      <strong>{destination}</strong>
      {group.state !== "current" ? (
        <>
          <p role="status">
            {group.state === "gap"
              ? "Draft held. Verify the current comment before continuing."
              : "GitHub mentions unavailable. Check access and refresh."}
            {group.observed && ` Last checked ${new Date(group.observed).toLocaleString()}.`}
            {group.retryAt && ` Try again after ${new Date(group.retryAt).toLocaleString()}.`}
          </p>
          <Button
            className="min-h-11"
            variant="outline"
            disabled={Boolean(group.retryAt && group.retryAt > Date.now())}
            onClick={refresh}
            aria-label={`Refresh comment for @${group.handle} on ${destination}`}
          >
            Refresh comment
          </Button>
        </>
      ) : (
        group.drafts.map((draft) => (
          <Draft
            key={draft.draftId}
            draft={draft}
            save={save}
            mode={group.mode}
            handle={group.handle}
          />
        ))
      )}
    </section>
  );
}

export function MentionInspector({ target, refresh }: { target: Target; refresh: () => void }) {
  const rpc = useRpc<typeof githubRpcContract>();
  const [groups, setGroups] = useState<MentionGroup[] | null>([]);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useRealtime("data-changed", reload);
  const { repo, kind, number } = target;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void rpc.call("mentionDrafts", { repo, kind, number }).then(
      (result) => {
        if (!live) return;
        setGroups(result);

        const deadlines = result
          .flatMap((group) => [group.expires, group.retryAt])
          .filter((time): time is number => time !== null && time > Date.now());

        if (deadlines.length)
          timer = setTimeout(
            () => {
              setGroups(null);
              reload();
            },
            Math.min(...deadlines) - Date.now() + 1,
          );
      },
      () => {
        if (live) setGroups(null);
      },
    );

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [repo, kind, number, revision, rpc, reload]);

  if (!groups)
    return <p role="status">Private mentions unavailable. Refresh GitHub to check again.</p>;

  return (
    <>
      {groups.map((group) => (
        <MentionCard
          key={group.handle}
          target={target}
          group={group}
          refresh={refresh}
          save={async (draft, body) => {
            await rpc.call("saveMention", {
              ...target,
              draftId: draft.draftId,
              version: draft.version,
              body,
            });
            reload();
          }}
        />
      ))}
    </>
  );
}
