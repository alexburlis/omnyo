import { ownerAudience } from "./caller";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { sourceInputSchema, type SourceInput } from "../source-contract";
import { SourceError, SourceService, type LoadedSource, type SourceLoader } from "../lib/sources";
import { sourceMigrations } from "../lib/storage";

const hosts: FakePluginHost[] = [];

const sampleData: LoadedSource = {
  columns: [
    { key: "day", label: "Day", type: "string" },
    { key: "clicks", label: "Clicks", type: "number" },
  ],
  rows: [{ day: "2026-10-31", clicks: 245 }],
};

function createFixture(loader?: SourceLoader) {
  const host = createFakePluginHost({ pluginId: "canvas" });
  hosts.push(host);
  host.api.storage.migrate(host.api.storage.database(), sourceMigrations);
  host.api.storage
    .database()
    .exec(
      "CREATE TABLE canvas_threads(thread_id TEXT PRIMARY KEY,enabled INTEGER); INSERT INTO canvas_threads VALUES('thread',1);",
    );

  return { host, sources: new SourceService(host.api, ownerAudience, loader) };
}

function makeSource(id = "search", title = "Search"): Extract<SourceInput, { provider: "json" }> {
  const result = sourceInputSchema.parse({
    id,
    title,
    provider: "json",
    config: { url: "https://api.example.com/analytics", columns: sampleData.columns },
  });

  if (result.provider !== "json") throw new Error("Expected JSON source");

  return result;
}

function deferred<Value>() {
  let resolve: (value: Value) => void = () => {};

  let reject: (reason: Error) => void = () => {};

  const promise = new Promise<Value>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

describe("SM-002 SourceService explicit lifecycle and runner state", () => {
  it("rejects refresh() after the service has been disposed", async () => {
    const { host, sources } = createFixture(async () => sampleData);
    sources.upsert("thread", makeSource());
    await host.harness.lifecycle.dispose();

    await expect(sources.refresh("thread", "search")).rejects.toThrow(SourceError);
  });

  it("aborts in-flight refresh, clears lease, and starts a fresh job on upsert", async () => {
    const firstCall = deferred<LoadedSource>();
    const secondCall = deferred<LoadedSource>();
    const signals: Array<AbortSignal | undefined> = [];
    let callCount = 0;

    const loader: SourceLoader = async (_def, _auth, signal) => {
      signals.push(signal);
      callCount += 1;

      return callCount === 1 ? firstCall.promise : secondCall.promise;
    };

    const { sources, host } = createFixture(loader);
    sources.upsert("thread", makeSource("search", "Initial"));

    const firstRefresh = sources.refresh("thread", "search");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0]?.aborted).toBe(false);

    sources.upsert("thread", makeSource("search", "Updated"));
    expect(signals[0]?.aborted).toBe(true);

    const leaseRow = host.api.storage
      .database()
      .prepare("SELECT lease_until FROM canvas_sources WHERE thread_id=? AND id=?")
      .get("thread", "search");

    expect(leaseRow).toEqual({ lease_until: 0 });

    const secondRefresh = sources.refresh("thread", "search");
    expect(secondRefresh).not.toBe(firstRefresh);
    await vi.waitFor(() => expect(signals).toHaveLength(2));

    secondCall.resolve(sampleData);
    const secondResult = await secondRefresh;
    expect(secondResult.source.status).toBe("ready");

    firstCall.resolve(sampleData);
    const firstResult = await firstRefresh;
    expect(firstResult.source.status).toBe("error");
    expect(sources.get("thread", "search")?.source.status).toBe("ready");
  });

  it("aborts in-flight refresh and clears lease on pause", async () => {
    const firstCall = deferred<LoadedSource>();
    const signals: Array<AbortSignal | undefined> = [];

    const loader: SourceLoader = async (_def, _auth, signal) => {
      signals.push(signal);

      return firstCall.promise;
    };

    const { sources, host } = createFixture(loader);
    sources.upsert("thread", makeSource());

    const refresh = sources.refresh("thread", "search");
    await vi.waitFor(() => expect(signals).toHaveLength(1));

    sources.pause("thread", "search", true);
    expect(signals[0]?.aborted).toBe(true);
    expect(
      host.api.storage
        .database()
        .prepare("SELECT lease_until FROM canvas_sources WHERE thread_id=? AND id=?")
        .get("thread", "search"),
    ).toEqual({ lease_until: 0 });

    firstCall.reject(new Error("aborted"));
    await refresh;
    expect(sources.get("thread", "search")?.source.definition.paused).toBe(true);
  });
});
