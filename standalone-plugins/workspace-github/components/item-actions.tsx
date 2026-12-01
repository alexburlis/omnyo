import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc, type PluginRpcResult } from "@omnyo/plugin-sdk/app";
import { assertNever } from "../assert-never.js";
import type { githubRpcContract } from "../server.js";
import { toast } from "sonner";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";

type Actions = PluginRpcResult<(typeof githubRpcContract)["itemActions"]>;

type MergeMethod = Actions["mergeMethods"][number];

const methodNames: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

type ItemActionsState =
  | { kind: "loading"; requestId: number }
  | { kind: "load_failed"; error: string }
  | { kind: "ready"; actions: Actions; method: MergeMethod }
  | { kind: "rechecking_merge"; actions: Actions; method: MergeMethod; requestId: number }
  | {
      kind: "confirming_merge";
      actions: Actions;
      method: MergeMethod;
      mergeError: string | null;
    }
  | { kind: "merging"; actions: Actions; method: MergeMethod; requestId: number }
  | { kind: "changing_state"; actions: Actions; method: MergeMethod };

function actionsOf(ui: ItemActionsState): Actions | null {
  switch (ui.kind) {
    case "loading":
    case "load_failed":
      return null;
    case "ready":
    case "rechecking_merge":
    case "confirming_merge":
    case "merging":
    case "changing_state":
      return ui.actions;
    default:
      return assertNever(ui);
  }
}

