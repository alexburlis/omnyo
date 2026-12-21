import { useRef, useState, type ReactNode } from "react";
import {
  getProjectPathValidationMessage,
  normalizeProjectPathInput,
} from "@omnyo/domain";
import {
  threadCheckoutRecoveryRequestSchema,
  type CheckoutDecision,
  type ThreadCheckoutRecoveryRequest,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import { useCheckoutDecision } from "@/hooks/queries/host-queries";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

export type CheckoutConfirmation = Omit<
  ThreadCheckoutRecoveryRequest,
  "provisioningId"
>;

type Destination =
  | { kind: "committed"; path?: string }
  | { kind: "editing"; path?: string; draft: string };

function checkoutAction(decision: CheckoutDecision) {
  switch (decision.state) {
    case "registered":
      return {
        label: "Use registered checkout",
        choice: "registered",
      } as const;
    case "can-clone":
      return { label: "Clone & continue", choice: "clone" } as const;
    case "adopt":
      return decision.staged || decision.unstaged || decision.untracked
        ? ({ label: "Use with local changes", choice: "adopt-dirty" } as const)
        : ({ label: "Use existing checkout", choice: "adopt" } as const);
    case "blocked":
    case "busy":
    case "offline":
    case "conflict":
      return null;
  }
}

export function CheckoutDecisionForm({
  projectId,
  hostId,
  initialPath,
  selectedFolder,
  provisioningId,
  missingInputs = [],
  pending,
  error,
  reset,
  confirm,
  cancel,
}: {
  projectId: string;
  hostId: string;
  initialPath?: string;
  selectedFolder?: string | null;
  provisioningId?: string;
  missingInputs?: string[];
  pending: boolean;
  error: string | null;
  reset: () => void;
  confirm: (selection: CheckoutConfirmation) => void;
  cancel?: () => void;
}) {
  const [destination, setDestination] = useState<Destination>({
    kind: "committed",
    path: initialPath,
  });

  const [mapping, setMapping] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );

  const submitted = useRef<string | null>(null);
  const editing = destination.kind === "editing";
  const path = selectedFolder === undefined ? destination.path : selectedFolder;
  const invalid = path ? getProjectPathValidationMessage(path) : null;
  const enabled = !editing && path !== null && !invalid;

  const { query, reconnecting } = useCheckoutDecision(
    { projectId, hostId, targetPath: path ?? undefined, provisioningId },
    enabled,
  );

  const checking = query.isFetching || query.isPending;

  const decision =
    enabled && !checking && !query.isError && !reconnecting && !query.isPaused
      ? query.data
      : undefined;

  const action =
    decision && !error && !pending ? checkoutAction(decision) : null;

  const displayPath = decision?.path || path;

  const mappings = missingInputs.map((from) => ({
    from,
    to: mapping.get(from)?.trim() ?? "",
  }));

  const mapped =
    mappings.length === 0 ||
    threadCheckoutRecoveryRequestSchema.shape.inputMappings.safeParse(mappings)
      .success;

  function commit(value: string) {
    const normalized = normalizeProjectPathInput(value);

    if (pending || !normalized) return;
    submitted.current = null;
    reset();
    setDestination({ kind: "committed", path: normalized });
    setMapping(new Map());
  }

  function submit() {
    if (
      pending ||
      !action ||
      !decision ||
      !("decisionId" in decision) ||
      !mapped ||
      submitted.current === decision.decisionId
    )
      return;

    submitted.current = decision.decisionId;
    confirm({
      choice: action.choice,
      decisionId: decision.decisionId,
      targetPath: decision.path,
      ...(mappings.length ? { inputMappings: mappings } : {}),
    });
  }

  let status: ReactNode = null;

  if (reconnecting || query.isPaused) {
    status = "Waiting for a connection. Recheck when online.";
  } else if (invalid) {
    status = invalid;
  } else if (enabled && checking) {
    status = "Checking checkout…";
  } else if (enabled && query.isError) {
    status = getMutationErrorMessage({
      error: query.error,
      fallbackMessage: "Couldn’t check this folder.",
    });
  } else if (decision && "message" in decision) {
    status = decision.message;
  } else if (decision?.state === "adopt") {
    status = (
      <>
        <p>
          {decision.branch} · {decision.commit}
        </p>
        <p>
          {decision.staged} staged · {decision.unstaged} unstaged ·{" "}
          {decision.untracked} untracked
        </p>
      </>
    );
  }

  const body = (
    <>
      {editing ? (
        <div className="flex min-w-0 items-center gap-1">
          <Input
            aria-label="Clone destination"
            className="h-7 min-w-0 flex-1 text-xs"
            value={destination.draft}
            autoFocus
            placeholder="Absolute folder path"
            onChange={(event) =>
              setDestination({ ...destination, draft: event.target.value })
            }
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit(destination.draft);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDestination({ kind: "committed", path: destination.path });
              }
            }}
          />
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!destination.draft.trim()}
            onClick={() => commit(destination.draft)}
          >
            Check
          </Button>
        </div>
      ) : (
        <p className="wrap-anywhere text-xs">
          <span>
            {displayPath ??
              (path === null ? "Choose a folder" : "Default folder")}
          </span>{" "}
          {selectedFolder === undefined ? (
            <button
              type="button"
              className="text-primary hover:underline"
              disabled={pending}
              onClick={() => {
                reset();
                setDestination({
                  kind: "editing",
                  path: destination.path,
                  draft: displayPath ?? "",
                });
              }}
            >
              change
            </button>
          ) : null}
        </p>
      )}
      <div
        role="status"
        className="wrap-anywhere text-xs text-muted-foreground"
      >
        {status}
      </div>
      {pending ? <p role="status">Setting up checkout…</p> : null}
      {error ? (
        <p role="alert" className="wrap-anywhere text-sm text-destructive-text">
          {error}
        </p>
      ) : null}
      {decision && selectedFolder === undefined ? (
        <div className="flex flex-wrap gap-2">
          {[decision.registeredPath, decision.suggestedPath].map(
            (alternative, index) =>
              alternative && alternative !== displayPath ? (
                <Button
                  key={alternative}
                  type="button"
                  variant="outline"
                  size="xs"
                  className="h-auto max-w-full whitespace-normal wrap-anywhere"
                  disabled={pending}
                  onClick={() => commit(alternative)}
                >
                  {index ? "Check" : "Check registered checkout"} {alternative}
                </Button>
              ) : null,
          )}
        </div>
      ) : null}
      {missingInputs.length > 0 ? (
        <div className="space-y-1">
          <p>
            These files are missing on this machine. Enter their paths inside
            the checkout.
          </p>
          {missingInputs.map((from) => (
            <label key={from} className="block wrap-anywhere">
              {from}
              <Input
                value={mapping.get(from) ?? ""}
                placeholder="docs/file.md"
                disabled={pending}
                onChange={(event) =>
                  setMapping(new Map(mapping).set(from, event.target.value))
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                }}
              />
            </label>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {cancel ? (
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={cancel}
          >
            Cancel
          </Button>
        ) : null}
        {enabled && !checking && !reconnecting ? (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              reset();
              submitted.current = null;
              void query.refetch();
            }}
          >
            Recheck
          </Button>
        ) : null}
        {action ? (
          <Button
            type={cancel ? "submit" : "button"}
            disabled={pending || !mapped}
            className="h-auto max-w-full whitespace-normal"
            onClick={cancel ? undefined : submit}
          >
            {action.label}
          </Button>
        ) : null}
      </div>
    </>
  );

  return cancel ? (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {body}
    </form>
  ) : (
    <div className="space-y-2 text-xs">{body}</div>
  );
}
