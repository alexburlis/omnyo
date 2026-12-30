import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_copyToClipboard,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type { z } from "zod";
import { curatedRpc, searchCurated, searchInstalled, type CuratedEntry } from "./curated-contract";
import type { Workspace } from "./library-contract";
import type { InstalledSource } from "./library-view";
import {
  curatedActionTransition,
  curatedWorkspaceMatches,
  initialCuratedAction,
  isCuratedBusy,
  isCuratedPending,
  type CatalogState,
} from "./ui-fsm";

type Review = z.infer<(typeof curatedRpc)["catalogReview"]["output"]>;

type Receipt = z.infer<(typeof curatedRpc)["catalogConfirm"]["output"]>;

export type InstalledChoice = {
  source: InstalledSource;
  disabledReason: string | null;
  variantCount?: number;
  sourceLabel?: string;
  choiceId?: string;
};

function formatScope(scope: string): string {
  switch (scope) {
    case "omnyo-project":
    case "shared-project":
    case "provider-project":
      return "Project";
    case "omnyo-user":
    case "shared-user":
    case "provider-user":
      return "User";
    case "omnyo-builtin":
      return "Built-in";
    case "plugin":
      return "Plugin";
    default:
      return scope;
  }
}

export function CuratedBrowser({
  initialQuery = "",
  presentation = "page",
  loadingInstalled = false,
  workspace,
  installed = [],
  chooseInstalled,
  chooseCurated,
  onInstalled,
  onBusy,
  onReviewStart,
  close,
}: {
  initialQuery?: string;
  presentation?: "popover" | "page";
  loadingInstalled?: boolean;
  workspace: Workspace | null;
  installed?: InstalledChoice[];
  chooseInstalled?(source: InstalledSource): void;
  chooseCurated?(entry: CuratedEntry, generation: string): Promise<void>;
  onInstalled(receipt: Receipt, entry: CuratedEntry, review: Review): Promise<void> | void;
  onReviewStart?(): void;
  onBusy?(busy: boolean): void;
  close?(): void;
}) {
  const rpc = useRpc<typeof curatedRpc>();
  const [catalogState, setCatalogState] = useState<CatalogState>({ kind: "loading" });
  const [action, dispatch] = useReducer(curatedActionTransition, undefined, initialCuratedAction);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState(initialQuery);
  const [highlight, setHighlight] = useState(0);
  const previousInitialQueryRef = useRef(initialQuery);
  const mounted = useRef(true);
  const request = useRef(0);
  const activeTicket = useRef<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const resultList = useRef<HTMLDivElement>(null);
  const searchId = useId();
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const selectedId = useRef<string | null>(null);
  const onBusyRef = useRef(onBusy);
  onBusyRef.current = onBusy;
  const workspaceKey = JSON.stringify(workspace);

  useEffect(() => {
    if (previousInitialQueryRef.current === initialQuery) return;
    previousInitialQueryRef.current = initialQuery;
    setQuery(initialQuery);
    setHighlight(0);
  }, [initialQuery]);

  const installedMatches = useMemo(() => {
    const bySource = new Map(installed.map((choice) => [choice.source, choice]));

    return searchInstalled(
      installed.map((choice) => choice.source),
      query,
    ).flatMap((source) => {
      const choice = bySource.get(source);

      return choice ? [choice] : [];
    });
  }, [installed, query]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const installedCountRef = useRef(installedMatches.length);
  installedCountRef.current = installedMatches.length;

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      request.current += 1;
      activeTicket.current = null;
      onBusyRef.current?.(false);
    };
  }, []);

  const installingBusy = isCuratedBusy(action);

  useEffect(() => {
    onBusyRef.current?.(installingBusy);
  }, [installingBusy]);

  useEffect(() => {
    let active = true;
    setCatalogState({ kind: "loading" });
    void rpc
      .call("catalogGet", {})
      .then((value) => {
        if (!active) return;
        setCatalogState({ kind: "ready", catalog: value });

        if (selectedId.current) {
          const index = searchCurated(value.entries, queryRef.current).findIndex(
            (entry) => entry.id === selectedId.current,
          );

          if (index >= 0) setHighlight(installedCountRef.current + index);
        }
      })
      .catch((cause) => {
        if (active) {
          setCatalogState({
            kind: "failed",
            error: cause instanceof Error ? cause.message : "The catalog could not load.",
          });
        }
      });

    return () => {
      active = false;
    };
  }, [rpc, reload]);

  useEffect(() => {
    request.current += 1;
    activeTicket.current = null;
    dispatch({ type: "workspace_changed" });
  }, [workspaceKey]);

  const catalog = catalogState.kind === "ready" ? catalogState.catalog : null;

  const matches = useMemo(
    () =>
      searchCurated(catalog?.entries ?? [], query).filter(
        (entry) => !installed.some(({ source }) => source.registrySkillId === entry.id),
      ),
    [catalog, query, installed],
  );

  const pending = isCuratedPending(action);
  const pendingEntryId = action.kind === "preparing" ? action.entryId : null;
  const error = action.kind === "browsing" || action.kind === "reviewing" ? action.error : "";
  const status = action.kind === "browsing" || action.kind === "preparing" ? action.status : "";

  const review =
    action.kind === "reviewing" || action.kind === "installing"
      ? { entry: action.entry, value: action.value }
      : null;

  const reviewId = review?.value.reviewId ?? null;

  useEffect(() => {
    if (reviewId !== null) reviewHeading.current?.focus();
  }, [reviewId]);

  function focusSearch() {
    requestAnimationFrame(() => input.current?.focus());
  }

  function back() {
    if (action.kind !== "reviewing") return;
    request.current += 1;
    activeTicket.current = null;
    dispatch({ type: "back" });
    focusSearch();
  }

  async function activate(entry: CuratedEntry, install: boolean) {
    if (
      catalog === null ||
      action.kind !== "browsing" ||
      activeTicket.current !== null ||
      (install && !workspace)
    )
      return;
    selectedId.current = entry.id;
    const ticket = ++request.current;
    activeTicket.current = ticket;
    dispatch({
      type: "start_prepare",
      ticket,
      entryId: entry.id,
      status: install
        ? `Preparing ${entry.name} for review…`
        : `Preparing ${entry.name} for one-time use…`,
    });

    try {
      if (!install && chooseCurated && entry.useOnce) {
        await chooseCurated(entry, catalog.generation);

        if (mounted.current && ticket === request.current) {
          dispatch({ type: "prepare_use_once_succeeded", ticket });
        }
      } else if (workspace) {
        onReviewStart?.();

        const value = await rpc.call("catalogReview", {
          id: entry.id,
          generation: catalog.generation,
          ...workspace,
        });

        if (mounted.current && ticket === request.current) {
          dispatch({ type: "prepare_review_succeeded", ticket, entry, value });
        }
      }
    } catch (cause) {
      if (mounted.current && ticket === request.current) {
        const message =
          cause instanceof Error ? cause.message : "The skill could not load. Try again.";

        const staleCatalog = /stale|catalog.*updated|generation/iu.test(message);

        dispatch({
          type: "prepare_failed",
          ticket,
          error: message,
          staleCatalog,
        });

        if (staleCatalog) setReload((value) => value + 1);
      }
    } finally {
      if (activeTicket.current === ticket) activeTicket.current = null;
    }
  }

  async function confirm() {
    if (
      action.kind !== "reviewing" ||
      activeTicket.current !== null ||
      !curatedWorkspaceMatches(action.value, workspaceKey)
    )
      return;
    const currentEntry = action.entry;
    const currentReview = action.value;
    const ticket = ++request.current;
    activeTicket.current = ticket;
    dispatch({ type: "start_confirm", ticket, workspaceKey });

    try {
      const receipt = await rpc.call("catalogConfirm", {
        reviewId: currentReview.reviewId,
        digest: currentReview.digest,
      });

      if (!mounted.current || ticket !== request.current) return;

      await onInstalled(receipt, currentEntry, currentReview);

      if (mounted.current && ticket === request.current) {
        dispatch({ type: "confirm_succeeded", ticket });
      }
    } catch (cause) {
      if (mounted.current && ticket === request.current) {
        dispatch({
          type: "confirm_failed",
          ticket,
          error: cause instanceof Error ? cause.message : "The skill could not install. Try again.",
        });
      }
    } finally {
      if (activeTicket.current === ticket) activeTicket.current = null;
    }
  }

  const rows = useMemo(() => {
    const installedItems = installedMatches.map(({ source, disabledReason }) => ({
      key: source.id,
      label: `Insert ${source.name}`,
      disabled: pending || disabledReason !== null || !chooseInstalled,
      activate: () => chooseInstalled?.(source),
    }));

    const curatedItems = matches.map((entry) => {
      const installOnly = !chooseCurated || !entry.useOnce;

      return {
        key: entry.id,
        label:
          chooseCurated && entry.useOnce
            ? `Use ${entry.name} once`
            : `Review install of ${entry.name}`,
        disabled: pending || (installOnly && !workspace),
        activate: () => void activate(entry, installOnly),
      };
    });

    return [...installedItems, ...curatedItems];
  }, [
    installedMatches,
    matches,
    pending,
    chooseInstalled,
    chooseCurated,
    workspace,
    catalog,
    action,
  ]);

  const enabledIndices = useMemo(
    () => rows.flatMap((row, index) => (row.disabled ? [] : [index])),
    [rows],
  );

  const count = installedMatches.length + matches.length;

  const highlighted =
    enabledIndices.length === 0
      ? -1
      : enabledIndices.includes(highlight)
        ? highlight
        : (enabledIndices.find((index) => index >= highlight) ?? enabledIndices[0]!);

  function moveHighlight(delta: 1 | -1) {
    if (enabledIndices.length === 0) return;
    const position = enabledIndices.indexOf(highlighted);

    const next =
      enabledIndices[
        (position + (delta === 1 ? 1 : enabledIndices.length - 1)) % enabledIndices.length
      ]!;

    setHighlight(next);

    const row = resultList.current?.querySelector<HTMLElement>(
      `[data-curated-row-index="${next}"]`,
    );

    row?.scrollIntoView({ block: "nearest" });
    dispatch({ type: "status_announced", status: rows[next]?.label ?? "" });
  }

  const isLoading = loadingInstalled || catalogState.kind === "loading";

  return (
    <div
      className="sd-curated"
      data-presentation={presentation}
      data-composer-popup-escape={review || installingBusy ? "custom" : undefined}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;

        if (
          (event.key === "ArrowDown" || event.key === "ArrowUp") &&
          event.target instanceof HTMLButtonElement &&
          event.target.hasAttribute("data-curated-primary")
        ) {
          event.preventDefault();
          event.stopPropagation();

          const buttons = Array.from(
            resultList.current?.querySelectorAll<HTMLButtonElement>("[data-curated-primary]") ?? [],
          ).filter((button) => !button.disabled);

          const current = buttons.indexOf(event.target);

          if (buttons.length > 0) {
            buttons[
              (current + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length
            ]?.focus();
          }
        }

        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();

          if (installingBusy) return;

          if (review) back();
          else close?.();
        }
      }}
    >
      {review ? (
        <>
          <div className="sd-curated-review-header">
            <button
              type="button"
              className="sd-curated-icon-btn"
              aria-label="Back to results"
              disabled={pending}
              onClick={back}
            >
              <Icon name="ArrowLeft" aria-hidden="true" />
            </button>
            <h2 ref={reviewHeading} tabIndex={-1}>
              Install {review.entry.name}
            </h2>
            {presentation === "popover" && close && (
              <button
                type="button"
                className="sd-curated-icon-btn"
                aria-label="Close"
                disabled={installingBusy}
                onClick={close}
              >
                <Icon name="X" aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="sd-curated-review-body">
            <p>{review.entry.description}</p>
            <dl className="sd-meta">
              <dt>Publisher</dt>
              <dd>{review.entry.publisher}</dd>
              <dt>License</dt>
              <dd>{review.entry.license}</dd>
              <dt>Source</dt>
              <dd>
                <a href={review.entry.sourceUrl} target="_blank" rel="noreferrer">
                  View source
                </a>
              </dd>
              <dt>Destination</dt>
              <dd>
                <code>{review.value.workspacePath}</code>
              </dd>
              <dt>SHA-256</dt>
              <dd>
                <code>{review.value.digest}</code>
              </dd>
            </dl>
            <div className="sd-pack-contents">
              <h3>Files to install</h3>
              {review.value.pack.skills.map((skill) => (
                <div key={skill.id}>
                  <strong>{skill.id}</strong>
                  {skill.files.map((file) => (
                    <details key={file.path}>
                      <summary>
                        <code>{file.path}</code>
                      </summary>
                      <pre className="sd-file-content">{file.content}</pre>
                    </details>
                  ))}
                </div>
              ))}
            </div>
            {error && (
              <p role="alert" className="sd-notice">
                {error}
              </p>
            )}
          </div>
          <div className="sd-curated-review-footer">
            <button type="button" className="sd-button" onClick={back} disabled={pending}>
              Back to results
            </button>
            <button
              className="sd-button sd-primary"
              type="button"
              disabled={pending}
              onClick={() => void confirm()}
            >
              {action.kind === "installing"
                ? "Installing…"
                : chooseCurated
                  ? "Install and use"
                  : "Install"}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="sd-curated-header">
            <label htmlFor={searchId} className="sd-sr-only">
              Search skills
            </label>
            <span className="sd-curated-search-icon" aria-hidden="true">
              <Icon
                name={isLoading ? "Spinner" : "Search"}
                className={isLoading ? "sd-spin" : undefined}
              />
            </span>
            <input
              id={searchId}
              ref={input}
              autoFocus
              type="text"
              autoComplete="off"
              spellCheck={false}
              className="sd-curated-search"
              placeholder="Search skills…"
              value={query}
              aria-controls={`${searchId}-results`}
              aria-describedby={`${searchId}-status`}
              onChange={(event) => {
                setQuery(event.target.value);
                setHighlight(0);
                dispatch({ type: "query_changed" });
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;

                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  event.stopPropagation();
                  moveHighlight(event.key === "ArrowDown" ? 1 : -1);
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  event.stopPropagation();

                  if (highlighted >= 0) rows[highlighted]?.activate();
                }
              }}
            />
            {query.length > 0 && (
              <button
                type="button"
                className="sd-curated-icon-btn"
                aria-label="Clear search"
                onClick={() => {
                  setQuery("");
                  setHighlight(0);
                  dispatch({ type: "query_changed" });
                  focusSearch();
                }}
              >
                <Icon name="X" aria-hidden="true" />
              </button>
            )}
            {presentation === "popover" && close && (
              <button
                type="button"
                className="sd-curated-icon-btn"
                aria-label="Close"
                onClick={close}
              >
                <Icon name="X" aria-hidden="true" />
              </button>
            )}
          </div>
          {!workspace && (
            <p className="sd-curated-banner sd-muted">
              Choose a workspace in the composer or Skill Library to install skills.
            </p>
          )}
          <div id={`${searchId}-results`} ref={resultList} className="sd-curated-results">
            {loadingInstalled && installedMatches.length === 0 && (
              <p role="status" className="sd-curated-empty sd-muted">
                Loading installed skills…
              </p>
            )}
            {installedMatches.length > 0 && <h3>Installed</h3>}
            {installedMatches.map(
              ({ source, disabledReason, variantCount, sourceLabel }, index) => {
                const rowDisabled = pending || disabledReason !== null;

                return (
                  <ResourceContextMenu
                    key={source.id}
                    label={source.name}
                    items={[
                      {
                        label: "Insert in chat",
                        icon: "MessageSquarePlus",
                        disabled: rowDisabled || !chooseInstalled,
                        disabledReason: disabledReason ?? undefined,
                        onSelect: () => chooseInstalled?.(source),
                      },
                      {
                        label: "Copy name",
                        icon: "Copy",
                        onSelect: () => void experimental_copyToClipboard({ text: source.name }),
                      },
                      ...(source.filePath
                        ? [
                            {
                              label: "Copy path",
                              icon: "Copy" as const,
                              onSelect: () =>
                                void experimental_copyToClipboard({ text: source.filePath }),
                            },
                          ]
                        : []),
                    ]}
                  >
                    <div
                      className="sd-curated-row"
                      data-curated-row-index={index}
                      data-highlighted={index === highlighted}
                      onPointerMove={() => {
                        if (!rowDisabled && highlight !== index) setHighlight(index);
                      }}
                    >
                      <button
                        type="button"
                        data-curated-primary
                        className="sd-curated-primary"
                        disabled={rowDisabled}
                        onFocus={() => setHighlight(index)}
                        aria-label={`Insert ${source.name}${sourceLabel ? " from " + sourceLabel : ""}`}
                        onClick={() => chooseInstalled?.(source)}
                      >
                        <span className="sd-curated-row-head">
                          <Icon name="Zap" className="sd-curated-icon" aria-hidden="true" />
                          <strong>{source.name}</strong>
                        </span>
                        {source.description && <span>{source.description}</span>}
                        <small>
                          {sourceLabel ?? (
                            <>
                              Installed · {source.provider ?? "Shared"} ·{" "}
                              {formatScope(source.scope)}
                            </>
                          )}
                          {(variantCount ?? 1) > 1 ? ` · ${variantCount} sources` : ""}
                        </small>
                        {disabledReason && <small>{disabledReason}</small>}
                      </button>
                    </div>
                  </ResourceContextMenu>
                );
              },
            )}
            <h3>Curated</h3>
            {catalogState.kind === "loading" && (
              <p role="status" className="sd-curated-empty sd-muted">
                Loading curated skills…
              </p>
            )}
            {catalogState.kind === "failed" && (
              <div role="alert" className="sd-curated-error">
                <p>{catalogState.error}</p>
                <button
                  type="button"
                  className="sd-button"
                  onClick={() => setReload((value) => value + 1)}
                >
                  Retry
                </button>
              </div>
            )}
            {matches.map((entry, index) => {
              const rowIndex = index + installedMatches.length;
              const installOnly = !chooseCurated || !entry.useOnce;
              const rowDisabled = pending || (installOnly && !workspace);

              return (
                <ResourceContextMenu
                  key={entry.id}
                  label={entry.name}
                  items={[
                    {
                      label:
                        chooseCurated && entry.useOnce
                          ? `Use ${entry.name} once`
                          : "Review install",
                      icon: "ArrowUpRight",
                      disabled: rowDisabled,
                      onSelect: () => void activate(entry, installOnly),
                    },
                    ...(chooseCurated
                      ? [
                          {
                            label: "Install…",
                            icon: "Download" as const,
                            disabled: !workspace || pending,
                            onSelect: () => void activate(entry, true),
                          },
                        ]
                      : []),
                    { kind: "separator" },
                    {
                      label: "Copy name",
                      icon: "Copy",
                      onSelect: () => void experimental_copyToClipboard({ text: entry.name }),
                    },
                  ]}
                >
                  <div
                    className="sd-curated-row"
                    data-curated-row-index={rowIndex}
                    data-highlighted={rowIndex === highlighted}
                    onPointerMove={() => {
                      if (!rowDisabled && highlight !== rowIndex) setHighlight(rowIndex);
                    }}
                  >
                    <button
                      type="button"
                      data-curated-primary
                      className="sd-curated-primary"
                      disabled={rowDisabled}
                      onFocus={() => setHighlight(rowIndex)}
                      aria-label={
                        chooseCurated && entry.useOnce
                          ? `Use ${entry.name} once`
                          : `Review install of ${entry.name}`
                      }
                      onClick={() => void activate(entry, installOnly)}
                    >
                      <span className="sd-curated-row-head">
                        <Icon name="Zap" className="sd-curated-icon" aria-hidden="true" />
                        <strong>{entry.name}</strong>
                      </span>
                      <span>{entry.description}</span>
                      <small>
                        {entry.publisher} ·{" "}
                        {chooseCurated && entry.useOnce ? "Use once" : "Requires installation"}
                        {pendingEntryId === entry.id ? " · Preparing…" : ""}
                      </small>
                    </button>
                    {chooseCurated && (
                      <button
                        type="button"
                        className="sd-button sd-curated-install"
                        disabled={!workspace || pending}
                        aria-label={`Install ${entry.name}`}
                        title={
                          workspace
                            ? `Install ${entry.name}`
                            : "Choose a workspace to install skills"
                        }
                        onClick={() => void activate(entry, true)}
                      >
                        Install…
                      </button>
                    )}
                  </div>
                </ResourceContextMenu>
              );
            })}
            {catalog && count === 0 && !loadingInstalled && (
              <p className="sd-curated-empty sd-muted">No matching skills.</p>
            )}
          </div>
          {error && (
            <p role="alert" className="sd-notice sd-curated-notice">
              {error}
            </p>
          )}
          <div className="sd-curated-footer">
            <p id={`${searchId}-status`} role="status" aria-live="polite" className="sd-muted">
              {status || (catalog ? `${count} ${count === 1 ? "skill" : "skills"} found.` : "")}
            </p>
            {presentation === "popover" && (
              <span className="sd-curated-hints sd-muted" aria-hidden="true">
                ↑↓ Navigate · ↵ Select · Esc Close
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