export function ItemActions({
  kind,
  repo,
  number,
  state,
  onChanged,
  summary = [],
}: {
  kind: "issue" | "pr";
  repo: string;
  number: number;
  state: string;
  onChanged: () => void;
  summary?: string[];
}) {
  const rpc = useRpc<typeof githubRpcContract>();
  const requestSeqRef = useRef(0);
  const [ui, setUi] = useState<ItemActionsState>(() => ({ kind: "loading", requestId: 0 }));

  const reloadActions = useCallback(
    async (preferredMethod: MergeMethod) => {
      const requestId = ++requestSeqRef.current;

      try {
        const result = await rpc.call("itemActions", { kind, repo, number });

        if (requestSeqRef.current !== requestId) return;

        const method = result.mergeMethods.includes(preferredMethod)
          ? preferredMethod
          : (result.mergeMethods[0] ?? "squash");

        setUi({ kind: "ready", actions: result, method });
      } catch {}
    },
    [rpc, kind, repo, number],
  );

  useEffect(() => {
    const requestId = ++requestSeqRef.current;
    setUi({ kind: "loading", requestId });
    rpc.call("itemActions", { kind, repo, number }).then(
      (result) => {
        if (requestSeqRef.current !== requestId) return;
        setUi({
          kind: "ready",
          actions: result,
          method: result.mergeMethods[0] ?? "squash",
        });
      },
      (failure) => {
        if (requestSeqRef.current !== requestId) return;
        setUi({
          kind: "load_failed",
          error: failure instanceof Error ? failure.message : "Could not check GitHub permissions.",
        });
      },
    );

    return () => {
      requestSeqRef.current += 1;
    };
  }, [rpc, kind, repo, number, state]);

  const merge = async () => {
    if (ui.kind !== "confirming_merge") return;

    const headOid = ui.actions.headOid;

    if (headOid === null) {
      setUi({ ...ui, mergeError: "Reload the pull request before merging." });

      return;
    }

    const requestId = ++requestSeqRef.current;
    const chosenMethod = ui.method;
    const currentActions = ui.actions;
    setUi({ kind: "merging", actions: currentActions, method: chosenMethod, requestId });

    try {
      await rpc.call("mergePull", {
        repo,
        number,
        method: chosenMethod,
        headOid,
      });

      if (requestSeqRef.current !== requestId) return;
      toast.success(`#${number} merged`);
      setUi({ kind: "ready", actions: currentActions, method: chosenMethod });
      onChanged();
      void reloadActions(chosenMethod);
    } catch (failure) {
      if (requestSeqRef.current !== requestId) return;

      const message =
        failure instanceof Error ? failure.message : "GitHub could not complete this action.";

      try {
        const refreshed = await rpc.call("itemActions", { kind, repo, number });

        if (requestSeqRef.current !== requestId) return;

        const preservedMethod = refreshed.mergeMethods.includes(chosenMethod)
          ? chosenMethod
          : (refreshed.mergeMethods[0] ?? chosenMethod);

        setUi({
          kind: "confirming_merge",
          actions: refreshed,
          method: preservedMethod,
          mergeError: message,
        });
      } catch {
        if (requestSeqRef.current !== requestId) return;
        setUi({
          kind: "confirming_merge",
          actions: currentActions,
          method: chosenMethod,
          mergeError: message,
        });
      }
    }
  };

  const openMerge = () => {
    if (ui.kind !== "ready" || !ui.actions.canMerge) return;
    const requestId = ++requestSeqRef.current;
    const prevMethod = ui.method;
    setUi({ kind: "rechecking_merge", actions: ui.actions, method: prevMethod, requestId });
    rpc.call("itemActions", { kind, repo, number }).then(
      (result) => {
        if (requestSeqRef.current !== requestId) return;

        const nextMethod = result.mergeMethods.includes(prevMethod)
          ? prevMethod
          : (result.mergeMethods[0] ?? "squash");

        if (result.canMerge) {
          setUi({
            kind: "confirming_merge",
            actions: result,
            method: nextMethod,
            mergeError: null,
          });
        } else {
          setUi({ kind: "ready", actions: result, method: nextMethod });
        }
      },
      (failure) => {
        if (requestSeqRef.current !== requestId) return;
        setUi({
          kind: "load_failed",
          error: failure instanceof Error ? failure.message : "Could not check GitHub permissions.",
        });
      },
    );
  };

  const actions = actionsOf(ui);
  const busy = ui.kind === "rechecking_merge" || ui.kind === "merging";
  const canChangeState = state === "CLOSED" ? actions?.canReopen : actions?.canClose;
  const stateLabel = state === "CLOSED" ? "Reopen" : "Close";
  const noun = kind === "pr" ? "pull request" : "issue";
  const mergeable = kind === "pr" && state !== "CLOSED" && state !== "MERGED";
  const mergeDialogOpen = ui.kind === "confirming_merge" || ui.kind === "merging";

  const activeMethod =
    ui.kind === "confirming_merge" || ui.kind === "merging" ? ui.method : "squash";

  const mergeError = ui.kind === "confirming_merge" ? ui.mergeError : null;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {state !== "MERGED" ? (
        <div className="flex flex-wrap gap-2">
          {mergeable ? (
            <Button
              size="sm"
              variant="outline"
              className={
                actions?.canMerge === true
                  ? "h-8 gap-1.5 border-success/45 text-success-foreground dark:text-success hover:bg-success/10"
                  : "h-8 gap-1.5"
              }
              aria-label="Merge pull request"
              disabled={busy || !actions?.canMerge}
              onClick={openMerge}
            >
              <Icon name="GitMerge" aria-hidden="true" className="size-3.5" />
              Merge
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            className="h-8 text-muted-foreground"
            aria-label={`${stateLabel} ${noun}`}
            disabled={busy || !canChangeState}
            onClick={() => {
              if (ui.kind === "ready") {
                setUi({ kind: "changing_state", actions: ui.actions, method: ui.method });
              }
            }}
          >
            {`${stateLabel}…`}
          </Button>
        </div>
      ) : null}
      {ui.kind === "loading" ? (
        <p className="text-xs text-subtle-foreground">Checking GitHub permissions…</p>
      ) : null}
      {actions !== null && state !== "MERGED" && !canChangeState ? (
        <p className="text-xs text-subtle-foreground">
          Your GitHub account cannot {stateLabel.toLowerCase()} this {noun}.
        </p>
      ) : null}
      {mergeable && actions?.mergeBlockReason ? (
        <p className="flex items-start gap-1.5 text-xs text-subtle-foreground">
          <Icon name="Lock" aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          {actions.mergeBlockReason}
        </p>
      ) : null}
      <Dialog
        open={mergeDialogOpen}
        onOpenChange={(next) => {
          if (!next && ui.kind === "confirming_merge") {
            setUi({ kind: "ready", actions: ui.actions, method: ui.method });
          }
        }}
      >
        <DialogContent hideCloseButton className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Merge pull request #{number}?</DialogTitle>
            <DialogDescription>{repo}</DialogDescription>
          </DialogHeader>
          {summary.length > 0 ? (
            <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
              {summary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          <p className="font-mono text-xs text-muted-foreground">
            Commit {actions?.headOid?.slice(0, 7)}
          </p>
          <Select
            value={activeMethod}
            onValueChange={(value) => {
              if (ui.kind !== "confirming_merge") return;
              const allowed = ui.actions.mergeMethods.find((entry) => entry === value);

              if (allowed) setUi({ ...ui, method: allowed });
            }}
            disabled={ui.kind === "merging"}
          >
            <SelectTrigger aria-label="Merge method">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(actions?.mergeMethods ?? []).map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {methodNames[entry]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {mergeError !== null ? (
            <p role="alert" className="text-sm text-destructive-text">
              {mergeError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={ui.kind === "merging"}
              onClick={() => {
                if (ui.kind === "confirming_merge") {
                  setUi({ kind: "ready", actions: ui.actions, method: ui.method });
                }
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={ui.kind !== "confirming_merge"}
              onClick={() => void merge()}
            >
              {ui.kind === "merging" ? "Merging…" : "Confirm merge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {ui.kind === "load_failed" ? (
        <p role="alert" className="text-sm text-destructive-text">
          {ui.error}
        </p>
      ) : null}
      <StateChangeDialog
        kind={kind}
        repo={repo}
        number={number}
        state={state}
        open={ui.kind === "changing_state"}
        onOpenChange={(next) => {
          if (!next && ui.kind === "changing_state") {
            setUi({ kind: "ready", actions: ui.actions, method: ui.method });
          }
        }}
        onChanged={() => {
          const preferred = ui.kind === "changing_state" ? ui.method : "squash";
          onChanged();
          void reloadActions(preferred);
        }}
      />
    </div>
  );
}

type StateChangeState =
  | { kind: "closed" }
  | { kind: "checking"; requestId: number }
  | { kind: "check_failed"; error: string }
  | { kind: "denied" }
  | { kind: "ready"; error: string | null }
  | { kind: "submitting"; requestId: number };

export function StateChangeDialog({
  kind,
  repo,
  number,
  state,
  open,
  onOpenChange,
  onChanged,
}: {
  kind: "issue" | "pr";
  repo: string;
  number: number;
  state: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}) {
  const rpc = useRpc<typeof githubRpcContract>();
  const requestSeqRef = useRef(0);
  const [dialogState, setDialogState] = useState<StateChangeState>({ kind: "closed" });
  const reopen = state === "CLOSED";
  const verb = reopen ? "Reopen" : "Close";
  const noun = kind === "pr" ? "pull request" : "issue";

  useEffect(() => {
    if (!open) {
      requestSeqRef.current += 1;
      setDialogState({ kind: "closed" });

      return;
    }

    const requestId = ++requestSeqRef.current;
    setDialogState({ kind: "checking", requestId });
    rpc.call("itemActions", { kind, repo, number }).then(
      (result) => {
        if (requestSeqRef.current !== requestId) return;
        const allowed = reopen ? result.canReopen : result.canClose;
        setDialogState(allowed ? { kind: "ready", error: null } : { kind: "denied" });
      },
      (failure) => {
        if (requestSeqRef.current !== requestId) return;
        setDialogState({
          kind: "check_failed",
          error: failure instanceof Error ? failure.message : "Could not check GitHub permissions.",
        });
      },
    );

    return () => {
      requestSeqRef.current += 1;
    };
  }, [rpc, open, kind, repo, number, reopen]);

  const confirm = async () => {
    if (dialogState.kind !== "ready") return;
    const requestId = ++requestSeqRef.current;
    setDialogState({ kind: "submitting", requestId });

    try {
      await rpc.call(kind === "pr" ? "setPullState" : "setIssueState", {
        repo,
        number,
        state: reopen ? "open" : "closed",
      });

      if (requestSeqRef.current !== requestId) return;
      toast.success(reopen ? `#${number} reopened` : `#${number} closed`);
      onOpenChange(false);
      onChanged?.();
    } catch (failure) {
      if (requestSeqRef.current !== requestId) return;
      setDialogState({
        kind: "ready",
        error:
          failure instanceof Error ? failure.message : "GitHub could not complete this action.",
      });
    }
  };

  const busy = dialogState.kind === "submitting";

  const errorMessage =
    dialogState.kind === "check_failed"
      ? dialogState.error
      : dialogState.kind === "ready"
        ? dialogState.error
        : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent hideCloseButton className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {verb} {noun} #{number}?
          </DialogTitle>
          <DialogDescription>{repo}</DialogDescription>
        </DialogHeader>
        {dialogState.kind === "checking" ? (
          <p className="text-xs text-muted-foreground">Checking GitHub permissions…</p>
        ) : null}
        {dialogState.kind === "denied" ? (
          <p className="text-xs text-muted-foreground">
            Your GitHub account cannot {verb.toLowerCase()} this {noun}.
          </p>
        ) : null}
        {errorMessage !== null ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage}
          </p>
        ) : null}
        <DialogFooter>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={dialogState.kind !== "ready"} onClick={() => void confirm()}>
            {busy ? "Working…" : `${verb} ${noun}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
