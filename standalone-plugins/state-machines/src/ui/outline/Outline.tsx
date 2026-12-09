import { experimental_copyToClipboard, experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";

import type { GraphDefinition, StateKind } from "../data/contract.js";
import type { LiveOverlay } from "../graph/Canvas.js";
import { findByData } from "../graph/dom.js";
import { analyzeFlow } from "../graph/flow.js";
import { edgeLabel, KIND_LABEL, STATE_KINDS, stateSubtitle } from "../graph/labels.js";
import { outlineOrder } from "../graph/spatial-nav.js";
import { type NodeStatus, nodeStatus } from "../graph/status-style.js";
import { isFailureEnd, KindGlyph } from "../kind.js";
import { type RunTone, StatusDot } from "../primitives.js";
import type { Selection } from "../routes.js";

function outlineTone(status: NodeStatus): RunTone {
  if (status.paused) return "paused";

  switch (status.visual) {
    case "current-needs-person":
    case "current-uncertain":
      return "attention";
    case "failed":
      return "failed";
    case "final":
    case "idle":
      return "ended";
    case "current-waiting":
    case "current-queued":
    case "current-executing":
    case "current-retry":
      return "live";
  }
}

interface Row {
  key: string;
  level: 1 | 2;
  selection: Exclude<Selection, null>;
}

export function Outline({
  definition,
  label,
  selection,
  onSelect,
  live,
  onAddState,
  onAddTransition,
}: {
  definition: GraphDefinition;
  label: string;
  selection: Selection;
  onSelect(selection: Exclude<Selection, null>): void;
  live?: LiveOverlay;
  onAddState?(kind: StateKind): void;
  onAddTransition?(from: string): void;
}) {
  const order = useMemo(
    () =>
      outlineOrder(
        definition.initialStateId,
        definition.states.map((state) => state.id),
        definition.transitions,
      ),
    [definition.initialStateId, definition.states, definition.transitions],
  );

  const flow = useMemo(() => analyzeFlow(definition), [definition]);

  const statesById = useMemo(
    () => new Map(definition.states.map((state) => [state.id, state])),
    [definition.states],
  );

  const rows = useMemo<Row[]>(
    () =>
      order.flatMap((id) => [
        { key: `state:${id}`, level: 1 as const, selection: { kind: "state" as const, id } },
        ...definition.transitions
          .filter((edge) => edge.from === id)
          .sort((a, b) => a.priority - b.priority)
          .map((edge) => ({
            key: `tr:${edge.id}`,
            level: 2 as const,
            selection: { kind: "transition" as const, id: edge.id },
          })),
      ]),
    [definition.transitions, order],
  );

  const [focusKey, setFocusKey] = useState<string | null>(null);
  const treeRef = useRef<HTMLUListElement>(null);

  const selectedKey =
    selection === null ? null : `${selection.kind === "state" ? "state" : "tr"}:${selection.id}`;

  const activeKey = focusKey ?? selectedKey ?? rows[0]?.key ?? null;

  const move = (key: string) => {
    setFocusKey(key);
    requestAnimationFrame(() => findByData(treeRef.current, "rowKey", key)?.focus());
  };

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const index = rows.findIndex((row) => row.key === activeKey);
    const current = rows[index];

    if (current === undefined) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();

      const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];

      if (next !== undefined) move(next.key);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();

      const next = event.key === "Home" ? rows[0] : rows.at(-1);

      if (next !== undefined) move(next.key);
    } else if (event.key === "ArrowLeft" && current.level === 2) {
      event.preventDefault();

      const parent = rows
        .slice(0, index)
        .reverse()
        .find((row) => row.level === 1);

      if (parent !== undefined) move(parent.key);
    } else if (event.key === "ArrowRight" && current.level === 1) {
      event.preventDefault();

      const child = rows[index + 1];

      if (child?.level === 2) move(child.key);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(current.selection);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <ul
        ref={treeRef}
        role="tree"
        aria-label={`${label} outline`}
        className="stm-outline"
        onKeyDown={onKeyDown}
      >
        {rows.map((row) => {
          const selected = row.key === selectedKey;

          if (row.selection.kind === "state") {
            const state = statesById.get(row.selection.id);

            if (state === undefined) return null;

            const status =
              live === undefined
                ? null
                : nodeStatus(live.instance, state.id, live.now, live.frozen);

            return (
              <ResourceContextMenu
                key={row.key}
                label={state.title}
                items={[
                  {
                    label: "Select state",
                    icon: "Check",
                    onSelect: () => {
                      setFocusKey(row.key);
                      onSelect(row.selection);
                    },
                  },
                  ...(onAddTransition !== undefined && state.kind !== "end"
                    ? [
                        {
                          label: "Add transition",
                          icon: "ArrowRight" as const,
                          onSelect: () => onAddTransition(state.id),
                        },
                      ]
                    : []),
                  { kind: "separator" },
                  {
                    label: "Copy state title",
                    icon: "Copy",
                    onSelect: () => void experimental_copyToClipboard({ text: state.title }),
                  },
                  {
                    label: "Copy state ID",
                    icon: "Copy",
                    onSelect: () => void experimental_copyToClipboard({ text: state.id }),
                  },
                ]}
                shouldOpen={(event) =>
                  isContainerContextMenuTarget(event.target, "button.stm-tool")
                }
              >
                <li
                  role="treeitem"
                  aria-level={1}
                  aria-selected={selected}
                  aria-current={status?.isCurrent === true ? "step" : undefined}
                  aria-expanded={true}
                  data-row-key={row.key}
                  tabIndex={row.key === activeKey ? 0 : -1}
                  className={`stm-outline-state${status?.isCurrent === true ? ` stm-outline-state--${status.visual}` : ""}${flow.offPath.has(state.id) && status?.isCurrent !== true ? " stm-outline-state--off-path" : ""}${selected ? " stm-outline--selected" : ""}`}
                  onClick={() => {
                    setFocusKey(row.key);
                    onSelect(row.selection);
                  }}
                >
                  <KindGlyph kind={state.kind} failure={isFailureEnd(state)} size="sm" />
                  <span className="stm-outline-state-text">
                    <span className="stm-outline-state-title">
                      <span className="stm-outline-title-text">{state.title}</span>
                      {definition.initialStateId === state.id ? (
                        <span className="stm-outline-start">Start</span>
                      ) : null}
                    </span>
                    {status?.isCurrent === true ? (
                      <span className="stm-outline-live">
                        <StatusDot tone={outlineTone(status)} />
                        <span className="tabular-nums">{status.meta}</span>
                      </span>
                    ) : (
                      <span className="stm-outline-sub">
                        {KIND_LABEL[state.kind]} · {stateSubtitle(state)}
                      </span>
                    )}
                  </span>
                  {onAddTransition !== undefined && state.kind !== "end" ? (
                    <button
                      type="button"
                      className="stm-tool"
                      aria-label={`Add transition from ${state.title}`}
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        onAddTransition(state.id);
                      }}
                    >
                      <Icon name="ArrowRight" aria-hidden />
                    </button>
                  ) : null}
                </li>
              </ResourceContextMenu>
            );
          }

          const edge = definition.transitions.find(
            (candidate) => candidate.id === row.selection.id,
          );

          if (edge === undefined) return null;

          const target =
            edge.to === null ? "no target" : (statesById.get(edge.to)?.title ?? edge.to);

          const last = live?.instance.lastTransition?.transitionId === edge.id;

          const triggerLabel = edgeLabel(edge, definition.layout.edgeLabels);

          return (
            <ResourceContextMenu
              key={row.key}
              label={triggerLabel}
              items={[
                {
                  label: "Select transition",
                  icon: "Check",
                  onSelect: () => {
                    setFocusKey(row.key);
                    onSelect(row.selection);
                  },
                },
                { kind: "separator" },
                {
                  label: "Copy label",
                  icon: "Copy",
                  onSelect: () => void experimental_copyToClipboard({ text: triggerLabel }),
                },
                {
                  label: "Copy transition ID",
                  icon: "Copy",
                  onSelect: () => void experimental_copyToClipboard({ text: edge.id }),
                },
              ]}
            >
              <li
                role="treeitem"
                aria-level={2}
                aria-selected={selected}
                data-row-key={row.key}
                tabIndex={row.key === activeKey ? 0 : -1}
                className={`stm-outline-transition${flow.tier.get(edge.id) === "secondary" ? " stm-outline-transition--secondary" : ""}${selected ? " stm-outline--selected" : ""}${last ? " stm-outline-transition--last" : ""}`}
                onClick={() => {
                  setFocusKey(row.key);
                  onSelect(row.selection);
                }}
              >
                <span className="stm-outline-trigger">
                  <span className="sr-only">on </span>
                  {triggerLabel}
                </span>
                <span className="stm-outline-arrow" aria-hidden="true">
                  →
                </span>
                <span className="sr-only">to </span>
                <span className="stm-outline-target">{target}</span>
                {last ? <span className="stm-outline-last"> · last taken</span> : null}
              </li>
            </ResourceContextMenu>
          );
        })}
      </ul>
      {rows.length === 0 ? (
        <p className="text-muted-foreground m-0 text-sm">No states yet.</p>
      ) : null}
      {onAddState !== undefined ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="stm-button stm-button--secondary">
              Add state
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent size="wide" align="start" aria-label="Add state">
            {STATE_KINDS.map((kind) => (
              <DropdownMenuItem
                key={kind}
                onSelect={() => {
                  onAddState(kind);
                }}
              >
                <KindGlyph kind={kind} size="sm" />
                <span>{KIND_LABEL[kind]}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
