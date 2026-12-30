import { CanvasLoadingSkeleton } from "./loading-skeleton";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRealtime, useRpc, useSdk } from "@omnyo/plugin-sdk/app";
import { experimental_errorMessage } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { LOCAL_OWNER, accessRealtimeChannel, rpcAccess, type AccessRule } from "../access-contract";
import type { CanvasRpcContract } from "../contract";
import { CanvasCacheBoundary } from "./canvas-cache";
import { readCachedCanvasViewer } from "./shared-rpc";

const accessSignal = z.object({ projectId: z.string() });

const workspace = z.object({ workspaceName: z.string().nullable().optional() });

function useCanvasResource<Value>(load: () => Promise<Value>, retainOnFailure = false) {
  const [version, setVersion] = useState(0);

  const [result, setResult] = useState<{
    load: () => Promise<Value>;
    value: Value | null;
    error: string | null;
    version: number;
  } | null>(null);

  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    let active = true;
    void load().then(
      (value) => {
        if (active) setResult({ load, value, error: null, version });
      },
      (error) => {
        if (active)
          setResult((current) => ({
            load,
            version,
            value: retainOnFailure && current?.load === load ? current.value : null,
            error: experimental_errorMessage(error),
          }));
      },
    );

    return () => {
      active = false;
    };
  }, [load, version, retainOnFailure]);

  const current =
    result?.load === load && (retainOnFailure || result.version === version) ? result : null;

  return { value: current?.value ?? null, error: current?.error ?? null, reload, epoch: version };
}

export function useCanvasViewerState() {
  const rpc = useRpc<CanvasRpcContract>();
  const sdk = useSdk();
  const load = useCallback(() => readCachedCanvasViewer(rpc, sdk), [rpc, sdk]);

  const state = useCanvasResource(load);
  useRealtime(accessRealtimeChannel, state.reload);

  return state;
}

export function useCanvasViewer() {
  return useCanvasViewerState().value;
}

export function useCanvasAccess(projectId: string) {
  const rpc = useRpc<CanvasRpcContract>();

  const load = useCallback(
    () => rpc.call("access.get", { projectId }, { pageLoad: true }),
    [rpc, projectId],
  );

  const { value, error, reload } = useCanvasResource(load);

  useRealtime(accessRealtimeChannel, (payload) => {
    const signal = accessSignal.safeParse(payload);

    if (signal.success && signal.data.projectId === projectId) reload();
  });

  return { access: value, error, reload };
}

export function useCanvasList() {
  const rpc = useRpc<CanvasRpcContract>();
  const load = useCallback(() => rpc.call("access.list", {}, { pageLoad: true }), [rpc]);
  const { value, error, reload } = useCanvasResource(load, true);
  useRealtime(accessRealtimeChannel, reload);

  return { entries: value, error, reload };
}

const accessContext = createContext<ReturnType<typeof useCanvasAccess> | null>(null);

export function CanvasAccessProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const value = useCanvasAccess(projectId);

  const access = value.access;

  if (access === null && value.error === null) {
    return createElement(CanvasLoadingSkeleton, { label: "project canvas" });
  }

  const key = JSON.stringify([
    projectId,
    access?.viewer?.userId,
    access?.viewer?.role,
    access?.viewer?.membershipGeneration,
    access?.level,
  ]);

  return createElement(
    accessContext.Provider,
    { value },
    createElement(CanvasCacheBoundary, { key, children }),
  );
}

export function useCanvasAccessState() {
  return useContext(accessContext);
}

export function useCanvasCapabilities() {
  const level = useCanvasAccessState()?.access?.level ?? null;

  return { level, edit: level === "edit" || level === "owner", owner: level === "owner" };
}

export function useCanvasRpc() {
  const rpc = useRpc<CanvasRpcContract>();
  const scope = useCanvasAccessState();
  const scoped = scope !== null;
  const access = useRef(scope?.access);
  useLayoutEffect(() => {
    access.current = scope?.access;

    return () => {
      access.current = null;
    };
  }, [scope?.access]);

  return useMemo(() => {
    if (!scoped) return rpc;

    const guarded: typeof rpc = {
      ...rpc,
      call(method, ...args) {
        const rule: AccessRule = rpcAccess[method];

        if (
          rule.kind === "read" ||
          rule.kind === "filter" ||
          rule.kind === "signedIn" ||
          rule.kind === "item"
        )
          return rpc.call(method, ...args);

        const level = access.current?.level ?? null;

        if (level === null || level === "view")
          return Promise.reject(new Error("This canvas is view only."));

        if (
          rule.kind === "workspaceOwner" &&
          (level !== "owner" || access.current?.ownerUserId !== LOCAL_OWNER)
        )
          return Promise.reject(new Error("Only the workspace owner can change data sources."));

        if (
          (rule.kind === "canvasOwner" ||
            rule.kind === "ownerChat" ||
            rule.kind === "sharing" ||
            rule.kind === "itemSharing") &&
          level !== "owner"
        )
          return Promise.reject(new Error("Only the canvas owner can do that."));

        return rpc.call(method, ...args);
      },
    };

    return guarded;
  }, [rpc, scoped]);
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
