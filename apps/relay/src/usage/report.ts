import type { DatabaseSync } from "node:sqlite";
import type { RelayDatabase } from "../db.js";
import type { RelayLogger } from "../contracts.js";
import {
  productFeatureSchema,
  productUsageEventSchema,
} from "@omnyo/domain/usage-telemetry";
import { z } from "zod";
import { MIN_COHORT } from "./collector.js";

const featureProperties = z.object({ feature: productFeatureSchema }).strict();

const onboardingProperties =
  productUsageEventSchema.options[2].shape.properties;

const onboardingSummaryProperties =
  productUsageEventSchema.options[8].shape.properties;

const onboardingActionProperties =
  productUsageEventSchema.options[12].shape.properties;

const DAY = 86_400_000;

export async function reportUsage(
  key: string | undefined,
  db: DatabaseSync,
  accounts: RelayDatabase["sqlite"],
  now: number,
  log: RelayLogger,
  excludedUserId?: string,
  send = globalThis.fetch,
) {
  if (!key?.trim()) return;

  try {
    const exclude = excludedUserId || null;

    if (
      exclude &&
      !accounts.prepare("SELECT 1 FROM user WHERE id=?").get(exclude)
    ) {
      log.warn("usage.exclusion_missing");

      return;
    }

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
      .prepare(
        "SELECT count(*) FROM user WHERE id IS NOT ? AND created_at>=? AND created_at<?",
      )
      .pluck();

    const active = db.prepare(
      "SELECT count FROM active_weeks WHERE week_start=?",
    );

    const totals = accounts
      .prepare(`SELECT (SELECT count(*) FROM user WHERE id IS NOT ?) AS accounts,
       (SELECT count(DISTINCT user_id) FROM server WHERE revoked_at IS NULL AND user_id IS NOT ?) AS linked_accounts`)
      .get(exclude, exclude) as { accounts: number; linked_accounts: number };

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

    const featureDay = date(midnight - 2 * DAY);

    const features = db
      .prepare(`SELECT properties,subjects,count FROM product_totals
      WHERE day=? AND event='feature_used' AND subjects>=? AND json_valid(properties)`)
      .all(featureDay, MIN_COHORT)
      .flatMap((row) => {
        const parsed = featureProperties.safeParse(
          JSON.parse(String(row.properties)),
        );

        return parsed.success
          ? [
              snapshot("omnyo_feature_day", {
                day: featureDay,
                feature: parsed.data.feature,
                uses: row.count,
                contributors: row.subjects,
              }),
            ]
          : [];
      });

    const onboardingRows = db
      .prepare(`SELECT event,properties,subjects,count FROM product_totals
      WHERE day=? AND event IN ('onboarding','onboarding_summary','onboarding_action') AND subjects>=? AND json_valid(properties)`)
      .all(featureDay, MIN_COHORT)
      .flatMap((row) => {
        const raw = JSON.parse(String(row.properties)) as unknown;

        if (row.event === "onboarding") {
          const parsed = onboardingProperties.safeParse(raw);

          return parsed.success
            ? [
                snapshot("omnyo_onboarding_day", {
                  day: featureDay,
                  ...parsed.data,
                  uses: row.count,
                  contributors: row.subjects,
                }),
              ]
            : [];
        }

        if (row.event === "onboarding_summary") {
          const parsed = onboardingSummaryProperties.safeParse(raw);

          return parsed.success
            ? [
                snapshot("omnyo_onboarding_summary_day", {
                  day: featureDay,
                  ...parsed.data,
                  uses: row.count,
                  contributors: row.subjects,
                }),
              ]
            : [];
        }

        const parsed = onboardingActionProperties.safeParse(raw);

        return parsed.success
          ? [
              snapshot("omnyo_onboarding_action_day", {
                day: featureDay,
                ...parsed.data,
                uses: row.count,
                contributors: row.subjects,
              }),
            ]
          : [];
      });

    const connections = exclude
      ? db
          .prepare(
            "SELECT day,count FROM connect_days WHERE day IN (?,?) ORDER BY day",
          )
          .all(date(midnight - DAY), date(midnight))
      : [];

    if (exclude && !connections.some((row) => row.day === date(midnight))) {
      connections.push({ day: date(midnight), count: 0 });
    }

    const batch = [
      snapshot("omnyo_relay_totals", {
        ...totals,
        owner_excluded: !!exclude,
        feature_day: featureDay,
        qualifying_features: features.length,
      }),
      ...[midnight - DAY, midnight].map((start) =>
        snapshot("omnyo_site_day", {
          day: date(start),
          ...site.get(date(start)),
          owner_excluded: !!exclude,
          signups: signups.get(exclude, start, start + DAY),
        }),
      ),
      ...[week - 7 * DAY, week].map((start) =>
        snapshot("omnyo_activity_week", {
          week_start: date(start),
          active_installations: active.get(date(start))?.count ?? 0,
        }),
      ),
      ...features,
      ...onboardingRows,
      ...connections.map((row) =>
        snapshot("omnyo_connect_day", {
          day: row.day,
          connections: row.count,
          owner_excluded: true,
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
