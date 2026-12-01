import { useCallback, useEffect, useRef, useState } from "react";

import { errorFromCatch, newRequestId, type SmError, useSmClient } from "../data/client.js";
import type { ControlOperation, InstanceView } from "../data/contract.js";
import { useQueryStore } from "../data/query.js";

export type ControlLifecycle =
  | { kind: "idle"; instanceId: string; error: SmError | null }
  | { kind: "pending"; instanceId: string; operation: ControlOperation["kind"] };

export interface ControlState {
  pending: ControlOperation["kind"] | null;
  error: SmError | null;
  run(operation: ControlOperation): Promise<boolean>;
  clearError(): void;
}

function operationKey(operation: ControlOperation): string {
  return JSON.stringify(operation);
}

export function useControl(instance: InstanceView): ControlState {
  const client = useSmClient();
  const store = useQueryStore();

  const [lifecycle, setLifecycle] = useState<ControlLifecycle>(() => ({
    kind: "idle",
    instanceId: instance.instanceId,
    error: null,
  }));

  const activeLifecycle: ControlLifecycle =
    lifecycle.instanceId === instance.instanceId
      ? lifecycle
      : { kind: "idle", instanceId: instance.instanceId, error: null };

  const lifecycleRef = useRef(activeLifecycle);
  lifecycleRef.current = activeLifecycle;

  const scopeRef = useRef({
    instanceId: instance.instanceId,
    controlRevision: instance.controlRevision,
    requestIds: new Map<string, string>(),
  });

  if (
    scopeRef.current.instanceId !== instance.instanceId ||
    scopeRef.current.controlRevision !== instance.controlRevision
  ) {
    scopeRef.current = {
      instanceId: instance.instanceId,
      controlRevision: instance.controlRevision,
      requestIds: new Map<string, string>(),
    };
  }

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(
    async (operation: ControlOperation) => {
      if (lifecycleRef.current.kind === "pending") return false;

      const scope = scopeRef.current;
      const key = operationKey(operation);
      const requestId = scope.requestIds.get(key) ?? newRequestId();
      scope.requestIds.set(key, requestId);

      const pendingState: ControlLifecycle = {
        kind: "pending",
        instanceId: instance.instanceId,
        operation: operation.kind,
      };

      lifecycleRef.current = pendingState;
      setLifecycle(pendingState);

      try {
        const view = await client.call("sm_instance_control", {
          instanceId: instance.instanceId,
          expectedControlRevision: instance.controlRevision,
          operation,
          requestId,
        });

        scope.requestIds.delete(key);

        if (mountedRef.current) {
          setLifecycle({ kind: "idle", instanceId: instance.instanceId, error: null });
        }

        store.set(`instance:${instance.instanceId}`, view);
        store.refetchMatching("attention:");
        store.refetchMatching("machines:");

        return true;
      } catch (caught) {
        const failure = errorFromCatch(caught instanceof Error ? caught : null);

        if (failure.code === "REVISION_CONFLICT" || failure.code === "STALE_ENTRY") {
          scope.requestIds.delete(key);
          void store.fetch(`instance:${instance.instanceId}`);
        }

        if (mountedRef.current) {
          setLifecycle({ kind: "idle", instanceId: instance.instanceId, error: failure });
        }

        return false;
      }
    },
    [client, instance.controlRevision, instance.instanceId, store],
  );

  const clearError = useCallback(() => {
    setLifecycle((previous) =>
      previous.kind === "idle" ? { ...previous, error: null } : previous,
    );
  }, []);

  return {
    pending: activeLifecycle.kind === "pending" ? activeLifecycle.operation : null,
    error: activeLifecycle.kind === "idle" ? activeLifecycle.error : null,
    run,
    clearError,
  };
}
