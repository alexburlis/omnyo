import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@omnyo/plugin-sdk/app";
import { experimental_errorMessage } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { accessRealtimeChannel } from "../access-contract";
import type { CanvasRpcContract } from "../contract";
import { readCachedCanvasViewer } from "./shared-rpc";

const accessSignal = z.object({ projectId: z.string() });

const workspace = z.object({ workspaceName: z.string().nullable().optional() });

function useCanvasResource<Value>(load: () => Promise<Value>) {
  const [version, setVersion] = useState(0);

  const [result, setResult] = useState<{
    load: () => Promise<Value>;
    value: Value | null;
    error: string | null;
  } | null>(null);

  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    void load().then(
      (value) => {
        if (active) setResult({ load, value, error: null });
      },
      (error) => {
        if (active) setResult({ load, value: null, error: experimental_errorMessage(error) });
      },
    );

    return () => {
      active = false;
    };
  }, [load, version]);

  const current = result?.load === load ? result : null;

  return { value: current?.value ?? null, error: current?.error ?? null, reload };
}

export function useCanvasViewer() {
  const rpc = useRpc<CanvasRpcContract>();
  const load = useCallback(() => readCachedCanvasViewer(rpc), [rpc]);

  return useCanvasResource(load).value;
}

export function useCanvasAccess(projectId: string) {
  const rpc = useRpc<CanvasRpcContract>();
  const load = useCallback(() => rpc.call("access.get", { projectId }), [rpc, projectId]);
  const { value, error, reload } = useCanvasResource(load);

  useRealtime(accessRealtimeChannel, (payload) => {
    const signal = accessSignal.safeParse(payload);

    if (signal.success && signal.data.projectId === projectId) reload();
  });

  return { access: value, error, reload };
}

export function useCanvasList() {
  const rpc = useRpc<CanvasRpcContract>();
  const load = useCallback(() => rpc.call("access.list", {}), [rpc]);
  const { value, error, reload } = useCanvasResource(load);
  useRealtime(accessRealtimeChannel, reload);

  return { entries: value, error, reload };
}

export function useWorkspaceName(): string | null {
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    void fetch("/api/v1/team/members", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const value = workspace.safeParse(await response.json());

        if (!controller.signal.aborted && value.success) setName(value.data.workspaceName ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setName(null);
      });

    return () => controller.abort();
  }, []);

  return name;
}
