import { expect, it } from "vitest";
import { seedThreadFixture } from "../helpers/seed.js";
import { recordStatementExecutionsAsync } from "../helpers/statement-executions.js";
import { withTestHarness } from "../helpers/test-app.js";

it("reads the timeline high-water mark once for a cached latest page", async () => {
  await withTestHarness(async (harness) => {
    const { thread } = seedThreadFixture(harness);
    const url = `/api/v1/threads/${thread.id}/timeline`;
    const warm = await harness.app.request(url);
    expect(warm.status).toBe(200);
    const expected = await warm.json();

    let cached!: Response;

    const executions = await recordStatementExecutionsAsync(
      harness.deps.db.$client,
      async () => {
        cached = await harness.app.request(url);
      },
    );

    expect(cached.status, await cached.clone().text()).toBe(200);
    expect(await cached.json()).toEqual(expected);

    const highWaterMarkReads = executions.filter(
      ({ sql }) =>
        /WITH requested\(thread_id\)/.test(sql) ||
        sql ===
          'select "sequence" from "events" where "events"."thread_id" = ? order by "events"."sequence" desc limit ?',
    );

    expect(highWaterMarkReads).toHaveLength(1);
  });
});
