import { useCallback } from "react";
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import type { TerminalForegroundResponse } from "@omnyo/server-contract";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { useCloseTerminal } from "@/hooks/queries/thread-terminal-queries";
import { OmnyoHttpError, sdk } from "@/lib/sdk";

const FOREGROUND_TIMEOUT_MS = 1_500;

export async function readTerminalForeground(
  terminalId: string,
): Promise<TerminalForegroundResponse> {
  try {
    return await sdk.terminals.foreground({
      signal: AbortSignal.timeout(FOREGROUND_TIMEOUT_MS),
      terminalId,
    });
  } catch (error) {
    if (
      error instanceof OmnyoHttpError &&
      error.code === "terminal_not_found"
    ) {
      return { state: "idle" };
    }

    return { state: "unknown" };
  }
}

interface PendingTerminalCloseConfirm {
  foreground: Exclude<TerminalForegroundResponse, { state: "idle" }>;
  resolve: (confirmed: boolean) => void;
}

const pendingTerminalCloseConfirmAtom =
  atom<PendingTerminalCloseConfirm | null>(null);

/** One session can appear in the composer and side panel simultaneously. */
const endingSessionsAtom = atom<ReadonlySet<string>>(new Set<string>());

export function useTerminalClosePending(terminalId: string | undefined) {
  const ending = useAtomValue(endingSessionsAtom);

  return terminalId !== undefined && ending.has(terminalId);
}

export interface TerminalCloseGuardOptions {
  onBeforeClose?: () => void;
  onRollback?: () => void;
}

export function useGuardedTerminalClose(): (
  terminalId: string,
  options?: TerminalCloseGuardOptions,
) => Promise<boolean> {
  const store = useStore();
  const setPending = useSetAtom(pendingTerminalCloseConfirmAtom);
  const { mutateAsync: closeTerminal } = useCloseTerminal();

  return useCallback(
    async (terminalId: string, options?: TerminalCloseGuardOptions) => {
      const ending = store.get(endingSessionsAtom);

      if (ending.has(terminalId)) return false;
      store.set(endingSessionsAtom, new Set(ending).add(terminalId));

      try {
        const foreground = await readTerminalForeground(terminalId);

        if (foreground.state !== "idle") {
          const confirmed = await new Promise<boolean>((resolve) =>
            setPending((current) => {
              if (current !== null) {
                resolve(false);

                return current;
              }

              return { foreground, resolve };
            }),
          );

          if (!confirmed) return false;
        }

        options?.onBeforeClose?.();

        try {
          await closeTerminal({ mode: "force", terminalId });
        } catch (error) {
          options?.onRollback?.();
          throw error;
        }

        return true;
      } finally {
        store.set(endingSessionsAtom, (current) => {
          const next = new Set(current);
          next.delete(terminalId);

          return next;
        });
      }
    },
    [closeTerminal, setPending, store],
  );
}

export function terminalCloseConfirmDescription(
  foreground: PendingTerminalCloseConfirm["foreground"],
): string {
  if (foreground.state === "unknown") {
    return "Anything still running in it will stop.";
  }

  return foreground.command === null
    ? "A command is still running. Ending the session stops it."
    : `${foreground.command} is still running. Ending the session stops it.`;
}

export function TerminalCloseConfirmHost() {
  const [pending, setPending] = useAtom(pendingTerminalCloseConfirmAtom);

  const settle = (confirmed: boolean) => {
    pending?.resolve(confirmed);
    setPending(null);
  };

  return (
    <ConfirmDeleteDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
    >
      {pending ? (
        <ConfirmDeleteDialogContent
          intent="consequence"
          title="End terminal session?"
          description={terminalCloseConfirmDescription(pending.foreground)}
          confirmLabel="End session"
          pending={false}
          onConfirm={() => settle(true)}
          onCancel={() => settle(false)}
        />
      ) : null}
    </ConfirmDeleteDialog>
  );
}
