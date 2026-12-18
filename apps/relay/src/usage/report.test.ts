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
    createUsageCollector(db, () => now);
    db.exec(`INSERT INTO active_weeks VALUES ('2026-12-07',4);
 INSERT INTO site_days VALUES('2026-12-13','{"name":"download_click","os":"linux"}',2),('2026-12-14','{"name":"route_view","route":"home"}',3),('2026-12-14','{"name":"download_click","os":"ios"}',1);
 INSERT INTO product_days VALUES ('2026-12-14','private-subject','activity','{}',1)`);
    accounts.exec(`CREATE TABLE user(created_at INTEGER,email TEXT);
 INSERT INTO user VALUES (${now},'private-mail');
 CREATE TABLE server(user_id TEXT,revoked_at INTEGER);
 INSERT INTO server VALUES ('private-id',null),('private-id',null),('private-other',1)`);
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 503 }));

    await reportUsage(undefined, db, accounts, now, log, send);
    expect(send).not.toHaveBeenCalled();
    await reportUsage("project", db, accounts, now, log, send);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, opts] = send.mock.calls[0]!;
    expect(url).toBe("https://eu.i.posthog.com/batch/");
    expect(opts?.redirect).toBe("error");
    expect(opts?.body).not.toContain("private");
    const { batch } = JSON.parse(String(opts?.body));
    expect(batch).toHaveLength(5);

    for (const item of batch)
      expect(item.properties).toMatchObject({
        $geoip_disable: true,
        $ip: "0.0.0.0",
        $process_person_profile: false,
        distinct_id: "omnyo-server-totals-v1",
      });
    expect(batch[0].properties).toMatchObject({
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
    expect(log.warn).toHaveBeenCalledWith("usage.export_rejected", {
      status: 503,
    });
  } finally {
    db.close();
    accounts.close();
  }
});
