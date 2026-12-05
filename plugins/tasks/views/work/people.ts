import { createContext, useContext, useMemo } from "react";
import { experimental_useProviders } from "@omnyo/plugin-sdk/app";

export function personInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

export const ProviderNamesContext = createContext<ReadonlyMap<string, string>>(
  new Map(),
);

export function useHostProviderNames(): ReadonlyMap<string, string> {
  const { providers } = experimental_useProviders();

  return useMemo(
    () =>
      new Map(providers.map((provider) => [provider.id, provider.displayName])),
    [providers],
  );
}

export function useProviderName(providerId: string | null): string | null {
  const names = useContext(ProviderNamesContext);

  if (providerId === null) return null;

  return names.get(providerId) ?? providerId;
}
