import type { OmnyoSdkTransport } from "./transport.js";

export interface ResolveRealtimeUrlArgs {
  transport: OmnyoSdkTransport;
}

interface WebsocketUrlFromHttpUrlArgs {
  preservePathPrefix: boolean;
  url: URL;
}

function websocketUrlFromHttpUrl(args: WebsocketUrlFromHttpUrlArgs): string {
  const websocketUrl = new URL(args.url.href);

  if (websocketUrl.protocol === "http:") {
    websocketUrl.protocol = "ws:";
  } else if (websocketUrl.protocol === "https:") {
    websocketUrl.protocol = "wss:";
  }

  websocketUrl.pathname = args.preservePathPrefix
    ? `${args.url.pathname.replace(/\/+$/u, "")}/ws`
    : "/ws";
  websocketUrl.search = "";
  websocketUrl.hash = "";

  return websocketUrl.href;
}

function absoluteHttpBaseUrl(baseUrl: string): URL | null {
  try {
    const url = new URL(baseUrl);

    if (url.protocol === "http:" || url.protocol === "https:") {
      return url;
    }

    return null;
  } catch {
    return null;
  }
}

function browserSameOriginRealtimeUrl(): string | null {
  if (typeof location === "undefined") {
    return null;
  }

  const currentUrl = new URL(location.href);

  if (currentUrl.protocol !== "http:" && currentUrl.protocol !== "https:") {
    return null;
  }

  return websocketUrlFromHttpUrl({
    preservePathPrefix: false,
    url: currentUrl,
  });
}

export function resolveRealtimeUrl(args: ResolveRealtimeUrlArgs): string {
  const { transport } = args;

  if (transport.realtimeUrl) {
    return transport.realtimeUrl;
  }

  const absoluteBaseUrl = absoluteHttpBaseUrl(transport.baseUrl);

  if (absoluteBaseUrl) {
    return websocketUrlFromHttpUrl({
      preservePathPrefix: true,
      url: absoluteBaseUrl,
    });
  }

  if (transport.runtime === "browser") {
    const sameOriginUrl = browserSameOriginRealtimeUrl();

    if (sameOriginUrl) {
      return sameOriginUrl;
    }
  }

  throw new Error(
    "Omnyo SDK realtime requires an absolute baseUrl or realtimeUrl in this runtime.",
  );
}

/**
 * Converts an HTTP(S) server URL into the matching WS(S) `/ws` endpoint URL.
 */
export function realtimeUrlForServer(serverUrl: string): string {
  const url = new URL(serverUrl);

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported server URL scheme: ${url.protocol}`);
  }

  return websocketUrlFromHttpUrl({
    preservePathPrefix: true,
    url,
  });
}
