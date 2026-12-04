import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFileCertificateStore } from "../acme.js";
import type { RelayLogger } from "../contracts.js";
import { type RunningRelay, startRelay } from "../main.js";
import { sourceMigrationDirectories } from "../migrations.js";

const BASE_DOMAIN = "omnyo.localhost";

const noopLog: RelayLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

async function freePort(): Promise<number> {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");

  return port;
}

function sendMetricRequest(
  relayPort: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: relayPort,
        method: options.method ?? "POST",
        path,
        headers: {
          host: `${BASE_DOMAIN}:${relayPort}`,
          ...options.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );

    request.on("error", reject);
    request.end(options.body);
  });
}

describe("relay metrics mount", () => {
  let directory: string;
  let relayPort: number;
  let relay: RunningRelay;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "relay-metrics-"));
    relayPort = await freePort();
    relay = await startRelay({
      env: {
        BASE_DOMAIN,
        APP_URL: `http://${BASE_DOMAIN}:${relayPort}`,
        BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
        GITHUB_CLIENT_ID: "relay-metrics-client",
        GITHUB_CLIENT_SECRET: randomBytes(16).toString("hex"),
        DATABASE_PATH: join(directory, "relay.sqlite"),
        PORT: String(relayPort),
        HEALTH_PORT: "0",
        RELAY_CLIENT_IP_SOURCE: "xff-rightmost",
      },
      migrations: sourceMigrationDirectories(),
      lock: () => ({ verify: async () => {} }),
      certificates: createFileCertificateStore,
      log: noopLog,
    });
  });

  afterAll(async () => {
    await relay?.shutdown();
    rmSync(directory, { recursive: true, force: true });
  });

  it("serves /metrics/* on apex without client IP headers and persists to usage-collector.db", async () => {
    const nonMetrics = await sendMetricRequest(relayPort, "/", {
      method: "GET",
    });

    expect(nonMetrics.status).toBe(400);

    const getCustomizer = await sendMetricRequest(
      relayPort,
      "/metrics/customizer",
      { method: "GET" },
    );

    expect(getCustomizer.status).toBe(405);

    const invalidCustomizer = await sendMetricRequest(
      relayPort,
      "/metrics/customizer",
      {
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    );

    expect(invalidCustomizer.status).toBe(400);

    const unknownMetric = await sendMetricRequest(
      relayPort,
      "/metrics/does-not-exist",
    );

    expect(unknownMetric.status).toBe(404);

    const activeWeek = await sendMetricRequest(
      relayPort,
      "/metrics/active-week",
    );

    expect(activeWeek.status).toBe(204);

    const proof = randomBytes(32);
    const subject = createHash("sha256").update(proof).digest("hex");
    const day = new Date().toISOString().slice(0, 10);

    const customizer = await sendMetricRequest(
      relayPort,
      "/metrics/customizer",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subject,
          day,
          prompt: "Tighten sidebar padding",
          route: "home",
          element_tag: "aside",
          uses_custom_defaults: false,
          app_version: "1.0.255",
        }),
      },
    );

    expect(customizer.status).toBe(204);

    const db = new DatabaseSync(join(directory, "usage-collector.db"), {
      readOnly: true,
    });

    try {
      const weeks = db
        .prepare("SELECT count FROM active_weeks")
        .all() as Array<{ count: number }>;

      expect(weeks).toEqual([{ count: 1 }]);

      const prompts = db
        .prepare("SELECT prompt, route, element_tag FROM customizer_prompts")
        .all();

      expect(prompts).toEqual([
        {
          prompt: "Tighten sidebar padding",
          route: "home",
          element_tag: "aside",
        },
      ]);
    } finally {
      db.close();
    }
  });
});
