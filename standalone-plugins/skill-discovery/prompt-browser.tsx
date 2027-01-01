import { Button } from "@omnyo/shared-ui/button";
import { useEffect, useReducer, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  Markdown,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type { promptLibraryRpcContract } from "./prompt-contract";
import {
  initialPromptAction,
  initialPromptSearch,
  promptActionTransition,
  promptRowKey,
  promptRowStarred,
  promptSearchTransition,
} from "./ui-fsm";

export function PromptHistoryBrowser({
  query,
  projectId,
  environmentId,
  addDraft,
  onBack,
}: {
  query: string;
  projectId: string | null;
  environmentId: string | null;
  addDraft(text: string): boolean;
  onBack(): void;
}) {
  const rpc = useRpc<typeof promptLibraryRpcContract>();
  const [allProjects, setAllProjects] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const [searchState, dispatchSearch] = useReducer(
    promptSearchTransition,
    undefined,
    initialPromptSearch,
  );

  const [actionState, dispatchAction] = useReducer(
    promptActionTransition,
    undefined,
    initialPromptAction,
  );

  const [revision, setRevision] = useState(0);
  const mounted = useRef(true);
  const actionInFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      actionInFlight.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    dispatchSearch({ type: "debounce" });

    const deadline = window.setTimeout(() => {
      if (!active) return;
      active = false;
      dispatchSearch({ type: "failed", error: "Loading prompts timed out. Try again." });
    }, 5_000);

    const timer = window.setTimeout(() => {
      if (!active) return;
      dispatchSearch({ type: "start" });

      void rpc
        .call("search", {
          query,
          scope: allProjects || projectId === null ? "global" : "project",
          projectId,
          threadId: null,
          environmentId,
          composer: "follow-up",
        })
        .then((result) => {
          if (active && mounted.current) {
            window.clearTimeout(deadline);
            dispatchSearch({ type: "succeeded", rows: result.prompts });
          }
        })
        .catch((reason) => {
          if (active && mounted.current) {
            window.clearTimeout(deadline);
            dispatchSearch({
              type: "failed",
              error: reason instanceof Error ? reason.message : "Could not load prompts.",
            });
          }
        });
    }, 60);

    return () => {
      active = false;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
  }, [rpc, query, allProjects, projectId, environmentId, revision]);

  const rows = searchState.kind === "failed" ? [] : searchState.rows;
  const loading = searchState.kind === "debouncing" || searchState.kind === "loading";
  const searchError = searchState.kind === "failed" ? searchState.error : "";
  const row = rows.find((item) => promptRowKey(item) === selected) ?? rows[0];
  const starred = row !== undefined && promptRowStarred(row, actionState);

  const currentAction =
    row && actionState.kind !== "idle" && actionState.rowKey === promptRowKey(row)
      ? actionState.kind
      : null;

  const actionBusy = actionState.kind !== "idle";
  const actionError = actionState.kind === "idle" ? actionState.error : "";

  type PromptRow = (typeof rows)[number];

  async function toggleStar(target: PromptRow | undefined = row) {
    if (!target || actionState.kind !== "idle" || actionInFlight.current) return;
    actionInFlight.current = true;
    const rowKey = promptRowKey(target);
    const id = target.kind === "starred" ? target.id : target.starredId;
    dispatchAction({ type: "start_star", rowKey, starred: id === null });

    try {
      let savedId: string | null = null;

      if (id !== null) await rpc.call("unstar", { id });
      else
        savedId = (
          await rpc.call("star", {
            prompt: { text: target.prompt.text, mentions: target.prompt.mentions },
          })
        ).id;

      if (!mounted.current) return;
      dispatchSearch({ type: "star_saved", rowKey, id: savedId });
      dispatchAction({ type: "settled" });
      setRevision((value) => value + 1);
    } catch (reason) {
      if (mounted.current) {
        dispatchAction({
          type: "failed",
          error: reason instanceof Error ? reason.message : "Could not save the prompt.",
        });
      }
    } finally {
      actionInFlight.current = false;
    }
  }

  async function usePrompt(target: PromptRow | undefined = row) {
    if (!target || actionState.kind !== "idle" || actionInFlight.current) return;
    actionInFlight.current = true;
    dispatchAction({ type: "start_use", rowKey: promptRowKey(target) });

    try {
      const added = addDraft(target.prompt.text);

      if (added && target.kind === "starred") await rpc.call("markUsed", { id: target.id });

      if (!mounted.current) return;
      dispatchAction({ type: "settled" });
    } catch (reason) {
      if (mounted.current) {
        dispatchAction({
          type: "failed",
          error: reason instanceof Error ? reason.message : "Could not update prompt history.",
        });
      }
    } finally {
      actionInFlight.current = false;
    }
  }

  return (
    <section className="sd-pane sd-list sd-prompt-history" aria-label="Prompt history">
      <Button type="button" className="sd-back" variant="ghost" onClick={onBack}>
        <Icon name="ArrowLeft" aria-hidden="true" /> Collections
      </Button>
      <div className="sd-list-head">
        <h2 data-sd-heading tabIndex={-1}>
          Prompt history
        </h2>
        <label className="sd-muted">
          <input
            type="checkbox"
            checked={allProjects}
            onChange={(event) => setAllProjects(event.target.checked)}
          />
          All projects
        </label>
      </div>
      {searchError && (
        <p className="sd-notice" role="alert">
          {searchError}{" "}
          <button
            className="sd-link-button"
            type="button"
            onClick={() => setRevision((value) => value + 1)}
          >
            Retry
          </button>
        </p>
      )}
      {loading && (
        <p className="sd-muted" role="status">
          Searching prompts…
        </p>
      )}
      <div className="sd-prompt-columns">
        <div className="sd-items" aria-label="Prompts">
          {rows.map((item) => {
            const itemStarred = promptRowStarred(item, actionState);

            return (
              <ResourceContextMenu
                key={`${item.kind}:${item.id}`}
                label={item.kind === "saved" ? item.title : "Prompt actions"}
                items={[
                  {
                    label: "Use in chat",
                    icon: "MessageSquarePlus",
                    disabled: actionBusy,
                    onSelect: () => {
                      setSelected(`${item.kind}:${item.id}`);
                      void usePrompt(item);
                    },
                  },
                  {
                    label: itemStarred ? "Unstar" : "Star",
                    icon: "Star",
                    disabled: actionBusy,
                    onSelect: () => {
                      setSelected(`${item.kind}:${item.id}`);
                      void toggleStar(item);
                    },
                  },
                  {
                    label: "Preview",
                    icon: "Check",
                    onSelect: () => {
                      setSelected(`${item.kind}:${item.id}`);
                      dispatchAction({ type: "clear_error" });
                    },
                  },
                  { kind: "separator" },
                  {
                    label: "Copy prompt",
                    icon: "Copy",
                    onSelect: () => void experimental_copyToClipboard({ text: item.prompt.text }),
                  },
                ]}
              >
                <button
                  className="sd-item"
                  type="button"
                  aria-current={item === row ? "true" : undefined}
                  onClick={() => {
                    setSelected(`${item.kind}:${item.id}`);
                    dispatchAction({ type: "clear_error" });
                  }}
                >
                  <Icon
                    name={itemStarred ? "Star" : item.kind === "saved" ? "MessageSquare" : "Clock"}
                    aria-hidden="true"
                  />
                  <span>
                    <strong>{item.kind === "saved" ? item.title : item.snippet.text}</strong>
                    <small>
                      {itemStarred
                        ? "Starred"
                        : item.kind === "saved"
                          ? "Saved prompt"
                          : item.kind === "starred"
                            ? "Removing star…"
                            : (item.projectName ?? "Previous prompt")}
                    </small>
                  </span>
                </button>
              </ResourceContextMenu>
            );
          })}
          {searchState.kind === "loaded" && rows.length === 0 && (
            <p className="sd-muted">No matching prompts.</p>
          )}
        </div>
        {row && (
          <div className="sd-prompt-preview">
            <div className="sd-actions">
              <button
                className="sd-button sd-primary"
                type="button"
                disabled={actionBusy}
                aria-busy={currentAction === "using"}
                onClick={() => void usePrompt()}
              >
                Use in chat
              </button>
              <button
                className="sd-button"
                type="button"
                aria-pressed={starred}
                aria-busy={currentAction === "starring"}
                disabled={actionBusy}
                onClick={() => void toggleStar()}
              >
                <Icon name="Star" aria-hidden="true" />
                {starred ? "Starred" : "Star"}
              </button>
            </div>
            {actionError && (
              <p className="sd-notice" role="alert">
                {actionError}
              </p>
            )}
            <Markdown content={row.prompt.text} className="sd-markdown" />
          </div>
        )}
      </div>
    </section>
  );
}
