import { BOOT_COMPACT_HEADER_NAME } from "@omnyo/config/app-surface";
import { createBrowserOmnyoSdk } from "@omnyo/sdk/browser";
import { appSurfaceRequestInit } from "@/lib/app-surface";
import { serveBootRead } from "@/lib/boot-reads";

type FetchLike = typeof fetch;

export function createPluginsClient(
  fetchImpl: FetchLike,
  options?: { bypassBootRead?: boolean },
) {
  const fetchWithAppSurface: FetchLike = (input, init) => {
    const requestInit = appSurfaceRequestInit(init);

    if (options?.bypassBootRead === true) {
      const headers = new Headers(requestInit.headers);
      headers.set(BOOT_COMPACT_HEADER_NAME, "0");
      requestInit.headers = headers;
    }

    const network = () => fetchImpl.call(globalThis, input, requestInit);

    return options?.bypassBootRead === true
      ? network()
      : (serveBootRead(input, init, network) ?? network());
  };

  return createBrowserOmnyoSdk({ fetch: fetchWithAppSurface }).plugins;
}
