import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { SystemConfigResponse } from "@omnyo/server-contract";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { useCachedQueryData } from "@/hooks/queries/useCachedQueryData";
import { parseCanonicalAppOrigin, resolveRouteHref } from "./route-paths";

export const CanonicalRouteOriginContext = createContext<string | null>(null);

export function AppRouteOriginProvider({ children }: { children: ReactNode }) {
  const config = useCachedQueryData<SystemConfigResponse>(
    systemConfigQueryKey(),
  );

  return (
    <CanonicalRouteOriginContext.Provider
      value={parseCanonicalAppOrigin(config?.serverUrl)}
    >
      {children}
    </CanonicalRouteOriginContext.Provider>
  );
}

export function useAppRouteHref(href: string | undefined) {
  const canonicalOrigin = useContext(CanonicalRouteOriginContext);

  return useMemo(
    () =>
      typeof window === "undefined" || href === undefined
        ? null
        : resolveRouteHref({
            currentOrigin: window.location.origin,
            canonicalOrigin,
            href,
          }),
    [canonicalOrigin, href],
  );
}
