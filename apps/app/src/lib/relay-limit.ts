import { appToast } from "@/components/ui/app-toast";

const noticeId = "monthly-relay-limit";

let lastNotice: { reset: number; level: number } | undefined;

export function observeRelayLimit(response: Response): void {
  const marker = response.headers.get("x-omnyo-relay-limit");

  if (marker === null) {
    if (response.ok && lastNotice?.level === 100) {
      lastNotice = undefined;
      appToast.dismiss(noticeId);
    }

    return;
  }

  const level =
    marker === "blocked" && response.status === 429
      ? 100
      : marker === "95"
        ? 95
        : marker === "80"
          ? 80
          : 0;

  if (!level) return;
  const reset = Date.parse(response.headers.get("x-omnyo-relay-reset") ?? "");

  if (!Number.isFinite(reset) || reset <= Date.now()) return;

  if (
    lastNotice?.reset === reset &&
    lastNotice.level >= level &&
    !(lastNotice.level === 100 && response.ok)
  )
    return;
  lastNotice = { reset, level };

  const description = new Date(reset).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  if (level === 100) {
    appToast.error("Monthly relay limit reached", {
      id: noticeId,
      duration: Infinity,
      persistent: true,
      description: `Queued messages will retry automatically. The limit resets on ${description}.`,
    });
  } else {
    appToast.warning(`At least ${level}% of monthly relay traffic used`, {
      id: noticeId,
      description: `Remote access pauses at 100%. The limit resets on ${description}.`,
    });
  }
}
