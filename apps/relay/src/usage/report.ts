import type { DatabaseSync } from "node:sqlite";
import type { RelayDatabase } from "../db.js";
import type { RelayLogger } from "../contracts.js";

const DAY = 86_400_000;

export async function reportUsage(
  key: string | undefined,
  db: DatabaseSync,
  accounts: RelayDatabase["sqlite"],
  now: number,
  log: RelayLogger,
  send = globalThis.fetch,
) {
  if (!key?.trim()) return;

  try {
    const midnight = Math.floor(now / DAY) * DAY;
    const week = midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * DAY;
    const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

    const site = db.prepare(`SELECT
      coalesce(sum(count) FILTER (WHERE json_extract(event,'$.name')='route_view'),0) AS page_views,
      coalesce(sum(count) FILTER (WHERE json_extract(event,'$.name')='route_view' AND json_extract(event,'$.route')='home'),0) AS home_views,
      coalesce(sum(count) FILTER (WHERE json_extract(event,'$.name')='download_click' AND json_extract(event,'$.os')='mac'),0) AS mac_clicks,
      coalesce(sum(count) FILTER (WHERE json_extract(event,'$.name')='download_click' AND json_extract(event,'$.os')='windows'),0) AS windows_clicks,
      coalesce(sum(count) FILTER (WHERE json_extract(event,'$.name')='download_click' AND json_extract(event,'$.os')='linux'),0) AS linux_clicks,
      coalesce(sum(count) FILTER (WHERE json_extract(event,'$.name')='download_click' AND json_extract(event,'$.os')='android'),0) AS android_clicks,
      coalesce(sum(count) FILTER (WHERE json_extract(event,'$.name')='download_click' AND json_extract(event,'$.os')='ios'),0) AS testflight_clicks
      FROM site_days WHERE day=?`);

    const signups = accounts
      .prepare("SELECT count(*) FROM user WHERE created_at>=? AND created_at<?")
      .pluck();

    const active = db.prepare(
      "SELECT count FROM active_weeks WHERE week_start=?",
    );

    const totals = accounts
      .prepare(`SELECT (SELECT count(*) FROM user) AS accounts,
       (SELECT count(DISTINCT user_id) FROM server WHERE revoked_at IS NULL) AS linked_accounts`)
      .get() as { accounts: number; linked_accounts: number };

    const snapshot = (event: string, values: Record<string, unknown>) => ({
      event,
      properties: {
        distinct_id: "omnyo-server-totals-v1",
        $process_person_profile: false,
        $geoip_disable: true,
        $ip: "0.0.0.0",
        ...values,
      },
    });

    const batch = [
      snapshot("omnyo_relay_totals", totals),
      ...[midnight - DAY, midnight].map((start) =>
        snapshot("omnyo_site_day", {
          day: date(start),
          ...site.get(date(start)),
          signups: signups.get(start, start + DAY),
        }),
      ),
      ...[week - 7 * DAY, week].map((start) =>
        snapshot("omnyo_activity_week", {
          week_start: date(start),
          active_installations: active.get(date(start))?.count ?? 0,
        }),
      ),
    ];

    const result = await send("https://eu.i.posthog.com/batch/", {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ api_key: key.trim(), batch }),
    });

    await result.body?.cancel();

    if (!result.ok)
      log.warn("usage.export_rejected", { status: result.status });
  } catch {
    log.warn("usage.export_failed");
  }
}
