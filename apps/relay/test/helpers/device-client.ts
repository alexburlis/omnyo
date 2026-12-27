import { expect } from "vitest";
import {
  createMachineCodeForServerCredential,
  redeemMachineCode,
} from "../../src/account/api.js";
import { accountDepsFrom } from "../../src/account/deps.js";
import { desktopSessionCookieName } from "../../src/gate/cookies.js";
import { assignMachineLabel } from "../../src/gate/machine-label.js";
import { MACHINE_CREDENTIAL_HEADER } from "../../src/gate/protocol-headers.js";
import { resolveLabel } from "../../src/gate/resolve.js";
import { type Harness, type TestServer, send } from "../gate-test-harness.js";

export function deviceClient(h: Harness, cookieHost: string) {
  let visitorIndex = 0;

  const deps = accountDepsFrom({
    config: h.config,
    database: h.database,
    tunnels: h.tunnels,
    revocations: { record() {} },
  });

  async function pairDevice(
    server: TestServer,
  ): Promise<{ machineId: string; credential: string }> {
    const minted = await createMachineCodeForServerCredential(
      deps,
      server.credential,
    );

    if ("status" in minted) throw new Error(`setup: ${minted.error}`);
    const redeemed = await redeemMachineCode(deps, minted.code, null);

    if ("error" in redeemed) throw new Error(`setup: ${redeemed.error}`);

    return { machineId: redeemed.machineId, credential: redeemed.credential };
  }

  function nextVisitorIp(): string {
    visitorIndex += 1;

    return `203.0.113.${(visitorIndex % 250) + 1}`;
  }

  function withCredential(host: string, path: string, credential: string) {
    return send(h.port, {
      host,
      path,
      forwardedFor: nextVisitorIp(),
      headers: { [MACHINE_CREDENTIAL_HEADER]: credential },
    });
  }

  async function desktopCookie(credential: string): Promise<string> {
    const minted = await send(h.port, {
      host: cookieHost,
      path: "/api/connect/desktop-session",
      method: "POST",
      forwardedFor: nextVisitorIp(),
      headers: { [MACHINE_CREDENTIAL_HEADER]: credential },
    });

    expect(minted.status).toBe(200);

    const body = JSON.parse(minted.body) as {
      cookie: { name: string; value: string };
    };

    expect(body.cookie.name).toBe(desktopSessionCookieName(h.config.appUrl));

    return `${body.cookie.name}=${body.cookie.value}`;
  }

  function withCookie(host: string, cookie: string, path = "/api/v1/threads") {
    return send(h.port, {
      host,
      path,
      forwardedFor: nextVisitorIp(),
      headers: { cookie, accept: "application/json" },
    });
  }

  function deviceAddress(machineId: string, name: string): string {
    const label = assignMachineLabel(h.database.db, machineId, name);
    const resolved = label === null ? null : resolveLabel(h.database.db, label);

    if (label === null || resolved === null) throw new Error("setup: label");
    h.tunnels.connect(resolved.routingKey);

    return `${label}--3000.relay.test`;
  }

  return {
    deps,
    pairDevice,
    nextVisitorIp,
    withCredential,
    desktopCookie,
    withCookie,
    deviceAddress,
  };
}
