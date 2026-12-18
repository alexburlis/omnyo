import { DatabaseSync } from "node:sqlite";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { createUsageCollector } from "./collector.js";
import { reportUsage } from "./report.js";

it("exports latest fixed totals across UTC day and week boundaries, never raw values", async () => {
  const db = new DatabaseSync(":memory:");
  const accounts = new Database(":memory:");
  const now = Date.parse("2026-12-14T00:01Z");

  try {
    const collector = createUsageCollector(db, () => now);
    collector.recordConnectSession();
    collector.recordConnectSession();
    db.exec(`INSERT INTO active_weeks VALUES ('2026-12-07',4);
 INSERT INTO site_days VALUES('2026-12-13','{"name":"download_click","os":"linux"}',2),('2026-12-14','{"name":"route_view","route":"home"}',3),('2026-12-14','{"name":"download_click","os":"ios"}',1);
 INSERT INTO product_totals VALUES
 ('2026-12-12','feature_used','{"feature":"chat"}',10,25),
 ('2026-12-12','feature_used','{"feature":"terminal"}',9,98),
 ('2026-12-12','feature_used','{"feature":"private"}',20,24),
 ('2026-12-12','feature_used','{"feature":"plugin","extra":"private"}',10,20),
 ('2026-12-13','feature_used','{"feature":"terminal"}',11,30);
 INSERT INTO product_days VALUES ('2026-12-14','private-subject','activity','{}',1)`);
    accounts.exec(`CREATE TABLE user(id TEXT,created_at INTEGER,email TEXT);
 INSERT INTO user VALUES ('private-id',${now},'private-mail'), ('private-owner',${now},'private-mail');
 CREATE TABLE server(user_id TEXT,revoked_at INTEGER);
 INSERT INTO server VALUES ('private-id',null),('private-id',null),('private-other',1),('private-owner',null)`);
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const send = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(null, { status: 503 }));

    await reportUsage(undefined, db, accounts, now, log, undefined, send);
    expect(send).not.toHaveBeenCalled();
    await reportUsage(
      "project",
      db,
      accounts,
      now,
      log,
      "private-missing",
      send,
    );
    expect(send).not.toHaveBeenCalled();
    await reportUsage("project", db, accounts, now, log, "private-owner", send);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, opts] = send.mock.calls[0]!;
    expect(url).toBe("https://eu.i.posthog.com/batch/");
    expect(opts?.redirect).toBe("error");
    expect(opts?.body).not.toContain("private");
    const { batch } = JSON.parse(String(opts?.body));
    expect(batch).toHaveLength(7);

    for (const item of batch)
      expect(item.properties).toMatchObject({
        $geoip_disable: true,
        $ip: "0.0.0.0",
        $process_person_profile: false,
        distinct_id: "omnyo-server-totals-v1",
      });
    expect(batch[0].properties).toMatchObject({
      owner_excluded: true,
      accounts: 1,
      linked_accounts: 1,
    });
    expect(batch[1].properties).toMatchObject({ linux_clicks: 2, signups: 0 });
    expect(batch[2].properties).toMatchObject({
      home_views: 3,
      page_views: 3,
      testflight_clicks: 1,
      signups: 1,
    });
    expect(batch[3].properties.active_installations).toBe(4);
    expect(batch[4].properties.active_installations).toBe(0);
    expect(batch[5]).toMatchObject({
      event: "omnyo_feature_day",
      properties: {
        day: "2026-12-12",
        feature: "chat",
        uses: 25,
        contributors: 10,
      },
    });
    expect(batch[6]).toMatchObject({
      event: "omnyo_connect_day",
      properties: { day: "2026-12-14", connections: 2 },
    });
    expect(batch[0].properties).toMatchObject({
      feature_day: "2026-12-12",
      qualifying_features: 1,
    });
    expect(log.warn).toHaveBeenCalledWith("usage.export_rejected", {
      status: 503,
    });

    const tomorrow = now + 86_400_000;
    await reportUsage(
      "project",
      db,
      accounts,
      tomorrow,
      log,
      "private-owner",
      send,
    );
    const next = JSON.parse(String(send.mock.calls[1]![1]?.body)).batch;
    expect(next.slice(-2)).toMatchObject([
      {
        event: "omnyo_connect_day",
        properties: { day: "2026-12-14", connections: 2 },
      },
      {
        event: "omnyo_connect_day",
        properties: { day: "2026-12-15", connections: 0 },
      },
    ]);

    await reportUsage("project", db, accounts, tomorrow, log, undefined, send);
    const legacy = JSON.parse(String(send.mock.calls[2]![1]?.body)).batch;
    expect(legacy[0].properties).toMatchObject({
      accounts: 2,
      owner_excluded: false,
    });
    expect(legacy).not.toContainEqual(
      expect.objectContaining({ event: "omnyo_connect_day" }),
    );
  } finally {
    db.close();
    accounts.close();
  }
});
