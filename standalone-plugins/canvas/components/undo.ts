import { useCallback } from "react";
import { experimental_useActionHistory } from "@omnyo/plugin-sdk/app";
import type { MutationResult } from "../contract";
import { useCanvasRpc } from "./access-data";

export function useUndoable(threadId: string) {
  const rpc = useCanvasRpc();
  const { record } = experimental_useActionHistory();

  return useCallback(
    (label: string, result: MutationResult) => {
      const { changeId } = result;

      if (changeId === null) return;

      record({
        label,
        undo: async () => {
          await rpc.call("board.undo", { threadId, changeId });
        },
        redo: async () => {
          await rpc.call("board.redo", { threadId, changeId });
        },
      });
    },
    [record, rpc, threadId],
  );
}
