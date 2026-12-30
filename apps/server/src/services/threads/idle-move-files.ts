import type { DbTransaction } from "@omnyo/db";
import type { PromptInput, Thread } from "@omnyo/domain";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";

export async function idleMoveFilePreview(
  _deps: AppDeps,
  _thread: Thread,
  _hostId: string,
): Promise<string | null> {
  return null;
}

export async function prepareIdleMoveFiles(
  _deps: AppDeps,
  _args: {
    thread: Thread;
    hostId: string;
    moveId: string;
    signal: AbortSignal;
  },
): Promise<(tx: DbTransaction) => void> {
  return () => undefined;
}

export async function idleMoveFileReferences(
  _deps: LoggedPendingInteractionWorkSessionDeps,
  _args: { thread: Thread; hostId: string; sequence: number },
): Promise<PromptInput[]> {
  return [];
}
