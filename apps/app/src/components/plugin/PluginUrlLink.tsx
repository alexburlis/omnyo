import { useCallback, useMemo, type MouseEvent as ReactMouseEvent } from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  previewBindingSchema,
  type PreviewBinding,
  type PreviewListResponse,
} from "@omnyo/server-contract";
import type { UrlLinkProps } from "@omnyo/plugin-sdk";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { resolveRouteHref } from "@/lib/route-paths";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { apiClient } from "@/lib/api-server";
import {
  parseManagedPreviewHref,
  resolveManagedPreviewHref,
  type ManagedPreviewHref,
} from "@/lib/managed-preview-url";

function shouldHandleUrlClick(
  event: ReactMouseEvent<HTMLAnchorElement>,
): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.currentTarget.hasAttribute("download") ||
    event.currentTarget.hasAttribute("target")
  ) {
    return false;
  }

  return true;
}

function isCurrentAppRoute(href: string): boolean {
  return (
    typeof window !== "undefined" &&
    resolveRouteHref({ currentOrigin: window.location.origin, href }) !== null
  );
}

export function PluginUrlLink(props: UrlLinkProps) {
  const preview =
    typeof window === "undefined"
      ? null
      : parseManagedPreviewHref(props.href, window.location.origin);

  return preview === null ? (
    <PluginUrlAnchor {...props} />
  ) : (
    <PluginManagedPreviewUrlLink {...props} preview={preview} />
  );
}

function managedPreviewBindingQueryOptions(previewId: string) {
  return {
    queryKey: ["managed-preview-binding", previewId] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const response = await apiClient.previews[":previewId"].$get(
        { param: { previewId } },
        { init: { signal } },
      );

      if (!response.ok)
        throw new Error("Could not resolve the preview's computer");

      return previewBindingSchema.parse(await response.json());
    },
    staleTime: 60_000,
    retry: false,
  };
}

function findCachedPreviewBinding(
  queryClient: QueryClient,
  previewId: string,
): PreviewBinding | undefined {
  const lists = queryClient.getQueriesData<PreviewListResponse>({
    queryKey: ["managed-previews"],
  });

  for (const [, data] of lists) {
    const match = data?.previews.find((item) => item.id === previewId);

    if (match !== undefined) return match;
  }

  return undefined;
}

function PluginManagedPreviewUrlLink({
  preview,
  ...props
}: UrlLinkProps & { preview: ManagedPreviewHref }) {
  const { localDaemonHostId } = useHostDaemon();
  const queryClient = useQueryClient();

  const binding = useQuery({
    ...managedPreviewBindingQueryOptions(preview.previewId),
    enabled: localDaemonHostId !== null,
    initialData: () =>
      findCachedPreviewBinding(queryClient, preview.previewId),
  });

  const href = resolveManagedPreviewHref({
    href: props.href,
    preview,
    binding: binding.data,
    viewerHostId: localDaemonHostId,
  });

  const resolveHrefBeforeOpen = useMemo(() => {
    if (
      localDaemonHostId === null ||
      binding.data !== undefined ||
      binding.isError
    ) {
      return undefined;
    }

    return async () => {
      try {
        const resolved = await queryClient.fetchQuery(
          managedPreviewBindingQueryOptions(preview.previewId),
        );

        return resolveManagedPreviewHref({
          href: props.href,
          preview,
          binding: resolved,
          viewerHostId: localDaemonHostId,
        });
      } catch {
        return href;
      }
    };
  }, [
    binding.data,
    binding.isError,
    href,
    localDaemonHostId,
    preview,
    props.href,
    queryClient,
  ]);

  return (
    <PluginUrlAnchor
      {...props}
      href={href}
      resolveHrefBeforeOpen={resolveHrefBeforeOpen}
    />
  );
}

function PluginUrlAnchor({
  href,
  onClick,
  rel,
  resolveHrefBeforeOpen,
  target,
  ...anchorProps
}: UrlLinkProps & { resolveHrefBeforeOpen?: () => Promise<string> }) {
  const navigation = useAppNavigationHost();

  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);

      if (!shouldHandleUrlClick(event) || isCurrentAppRoute(href)) {
        return;
      }

      if (resolveHrefBeforeOpen !== undefined) {
        event.preventDefault();

        void resolveHrefBeforeOpen().then((resolvedHref) => {
          if (navigation.openUrl({ url: resolvedHref })) return;

          if (target === "_blank") {
            window.open(resolvedHref, "_blank", "noopener,noreferrer");
          } else {
            window.location.assign(resolvedHref);
          }
        });

        return;
      }

      if (!navigation.openUrl({ url: href })) {
        return;
      }

      event.preventDefault();
    },
    [href, navigation, onClick, resolveHrefBeforeOpen, target],
  );

  const normalizedTarget = target?.toLowerCase();

  const opensNewBrowsingContext =
    normalizedTarget !== undefined &&
    normalizedTarget !== "" &&
    normalizedTarget !== "_self" &&
    normalizedTarget !== "_parent" &&
    normalizedTarget !== "_top" &&
    normalizedTarget !== "_unfencedtop";

  const relTokens = rel?.split(/\s+/u).filter(Boolean) ?? [];
  const normalizedRelTokens = relTokens.map((token) => token.toLowerCase());

  const resolvedRel =
    opensNewBrowsingContext && !normalizedRelTokens.includes("opener")
      ? [
          ...relTokens,
          ...(normalizedRelTokens.includes("noopener") ? [] : ["noopener"]),
          ...(normalizedRelTokens.includes("noreferrer") ? [] : ["noreferrer"]),
        ].join(" ")
      : rel;

  if (target !== undefined) {
    return (
      <a
        {...anchorProps}
        href={href}
        target={target}
        rel={resolvedRel}
        onClick={handleClick}
      />
    );
  }

  return (
    <RouteAnchor
      {...anchorProps}
      href={href}
      rel={resolvedRel}
      onClick={handleClick}
    />
  );
}
