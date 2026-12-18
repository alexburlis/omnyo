import {
  createStartHandler,
  defaultStreamHandler,
} from "@tanstack/react-start/server";
import { parseUsageCollectorOrigin } from "@omnyo/config/usage-collector-url";

import { createDownloadAlert } from "./analytics/download-alert.server";
import { handleAnalyticsRoute } from "./analytics/server";
import { reportFatalServerError } from "./analytics/server-errors";
import {
  handlePublicMacDownloadRoute,
  onPublicMacDownloadChange,
  stopWarmPublicMacDownload,
  warmPublicMacDownload,
} from "./landing/mac-download.server";

const startFetch = createStartHandler(defaultStreamHandler);

const analyticsRouteOptions = {
  fetch: globalThis.fetch,
  downloadAlert: createDownloadAlert(
    process.env.OMNYO_DOWNLOAD_ALERT_KEY,
    globalThis.fetch,
  ),
  collectorOrigin: parseUsageCollectorOrigin(
    process.env.OMNYO_USAGE_COLLECTOR_URL,
  ),
};

async function fetch(
  request: Request,
  ...rest: Parameters<typeof startFetch> extends [Request, ...infer Tail]
    ? Tail
    : never
): Promise<Response> {
  const macDownload = await handlePublicMacDownloadRoute(request);

  if (macDownload !== null) return macDownload;

  const analytics = await handleAnalyticsRoute(request, analyticsRouteOptions);

  return analytics ?? startFetch(request, ...rest);
}

export default {
  fetch,
  reportFatalServerError,
  warm: warmPublicMacDownload,
  stopWarm: stopWarmPublicMacDownload,
  onPublicMacDownloadChange,
};
