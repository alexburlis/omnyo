import { useEffect, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_useAppNavigate,
  useRpc,
  type PluginRpcResult,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import type { Item } from "../app-logic.js";
import { errorText } from "../data.js";
import { itemKey, repoName } from "../launchpad.js";
import type { githubRpcContract } from "../server.js";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { StateGlyph } from "./glyphs.js";
import { Button } from "@omnyo/shared-ui/button";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";

type MergeMethod = PluginRpcResult<
  (typeof githubRpcContract)["itemActions"]
>["mergeMethods"][number];

type RowState =
  | { phase: "checking" }
  | { phase: "ready"; methods: MergeMethod[]; headOid: string; selected: boolean }
  | { phase: "blocked"; reason: string }
  | { phase: "merging"; method: MergeMethod }
  | { phase: "merged"; method: MergeMethod }
  | { phase: "failed"; reason: string };

type BulkMergePhase =
  | { kind: "closed" }
  | { kind: "checking"; pulls: Item[]; rows: Map<string, RowState>; sessionId: number }
  | { kind: "ready"; pulls: Item[]; rows: Map<string, RowState>; sessionId: number }
  | {
      kind: "merging";
      pulls: Item[];
      rows: Map<string, RowState>;
      sessionId: number;
      stopRequested: boolean;
    };

const methodNames: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

const methodSchemaValues: MergeMethod[] = ["squash", "merge", "rebase"];

const emptyPulls: Item[] = [];

const emptyRows = new Map<string, RowState>();

function chosenMethod(preferred: MergeMethod, methods: MergeMethod[]): MergeMethod | null {
  return methods.includes(preferred) ? preferred : (methods[0] ?? null);
}

export function BulkMergeDialog({
  pulls,
  open,
  onOpenChange,
}: {
  pulls: Item[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const rpc = useRpc<typeof githubRpcContract>();
  const navigate = experimental_useAppNavigate();
  const [phase, setPhase] = useState<BulkMergePhase>({ kind: "closed" });
  const [preferred, setPreferred] = useState<MergeMethod>("squash");
  const latestPullsRef = useRef(pulls);
  latestPullsRef.current = pulls;
  const sessionSeqRef = useRef(0);
  const activeMergeSessionRef = useRef<number | null>(null);
  const stopRequestedRef = useRef(false);

  useEffect(() => {
    if (!open) {
      sessionSeqRef.current += 1;
      stopRequestedRef.current = true;
      activeMergeSessionRef.current = null;
      setPhase({ kind: "closed" });

      return;
    }

    const sessionId = ++sessionSeqRef.current;
    activeMergeSessionRef.current = null;
    stopRequestedRef.current = false;
    const snapshotPulls = [...latestPullsRef.current];

    const initialRows = new Map<string, RowState>(
      snapshotPulls.map((pull) => [itemKey(pull), { phase: "checking" }]),
    );

    setPhase({ kind: "checking", pulls: snapshotPulls, rows: initialRows, sessionId });

    const queue = [...snapshotPulls];

    const worker = async () => {
      for (let pull = queue.shift(); pull !== undefined; pull = queue.shift()) {
        const key = itemKey(pull);
        let state: RowState;

        try {
          const actions = await rpc.call("itemActions", {
            kind: "pr",
            repo: pull.repo,
            number: pull.number,
          });

          state =
            actions.canMerge && actions.headOid !== null && actions.mergeMethods.length > 0
              ? {
                  phase: "ready",
                  methods: actions.mergeMethods,
                  headOid: actions.headOid,
                  selected: true,
                }
              : {
                  phase: "blocked",
                  reason: actions.mergeBlockReason ?? "GitHub does not allow merging this one.",
                };
        } catch (error) {
          state = { phase: "blocked", reason: errorText(error) };
        }

        if (sessionSeqRef.current !== sessionId) return;
        setPhase((previous) => {
          if (
            (previous.kind !== "checking" && previous.kind !== "ready") ||
            previous.sessionId !== sessionId
          )
            return previous;

          return {
            ...previous,
            rows: new Map(previous.rows).set(key, state),
          };
        });
      }
    };

    void Promise.all([worker(), worker(), worker(), worker()]).then(() => {
      if (sessionSeqRef.current !== sessionId) return;
      setPhase((previous) =>
        previous.kind === "checking" && previous.sessionId === sessionId
          ? { kind: "ready", pulls: previous.pulls, rows: previous.rows, sessionId }
          : previous,
      );
    });

    return () => {
      sessionSeqRef.current += 1;
      stopRequestedRef.current = true;
      activeMergeSessionRef.current = null;
    };
  }, [open, rpc]);

  const activePulls = phase.kind === "closed" ? emptyPulls : phase.pulls;
  const activeRows = phase.kind === "closed" ? emptyRows : phase.rows;
  const checking = phase.kind === "checking";
  const running = phase.kind === "merging";
  const stopRequested = phase.kind === "merging" && phase.stopRequested;

  let selectedCount = 0;
  let finished = 0;

  for (const row of activeRows.values()) {
    if (row.phase === "ready" && row.selected) selectedCount += 1;
    else if (row.phase === "merged") finished += 1;
  }

  const run = async () => {
    if (phase.kind !== "ready" || activeMergeSessionRef.current === phase.sessionId) return;

    const { pulls: snapshotPulls, rows: snapshotRows, sessionId } = phase;
    activeMergeSessionRef.current = sessionId;
    stopRequestedRef.current = false;
    const workingRows = new Map(snapshotRows);
    setPhase({
      kind: "merging",
      pulls: snapshotPulls,
      rows: new Map(workingRows),
      sessionId,
      stopRequested: false,
    });

    let merged = 0;
    let failed = 0;

    for (const pull of snapshotPulls) {
      if (stopRequestedRef.current || sessionSeqRef.current !== sessionId) break;
      const key = itemKey(pull);
      const row = workingRows.get(key);

      if (row?.phase !== "ready" || !row.selected) continue;
      const method = chosenMethod(preferred, row.methods);

      if (method === null) continue;
      workingRows.set(key, { phase: "merging", method });
      setPhase((previous) =>
        previous.kind === "merging" && previous.sessionId === sessionId
          ? { ...previous, rows: new Map(workingRows) }
          : previous,
      );

      try {
        await rpc.call("mergePull", {
          repo: pull.repo,
          number: pull.number,
          method,
          headOid: row.headOid,
        });

        if (sessionSeqRef.current !== sessionId) return;
        merged += 1;
        workingRows.set(key, { phase: "merged", method });
      } catch (error) {
        if (sessionSeqRef.current !== sessionId) return;
        failed += 1;
        workingRows.set(key, { phase: "failed", reason: errorText(error) });
      }

      setPhase((previous) =>
        previous.kind === "merging" && previous.sessionId === sessionId
          ? { ...previous, rows: new Map(workingRows) }
          : previous,
      );
    }

    if (sessionSeqRef.current !== sessionId) return;
    activeMergeSessionRef.current = null;
    setPhase({ kind: "ready", pulls: snapshotPulls, rows: new Map(workingRows), sessionId });

    if (failed > 0) toast.error(`${merged} merged, ${failed} failed`);
    else toast.success(`${merged} pull request${merged === 1 ? "" : "s"} merged`);
  };

  const toggle = (key: string) => {
    setPhase((previous) => {
      if (previous.kind !== "ready") return previous;
      const row = previous.rows.get(key);

      if (row?.phase !== "ready") return previous;
      const nextRows = new Map(previous.rows);
      nextRows.set(key, { ...row, selected: !row.selected });

      return { ...previous, rows: nextRows };
    });
  };

  return (
    <Dialog open={phase.kind !== "closed"} onOpenChange={(next) => !running && onOpenChange(next)}>
      <DialogContent hideCloseButton className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Merge ready pull requests</DialogTitle>
          <DialogDescription>
            Each pull request is checked again on GitHub and merged at the commit checked here.
            Untick any you want to keep open.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Preferred method</span>
          <Select
            value={preferred}
            disabled={running}
            onValueChange={(value) => {
              const method = methodSchemaValues.find((entry) => entry === value);

              if (method !== undefined) setPreferred(method);
            }}
          >
            <SelectTrigger aria-label="Preferred merge method" className="h-7 w-48 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {methodSchemaValues.map((method) => (
                <SelectItem key={method} value={method}>
                  {methodNames[method]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="ml-auto tabular-nums">
            {selectedCount} selected{finished > 0 ? ` · ${finished} merged` : ""}
          </span>
        </div>
        <ul
          aria-label="Pull requests to merge"
          className="max-h-80 overflow-y-auto rounded-md border border-border"
        >
          {activePulls.map((pull) => {
            const key = itemKey(pull);
            const row = activeRows.get(key) ?? { phase: "checking" };

            const method =
              row.phase === "ready"
                ? chosenMethod(preferred, row.methods)
                : row.phase === "merging" || row.phase === "merged"
                  ? row.method
                  : null;

            return (
              <ResourceContextMenu
                key={key}
                label={`${repoName(pull.repo)} #${pull.number}`}
                items={[
                  ...(row.phase === "ready"
                    ? [
                        {
                          label: row.selected ? "Deselect PR" : "Select PR",
                          disabled: running,
                          onSelect: () => toggle(key),
                        },
                      ]
                    : []),
                  {
                    label: "Open on GitHub",
                    icon: "ExternalLink",
                    onSelect: () => navigate.openUrl(pull.url),
                  },
                  {
                    label: "Copy PR URL",
                    icon: "Copy",
                    onSelect: () => void experimental_copyToClipboard({ text: pull.url }),
                  },
                  {
                    label: `Copy #${pull.number}`,
                    icon: "Copy",
                    onSelect: () => void experimental_copyToClipboard({ text: `#${pull.number}` }),
                  },
                ]}
                shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
              >
                <li className="grid min-h-9 grid-cols-[1rem_1rem_minmax(0,1fr)_auto] items-center gap-x-2 border-b border-border-seam px-2.5 py-1 last:border-b-0">
                  <input
                    type="checkbox"
                    aria-label={`Merge ${pull.repo}#${pull.number}`}
                    checked={row.phase === "ready" && row.selected}
                    disabled={running || row.phase !== "ready"}
                    onChange={() => toggle(key)}
                    className="size-3.5 accent-current"
                  />
                  <StateGlyph kind="pr" state={row.phase === "merged" ? "MERGED" : pull.state} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-foreground">{pull.title}</span>
                    <span className="block truncate text-xs text-subtle-foreground">
                      {repoName(pull.repo)} #{pull.number}
                      {method === null ? "" : ` · ${methodNames[method]}`}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "max-w-48 truncate text-right text-xs",
                      row.phase === "merged" && "text-foreground",
                      (row.phase === "failed" || row.phase === "blocked") &&
                        "text-destructive-text",
                      (row.phase === "checking" || row.phase === "merging") &&
                        "text-subtle-foreground",
                      row.phase === "ready" && "text-muted-foreground",
                    )}
                    title={
                      row.phase === "failed" || row.phase === "blocked" ? row.reason : undefined
                    }
                  >
                    {row.phase === "checking"
                      ? "Checking…"
                      : row.phase === "ready"
                        ? "Ready"
                        : row.phase === "merging"
                          ? "Merging…"
                          : row.phase === "merged"
                            ? "Merged"
                            : row.reason}
                  </span>
                </li>
              </ResourceContextMenu>
            );
          })}
        </ul>
        <DialogFooter>
          {running ? (
            <Button
              size="sm"
              variant="outline"
              disabled={stopRequested}
              onClick={() => {
                stopRequestedRef.current = true;
                setPhase((previous) =>
                  previous.kind === "merging" ? { ...previous, stopRequested: true } : previous,
                );
              }}
            >
              Stop after this one
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
              {finished > 0 ? "Close" : "Cancel"}
            </Button>
          )}
          <Button
            size="sm"
            disabled={running || checking || selectedCount === 0}
            onClick={() => void run()}
          >
            <Icon name="GitMerge" aria-hidden="true" className="size-3.5" />
            {running
              ? "Merging…"
              : `Merge ${selectedCount} pull request${selectedCount === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
