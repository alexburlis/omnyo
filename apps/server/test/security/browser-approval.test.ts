import { createHash, randomBytes } from "node:crypto";
import {
  browserDigest,
  browserNonce,
  signBrowserOperation,
  deriveLocalCliAuthToken,
} from "@omnyo/config/local-auth";
import { it, expect, afterEach, vi } from "vitest";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

let server: RunningTestServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

const prefix = "/_omnyo/auth/browser/v1/";

function ownerPost(origin: string, op: string, body: unknown) {
  return fetch(origin + prefix + op, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
  });
}

it("requires owner approval, consumes each proof once, and rejects a wildcard listener", async () => {
  server = await startTestServer({ listenerHost: "0.0.0.0" });
  expect(
    (await post(server.baseUrl, "start", { digest: hash(verifier()) })).status,
  ).toBe(403);
  await server.close();
  server = await startTestServer();
  const origin = server.baseUrl;

  for (const key of [
    deriveLocalCliAuthToken(server.localAuthToken),
    server.localAuthToken,
  ]) {
    const init = {
      client: browserNonce(),
      operation: "pending" as const,
      digest: browserDigest("{}"),
    };

    const response = await ownerPost(origin, "challenge", init);
    expect(response.status).toBe(200);

    const { nonce, expires } = (await response.json()) as {
      nonce: string;
      expires: number;
    };

    const data = { ...init, nonce, expires, origin };

    const body = {
      nonce,
      payload: "{}",
      proof: signBrowserOperation(key, "request", data),
    };

    expect((await ownerPost(origin, "pending", body)).status).toBe(
      key === server.localAuthToken ? 200 : 403,
    );
    expect((await ownerPost(origin, "pending", body)).status).toBe(403);
  }
});

it("expires approval requests, bounds address recovery and leaves protected reads locked", async () => {
  server = await startTestServer();

  const origin = server.baseUrl,
    secret = verifier();

  for (const path of [
    "https://example.org",
    "//example.org",
    "/api/v1/system/config",
    "/?next=home",
    "/projects/a#private",
  ]) {
    expect((await post(origin, "choose", { path })).status).toBe(403);
  }

  const choose = await post(origin, "choose", { path: "/" });
  expect(choose.status).toBe(200);
  const { id } = (await choose.json()) as { id: string };
  const source = origin + prefix + "visit?id=" + id;
  expect((await fetch(source, { redirect: "manual" })).status).toBe(410);
  const alternate = source.replace("127.0.0.1", "localhost");
  const visit = await fetch(alternate, { redirect: "manual" });
  expect(visit.status).toBe(303);
  expect(visit.headers.has("set-cookie")).toBe(false);
  expect((await fetch(alternate, { redirect: "manual" })).status).toBe(410);

  const request = await post(origin, "start", { digest: hash(secret) });
  const pending = (await request.json()) as { id: string; expires: number };
  const clock = vi.spyOn(Date, "now").mockReturnValue(pending.expires + 1);

  try {
    const late = await post(origin, "finish", {
      id: pending.id,
      verifier: secret,
    });

    expect(late.status).toBe(410);
    expect(late.headers.has("set-cookie")).toBe(false);
  } finally {
    clock.mockRestore();
  }

  expect((await fetch(origin + "/api/v1/system/config")).status).toBe(401);
});

const verifier = () => randomBytes(32).toString("hex");

const hash = (v: string) => createHash("sha256").update(v).digest("hex");

function post(
  origin: string,
  op: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return fetch(origin + prefix + op, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    redirect: "error",
  });
}

it("starts a browser request only on direct same-origin loopback and keeps the API locked until approval", async () => {
  server = await startTestServer();

  const origin = server.baseUrl,
    secret = verifier(),
    body = { digest: hash(secret) };

  const refused: Record<string, string>[] = [
    { origin: "https://example.org" },
    { "x-forwarded-for": "127.0.0.1" },
    { "sec-fetch-site": "cross-site" },
    { forwarded: "for=127.0.0.1" },
    { "x-forwarded-host": "localhost" },
    { "x-omnyo-app-surface": "desktop" },
    { origin: origin.replace("127.0.0.1", "localhost") },
  ];

  for (const headers of refused) {
    const res = await post(origin, "start", body, headers);
    expect(res.status).toBe(403);
    expect(res.headers.has("set-cookie")).toBe(false);
  }

  const res = await post(origin, "start", body);
  expect(res.status).toBe(200);
  expect(res.headers.has("set-cookie")).toBe(false);
  const request = (await res.json()) as { id: string; label: string };
  expect(request.label).toMatch(/^[A-F0-9]{8}$/);
  expect((await fetch(origin + "/api/v1/system/config")).status).toBe(401);
  expect(
    (await post(origin, "finish", { id: request.id, verifier: verifier() }))
      .status,
  ).toBe(403);
  expect(
    (await post(origin, "cancel", { id: request.id, verifier: secret })).ok,
  ).toBe(true);
  expect(
    (await post(origin, "finish", { id: request.id, verifier: secret })).status,
  ).toBe(410);
});
