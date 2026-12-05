import { useCallback, useEffect, useRef } from "react";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { OmnyoHttpError, sdk } from "@/lib/sdk";

const EDIT_HOLD_RENEWALS_PER_LEASE = 4;

const EDIT_HOLD_RETRY_MS = 5_000;

export interface QueuedMessageEditHoldTarget {
  queuedMessageId: string;
  threadId: string;
}

export interface QueuedMessageEditSaveHandoff {
  finish: (outcome: "saved" | "failed") => void;
}

export type BeginQueuedMessageEditSave = (
  target: QueuedMessageEditHoldTarget,
) => QueuedMessageEditSaveHandoff;

interface HoldInstance {
  active: boolean;
  handedOffToSave: boolean;
  holdSucceeded: boolean;
  inFlightHolds: number;
  renewTimer: ReturnType<typeof setTimeout> | null;
  target: QueuedMessageEditHoldTarget;
}

interface UseQueuedMessageEditHoldArgs {
  queuedMessageId: string | null;
  threadId: string | null;
  onRejected: () => void;
}

export function useQueuedMessageEditHold({
  queuedMessageId,
  threadId,
  onRejected,
}: UseQueuedMessageEditHoldArgs): BeginQueuedMessageEditSave {
  const requestChainRef = useRef<Promise<void>>(Promise.resolve());
  const currentInstanceRef = useRef<HoldInstance | null>(null);

  useEffect(() => {
    if (queuedMessageId === null || threadId === null) {
      return;
    }

    const target = { queuedMessageId, threadId };

    const instance: HoldInstance = {
      active: true,
      handedOffToSave: false,
      holdSucceeded: false,
      inFlightHolds: 0,
      renewTimer: null,
      target,
    };

    currentInstanceRef.current = instance;

    const enqueue = (request: () => Promise<void>): Promise<void> => {
      const next = requestChainRef.current.then(request);
      requestChainRef.current = next.catch(() => undefined);

      return next;
    };

    const hold = () => {
      instance.renewTimer = null;
      enqueue(async () => {
        if (!instance.active) return;

        instance.inFlightHolds += 1;

        try {
          const { leaseMs } =
            await sdk.threads.queuedMessages.experimental_holdForEdit(target);

          instance.holdSucceeded = true;

          if (instance.active) {
            instance.renewTimer = setTimeout(
              hold,
              leaseMs / EDIT_HOLD_RENEWALS_PER_LEASE,
            );
          }
        } finally {
          instance.inFlightHolds -= 1;
        }
      }).catch((error: unknown) => {
        if (!instance.active) return;

        if (
          error instanceof OmnyoHttpError &&
          (error.status === 404 || error.status === 409)
        ) {
          showMutationErrorToast({
            error,
            fallbackMessage: "Failed to edit queued message",
            lifecycleOperation: "update_queued_message",
          });
          onRejected();

          return;
        }

        instance.renewTimer = setTimeout(hold, EDIT_HOLD_RETRY_MS);
      });
    };

    hold();

    return () => {
      instance.active = false;

      if (instance.renewTimer !== null) {
        clearTimeout(instance.renewTimer);
        instance.renewTimer = null;
      }

      if (currentInstanceRef.current === instance) {
        currentInstanceRef.current = null;
      }

      if (instance.handedOffToSave) {
        return;
      }

      enqueue(async () => {
        await sdk.threads.queuedMessages.experimental_releaseEditHold(target);
      }).catch(() => undefined);
    };
  }, [onRejected, queuedMessageId, threadId]);

  return useCallback<BeginQueuedMessageEditSave>((target) => {
    const instance = currentInstanceRef.current;

    if (
      instance === null ||
      instance.target.threadId !== target.threadId ||
      instance.target.queuedMessageId !== target.queuedMessageId
    ) {
      return { finish: () => {} };
    }

    instance.handedOffToSave = true;
    instance.active = false;

    if (instance.renewTimer !== null) {
      clearTimeout(instance.renewTimer);
      instance.renewTimer = null;
    }

    const holdInFlightAtSave = instance.inFlightHolds > 0;
    let settled = false;
    let resolveSave!: (outcome: "saved" | "failed") => void;

    const saveGate = new Promise<"saved" | "failed">((resolve) => {
      resolveSave = resolve;
    });

    requestChainRef.current = requestChainRef.current
      .then(() => saveGate)
      .then(async (outcome) => {
        const current = currentInstanceRef.current;

        const sameTargetReopened =
          current !== null &&
          current !== instance &&
          current.active &&
          current.target.threadId === target.threadId &&
          current.target.queuedMessageId === target.queuedMessageId;

        const needRelease =
          instance.holdSucceeded &&
          !sameTargetReopened &&
          (outcome === "failed" || holdInFlightAtSave);

        if (needRelease) {
          await sdk.threads.queuedMessages.experimental_releaseEditHold(target);
        }
      })
      .catch(() => undefined);

    return {
      finish: (outcome) => {
        if (settled) return;
        settled = true;
        resolveSave(outcome);
      },
    };
  }, []);
}
