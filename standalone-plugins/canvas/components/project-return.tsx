import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasLoadingSkeleton } from "./loading-skeleton";
import { useEffect, useRef, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import type { CanvasRpcContract } from "../contract";
import type { ProjectCanvas } from "../project-contract";
import { ProjectDrawer } from "./project-drawer";
import { useProjectHistory } from "./project-history";

type ReturnBoardState =
  | { kind: "loading"; projectId: string; attempt: number }
  | { kind: "loadFailed"; projectId: string; attempt: number; error: string }
  | { kind: "ready"; projectId: string; project: ProjectCanvas; error: string | null }
  | { kind: "returning"; projectId: string; project: ProjectCanvas };

export function ReturnBoard({
  projectId,
  sectionId,
  onClose,
  onReturned,
}: {
  projectId: string;
  sectionId: string;
  onClose(): void;
  onReturned(): void;
}) {
  const rpc = useRpc<CanvasRpcContract>();
  const remember = useProjectHistory();

  const [rawState, setRawState] = useState<ReturnBoardState>(() => ({
    kind: "loading",
    projectId,
    attempt: 0,
  }));

  const state: ReturnBoardState =
    rawState.projectId === projectId ? rawState : { kind: "loading", projectId, attempt: 0 };

  if (state !== rawState) setRawState(state);

  const mountedRef = useRef(true);
  const returningLock = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const attempt = state.kind === "loading" ? state.attempt : -1;

  useEffect(() => {
    if (attempt < 0) return;
    let live = true;

    void rpc.call("project.get", { projectId }).then(
      (value) => {
        if (live && mountedRef.current)
          setRawState({ kind: "ready", projectId, project: value, error: null });
      },
      (reason) => {
        if (live && mountedRef.current)
          setRawState({
            kind: "loadFailed",
            projectId,
            attempt,
            error: reason instanceof Error ? reason.message : "The section could not load.",
          });
      },
    );

    return () => {
      live = false;
    };
  }, [rpc, projectId, attempt]);

  const project = state.kind === "ready" || state.kind === "returning" ? state.project : null;

  const error = state.kind === "loadFailed" || state.kind === "ready" ? state.error : null;

  const saving = state.kind === "returning";

  const section = project?.sections.find((item) => item.id === sectionId);

  const views =
    project?.views.filter(
      (view) =>
        view.regionId === sectionId &&
        !(
          view.anchorKind === "chat" &&
          project.chats.some(
            (chat) =>
              chat.threadId === view.anchorId &&
              chat.regionId === sectionId &&
              chat.threadId !== section?.originThreadId,
          )
        ),
    ) ?? [];

  return (
    <ProjectDrawer
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      label="Move board back to chat"
      className="cnv-project-form"
    >
      <strong>
        Move {section ? `“${section.title}”` : "this board"} back to its original chat?
      </strong>
      {error && state.kind !== "loadFailed" ? <p role="alert">{error}</p> : null}
      {!project ? (
        state.kind === "loadFailed" ? (
          <LoadError
            title="Couldn't load saved views"
            message={state.error}
            onRetry={() => setRawState({ kind: "loading", projectId, attempt: state.attempt + 1 })}
            retryLabel="Try again"
          />
        ) : (
          <CanvasLoadingSkeleton label="saved views" variant="list" />
        )
      ) : (
        <>
          <p>The board and its history will move back.</p>
          {views.length ? (
            <>
              <p>These saved views will be removed:</p>
              <ul>
                {views.map((view) => (
                  <li key={view.id}>{view.title}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>No saved views are anchored to this section.</p>
          )}
        </>
      )}
      <div className="flex justify-end gap-1.5 mt-1">
        <button type="button" className="cnv-project-quiet-button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="cnv-project-primary-button"
          disabled={!section || saving}
          onClick={() => {
            if (state.kind !== "ready" || returningLock.current) return;
            returningLock.current = true;
            const currentProject = state.project;
            setRawState({ kind: "returning", projectId, project: currentProject });
            void rpc
              .call("project.return", {
                projectId,
                sectionId,
                expectedRevision: currentProject.revision,
              })
              .then(async (result) => {
                await remember(result);

                if (mountedRef.current) onReturned();
              })
              .catch((reason) => {
                if (mountedRef.current)
                  setRawState({
                    kind: "ready",
                    projectId,
                    project: currentProject,
                    error:
                      reason instanceof Error ? reason.message : "The board could not be returned.",
                  });
              })
              .finally(() => {
                returningLock.current = false;
              });
          }}
        >
          {saving ? "Moving…" : "Move back to chat"}
        </button>
      </div>
    </ProjectDrawer>
  );
}
