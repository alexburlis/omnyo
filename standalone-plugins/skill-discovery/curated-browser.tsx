import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import { experimental_copyToClipboard, useRpc } from "@omnyo/plugin-sdk/app";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type { z } from "zod";
import { curatedRpc, searchCurated, type CuratedEntry } from "./curated-contract";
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

export type InstalledChoice = { source: InstalledSource; disabledReason: string | null };

export function CuratedBrowser({
  initialQuery = "",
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

  const installedMatches = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return installed
      .filter(({ source }) =>
        `${source.name} ${source.description ?? ""} ${source.filePath}`
          .toLowerCase()
          .includes(needle),
      )
      .slice(0, 30);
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

  const count = installedMatches.length + matches.length;
  const highlighted = Math.min(highlight, Math.max(0, count - 1));

  const reviewId =
    action.kind === "reviewing" || action.kind === "installing" ? action.value.reviewId : null;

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

  const pending = isCuratedPending(action);
  const pendingEntryId = action.kind === "preparing" ? action.entryId : null;
  const error = action.kind === "browsing" || action.kind === "reviewing" ? action.error : "";
  const status = action.kind === "browsing" || action.kind === "preparing" ? action.status : "";

  const review =
    action.kind === "reviewing" || action.kind === "installing"
      ? { entry: action.entry, value: action.value }
      : null;

  return (
    <div
      className="sd-curated"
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
          buttons[
            (current + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length
          ]?.focus();
        }

        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();

          if (review) back();
          else close?.();
        }
      }}
    >
      {review ? (
        <>
          <button type="button" className="sd-button" onClick={back} disabled={pending}>
            Back to results
          </button>
          <h2 ref={reviewHeading} tabIndex={-1}>
            Install {review.entry.name}
          </h2>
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
        </>
      ) : (
        <>
          <label htmlFor={searchId}>Search skills</label>
          <input
            id={searchId}
            ref={input}
            autoFocus
            type="search"
            className="sd-curated-search"
            placeholder="Search skills"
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

                const next = count
                  ? (highlighted + (event.key === "ArrowDown" ? 1 : count - 1)) % count
                  : 0;

                setHighlight(next);

                const option =
                  resultList.current?.querySelectorAll<HTMLButtonElement>("[data-curated-primary]")[
                    next
                  ];

                option?.scrollIntoView({ block: "nearest" });
                dispatch({
                  type: "status_announced",
                  status: option?.getAttribute("aria-label") ?? "",
                });
              } else if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                resultList.current
                  ?.querySelectorAll<HTMLButtonElement>("[data-curated-primary]")
                  [highlighted]?.click();
              }
            }}
          />
          {!workspace && (
            <p className="sd-muted">
              Choose a workspace in the composer or Skill Library to install skills.
            </p>
          )}
          <div id={`${searchId}-results`} ref={resultList} className="sd-curated-results">
            {installedMatches.length > 0 && <h3>Installed</h3>}
            {installedMatches.map(({ source, disabledReason }, index) => (
              <ResourceContextMenu
                key={source.id}
                label={source.name}
                items={[
                  {
                    label: "Insert in chat",
                    icon: "MessageSquarePlus",
                    disabled: pending || disabledReason !== null || !chooseInstalled,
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
                <div className="sd-curated-row" data-highlighted={index === highlighted}>
                  <button
                    type="button"
                    data-curated-primary
                    className="sd-curated-primary"
                    disabled={pending || disabledReason !== null}
                    onFocus={() => setHighlight(index)}
                    aria-label={`Insert ${source.name}`}
                    onClick={() => chooseInstalled?.(source)}
                  >
                    <strong>{source.name}</strong>
                    <span>{source.description}</span>
                    <small>
                      Installed · {source.provider ?? "Shared"} · {source.scope}
                    </small>
                    {disabledReason && <small>{disabledReason}</small>}
                  </button>
                </div>
              </ResourceContextMenu>
            ))}
            <h3>Curated</h3>
            {catalogState.kind === "loading" && <p role="status">Loading curated skills…</p>}
            {catalogState.kind === "failed" && (
              <div role="alert">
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
            {matches.map((entry, index) => (
              <ResourceContextMenu
                key={entry.id}
                label={entry.name}
                items={[
                  {
                    label:
                      chooseCurated && entry.useOnce ? `Use ${entry.name} once` : "Review install",
                    icon: "ArrowUpRight",
                    disabled: pending || ((!entry.useOnce || !chooseCurated) && !workspace),
                    onSelect: () => void activate(entry, !chooseCurated || !entry.useOnce),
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
                  data-highlighted={index + installedMatches.length === highlighted}
                >
                  <button
                    type="button"
                    data-curated-primary
                    className="sd-curated-primary"
                    disabled={pending || ((!entry.useOnce || !chooseCurated) && !workspace)}
                    onFocus={() => setHighlight(index + installedMatches.length)}
                    aria-label={
                      chooseCurated && entry.useOnce
                        ? `Use ${entry.name} once`
                        : `Review install of ${entry.name}`
                    }
                    onClick={() => void activate(entry, !chooseCurated || !entry.useOnce)}
                  >
                    <strong>{entry.name}</strong>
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
                        workspace ? `Install ${entry.name}` : "Choose a workspace to install skills"
                      }
                      onClick={() => void activate(entry, true)}
                    >
                      Install…
                    </button>
                  )}
                </div>
              </ResourceContextMenu>
            ))}
            {catalog && count === 0 && <p>No matching skills.</p>}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="sd-notice">
          {error}
        </p>
      )}
      <p id={`${searchId}-status`} role="status" aria-live="polite" className="sd-muted">
        {status || (!review && catalog ? `${count} skills found.` : "")}
      </p>
    </div>
  );
}
