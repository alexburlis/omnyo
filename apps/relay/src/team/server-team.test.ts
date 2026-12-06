import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SERVER_CREDENTIAL_HEADER,
  account,
  profile,
  server,
  user,
} from "../connect-db/index.js";
import { CLIENT_IP_HEADER } from "../contracts.js";
import { createRelayAuth } from "../auth/index.js";
import { GITHUB_ACCOUNT_NOT_ALLOWED } from "../auth/better-auth.js";
import { SESSION_COOKIE_NAME, STATE_COOKIE_NAME } from "../auth/cookies.js";
import { accountDepsFrom } from "../account/deps.js";
import {
  claimHandle,
  createServer,
  redeemMachineCode,
} from "../account/api.js";
import { createAccountApp } from "../account/routes.js";
import { openRelayDatabase, type RelayDatabase } from "../db.js";
import { sourceMigrationDirectories } from "../migrations.js";
import { pruneExpiredRows } from "../prune.js";
import { createRelayRateLimiters } from "../rate-limit.js";
import {
  GATE_CALLER_SURFACE_HEADER,
  GATE_USER_ID_HEADER,
  GATE_USER_ROLE_HEADER,
  MACHINE_CREDENTIAL_HEADER,
} from "../gate/protocol-headers.js";
import { issueGateCookie } from "../gate/gate-cookie.js";
import { GATE_KEY_LABEL, derivePurposeKey } from "../gate/signed-token.js";
import {
  createRevocationJournal,
  replayRevocationJournal,
} from "../gate/revocation.js";
import { resolveLabel } from "../gate/resolve.js";
import {
  type Harness,
  type TestUser,
  send,
  openWs,
  startHarness,
} from "../../test/gate-test-harness.js";
import {
  createGitHubOAuthStub,
  parseSetCookie,
} from "../../test/github-oauth-stub.js";
import { acceptServerInviteAtomic, createServerInvite } from "./server-team.js";

const APP_URL = "https://relay.example";

const SECRET = "team-tests-root-key-material-0123456789abcdef";

const OWNER_IP = "198.51.100.30";

describe("relay multi-user server team foundation", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();

    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("permits invited GitHub signup on an allowlist relay while blocking handle/server creation", async () => {
    const database: RelayDatabase = openRelayDatabase(
      ":memory:",
      sourceMigrationDirectories(),
    );

    cleanups.push(() => database.close());

    const ownerGitHubId = 1001;
    const memberGitHubId = 2002;

    const github = createGitHubOAuthStub({
      id: memberGitHubId,
      login: "teammate",
      name: "Teammate One",
      email: "teammate@example.com",
    });

    vi.stubGlobal("fetch", github.fetch);

    const closed: Array<[string, string]> = [];

    const config = {
      appUrl: APP_URL,
      baseDomain: "relay.example",
      securityContact: "security@relay.example",
      betterAuthSecret: SECRET,
      github: {
        clientId: "relay-test-client",
        clientSecret: "relay-test-oauth",
        allowedUserIds: [String(ownerGitHubId)],
      },
    };

    const relayAuth = createRelayAuth(config, database);
    const revocations: unknown[] = [];

    const app = createAccountApp({
      config,
      database,
      tunnels: {
        has: () => false,
        close: (k, r) => {
          closed.push([k, r]);
        },
      },
      revocations: {
        record: (r) => {
          revocations.push(r);
        },
      },
      rateLimits: createRelayRateLimiters(() => Date.now()),
      auth: relayAuth.service,
      log: {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
      now: () => Date.now(),
    });

    const ownerUserId = randomUUID();
    const now = Date.now();
    database.db
      .insert(user)
      .values({
        id: ownerUserId,
        name: "Owner",
        email: `${ownerGitHubId}+owner@users.noreply.github.com`,
        emailVerified: true,
        githubLogin: "owner",
        createdAt: new Date(now),
        updatedAt: new Date(now),
      })
      .run();
    database.db
      .insert(account)
      .values({
        id: randomUUID(),
        accountId: String(ownerGitHubId),
        providerId: "github",
        userId: ownerUserId,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      })
      .run();
    const serverId = randomUUID();
    database.db
      .insert(profile)
      .values({
        userId: ownerUserId,
        handle: "acme-box",
        createdAt: new Date(now),
      })
      .run();
    database.db
      .insert(server)
      .values({
        id: serverId,
        userId: ownerUserId,
        name: "Acme",
        subdomain: "acme-box",
        credentialHash: "a".repeat(64),
        createdAt: new Date(now),
      })
      .run();

    const invite = createServerInvite(database.db, {
      serverId,
      createdByUserId: ownerUserId,
      note: "Welcome aboard",
      appUrl: APP_URL,
      now,
    });

    const landing = await app.request(`${APP_URL}/join/${invite.code}`);
    expect(landing.status).toBe(200);
    const html = await landing.text();
    expect(html).toContain("Continue with GitHub");
    expect(html).toContain("Accept invitation");
    expect(html).not.toContain("More sign-in options");
    expect(html).not.toContain("<details");

    const start = await app.request(`${APP_URL}/join/${invite.code}/start`, {
      method: "POST",
      headers: {
        origin: APP_URL,
        [CLIENT_IP_HEADER]: OWNER_IP,
      },
    });

    expect(start.status).toBe(302);
    const cookies = start.headers.getSetCookie().map(parseSetCookie);
    const stateCookie = cookies.find((c) => c.name === STATE_COOKIE_NAME);

    const pendingCookie = cookies.find((c) =>
      c.name.includes("pending_invite"),
    );

    expect(stateCookie).toBeDefined();
    expect(pendingCookie).toBeDefined();

    github.setProfile({
      id: 9999,
      login: "stranger",
      name: "Stranger",
      email: "stranger@example.com",
    });

    const uninvitedStart = await app.request(`${APP_URL}/sign-in`, {
      method: "POST",
      headers: {
        origin: APP_URL,
        "content-type": "application/x-www-form-urlencoded",
        [CLIENT_IP_HEADER]: OWNER_IP,
      },
      body: "next=/dashboard",
    });

    const uninvitedState = uninvitedStart.headers
      .getSetCookie()
      .map(parseSetCookie)
      .find((c) => c.name === STATE_COOKIE_NAME);

    const uninvitedAuthLoc = new URL(uninvitedStart.headers.get("location")!);
    const uninvitedCb = new URL(`${APP_URL}/api/auth/callback/github`);
    uninvitedCb.searchParams.set("code", github.issueCode());
    uninvitedCb.searchParams.set(
      "state",
      uninvitedAuthLoc.searchParams.get("state")!,
    );

    const uninvitedRes = await app.request(uninvitedCb.toString(), {
      headers: {
        cookie: `${uninvitedState!.name}=${uninvitedState!.value}`,
        [CLIENT_IP_HEADER]: OWNER_IP,
      },
    });

    expect(uninvitedRes.status).toBe(403);
    expect(await uninvitedRes.json()).toMatchObject({
      code: GITHUB_ACCOUNT_NOT_ALLOWED,
    });
    expect(
      database.db
        .select()
        .from(user)
        .where(eq(user.githubLogin, "stranger"))
        .all(),
    ).toHaveLength(0);

    github.setProfile({
      id: memberGitHubId,
      login: "teammate",
      name: "Teammate One",
      email: "teammate@example.com",
    });
    const authLoc = new URL(start.headers.get("location")!);
    const cbUrl = new URL(`${APP_URL}/api/auth/callback/github`);
    cbUrl.searchParams.set("code", github.issueCode());
    cbUrl.searchParams.set("state", authLoc.searchParams.get("state")!);

    const cbRes = await app.request(cbUrl.toString(), {
      headers: {
        cookie: `${stateCookie!.name}=${stateCookie!.value}; ${pendingCookie!.name}=${pendingCookie!.value}`,
        [CLIENT_IP_HEADER]: OWNER_IP,
      },
    });

    expect(cbRes.status).toBe(302);

    const sessionCookie = cbRes.headers
      .getSetCookie()
      .map(parseSetCookie)
      .find((c) => c.name === SESSION_COOKIE_NAME);

    expect(sessionCookie).toBeDefined();

    const confirmGet = await app.request(`${APP_URL}/join/${invite.code}`, {
      headers: {
        cookie: `${sessionCookie!.name}=${sessionCookie!.value}`,
      },
    });

    expect(confirmGet.status).toBe(200);
    expect(await confirmGet.text()).toContain("Teammate One");

    const acceptRes = await app.request(`${APP_URL}/join/${invite.code}`, {
      method: "POST",
      headers: {
        origin: APP_URL,
        cookie: `${sessionCookie!.name}=${sessionCookie!.value}`,
        "content-type": "application/x-www-form-urlencoded",
        [CLIENT_IP_HEADER]: OWNER_IP,
      },
      body: "displayName=Alex+Dev&handle=%40alex_dev",
    });

    expect(acceptRes.status).toBe(303);
    expect(acceptRes.headers.get("location")).toBe(
      "https://acme-box.relay.example",
    );

    const secondAccept = await app.request(`${APP_URL}/join/${invite.code}`, {
      method: "POST",
      headers: {
        origin: APP_URL,
        cookie: `${sessionCookie!.name}=${sessionCookie!.value}`,
        "content-type": "application/x-www-form-urlencoded",
        [CLIENT_IP_HEADER]: OWNER_IP,
      },
      body: "displayName=Alex&handle=alex",
    });

    expect(secondAccept.status).toBe(410);

    const memberRow = database.db
      .select()
      .from(user)
      .where(eq(user.githubLogin, "teammate"))
      .get()!;

    const deps = accountDepsFrom({
      config,
      database,
      tunnels: { has: () => false, close: () => undefined },
      revocations: { record: () => undefined },
    });

    expect(await claimHandle(deps, memberRow.id, "hijack-server")).toEqual({
      error: "not-allowed",
    });
    expect(await createServer(deps, memberRow.id, "hijack-two")).toEqual({
      error: "not-allowed",
    });

    database.db.run(
      sql`UPDATE user SET created_at = 1 WHERE id = ${memberRow.id}`,
    );
    const pruned = pruneExpiredRows(database.db, now + 60 * 86_400_000);
    expect(pruned.inactiveUsers).toBe(0);

    database.db.run(
      sql`UPDATE server_member SET revoked_at = ${now + 100} WHERE server_id = ${serverId} AND user_id = ${memberRow.id}`,
    );

    const reInvite = createServerInvite(database.db, {
      serverId,
      createdByUserId: ownerUserId,
      appUrl: APP_URL,
      now: now + 200,
    });

    const priorGeneration =
      database.db.get<{ generation: number }>(
        sql`SELECT membership_generation AS generation FROM server_member WHERE server_id = ${serverId} AND user_id = ${memberRow.id}`,
      )?.generation ?? 0;

    const reJoined = acceptServerInviteAtomic(database.db, {
      code: reInvite.code,
      userId: memberRow.id,
      githubLogin: "teammate",
      displayName: "Alex Returned",
      handle: "alexret",
      now: now + 300,
    });

    expect(reJoined).toEqual({
      ok: true,
      serverId,
      subdomain: "acme-box",
      membershipGeneration: Math.max(now + 300, priorGeneration + 1),
    });
  });

  it("enforces the team role protocol, blocks port shares, pairs member mobile machines, and sweeps on revocation", async () => {
    const h: Harness = await startHarness();
    cleanups.push(() => h.close());

    const owner = h.addUser("owner");
    const srv = h.addServer(owner.id, "team-box");
    const member = h.addUser("bob");
    const stranger = h.addUser("eve");

    h.database.db.delete(profile).where(eq(profile.userId, member.id)).run();

    const joinedAt = h.clock.now();
    vi.spyOn(Date, "now").mockImplementation(h.clock.now);
    h.database.db.run(
      sql`INSERT INTO server_member (server_id, user_id, role, invited_by_user_id, display_name, handle, joined_at, revoked_at)
          VALUES (${srv.id}, ${member.id}, 'member', ${owner.id}, 'Bob', 'bob', ${joinedAt}, NULL)`,
    );

    const memberCookie = memberCookieHeader(h, member);

    h.tunnels.connect("team-box", 2);

    const oldMemberRes = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/v1/team/me",
      headers: { cookie: memberCookie },
    });

    expect(oldMemberRes.status).toBe(502);
    expect(oldMemberRes.body).toContain("team server needs an update");

    const oldMemberHtml = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/v1/team/me",
      headers: { cookie: memberCookie, accept: "text/html" },
    });

    expect(oldMemberHtml.status).toBe(502);
    expect(oldMemberHtml.body).toContain("Team server needs an update");

    h.tunnels.connect("team-box", 3);

    const okMemberRes = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/v1/team/me",
      headers: { cookie: memberCookie },
    });

    expect(okMemberRes.status).toBe(200);
    const lastForwarded = h.tunnels.httpRequests.at(-1)!;
    const headerMap = new Map(lastForwarded.headers.map(([k, v]) => [k, v]));
    expect(headerMap.get(GATE_USER_ID_HEADER)).toBe(member.id);
    expect(headerMap.get(GATE_USER_ROLE_HEADER)).toBe("member");

    const portShareGateCookie = memberCookieForHost(
      h,
      member,
      "team-box--8000.relay.test",
    );

    const portShareMember = await send(h.port, {
      host: "team-box--8000.relay.test",
      path: "/",
      headers: { cookie: portShareGateCookie },
    });

    expect(portShareMember.status).toBe(403);

    const app = createAccountApp({
      config: {
        appUrl: "https://relay.test",
        baseDomain: "relay.test",
        securityContact: "sec@relay.test",
      },
      database: h.database,
      tunnels: h.tunnels,
      revocations: { record: () => undefined },
      rateLimits: createRelayRateLimiters(h.clock.now),
      auth: {
        handler: async () => new Response(null, { status: 404 }),
        getSession: async () => null,
        findLiveSession: () => null,
        findUser: () => null,
        renewSession: () => null,
        resolveSession: async () => null,
        startGitHubSignIn: async () => new Response(null, { status: 500 }),
        signOut: async () => new Response(null, { status: 204 }),
      },
      log: {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
      now: h.clock.now,
    });

    const changeRole = (role: "admin" | "member") =>
      app.request("https://relay.test/api/connect/team/members/role", {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: OWNER_IP,
        },
        body: JSON.stringify({
          actorUserId: owner.id,
          userId: member.id,
          role,
          expectedMembershipGeneration: 1,
        }),
      });

    expect((await changeRole("admin")).status).toBe(200);

    const adminRequest = () =>
      send(h.port, {
        host: "team-box.relay.test",
        path: "/api/v1/team/me",
        headers: { cookie: memberCookie },
      });

    expect((await adminRequest()).status).toBe(200);
    const adminHeaders = new Map(h.tunnels.httpRequests.at(-1)!.headers);
    expect(adminHeaders.get(GATE_USER_ID_HEADER)).toBe(member.id);
    expect(adminHeaders.get(GATE_USER_ROLE_HEADER)).toBe("admin");
    h.tunnels.connect("team-box", 2);
    expect((await adminRequest()).status).toBe(502);
    expect(
      (
        await openWs(h.port, {
          host: "team-box.relay.test",
          path: "/ws",
          headers: { cookie: memberCookie },
        })
      ).status,
    ).toBe(502);
    h.tunnels.connect("team-box", 3);
    expect((await changeRole("member")).status).toBe(200);

    const mobileCodeRes = await app.request(
      "https://relay.test/api/connect/team/mobile-code",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.55",
        },
        body: JSON.stringify({ actorUserId: member.id, userId: member.id }),
      },
    );

    expect(mobileCodeRes.status).toBe(200);
    const { code: pairCode } = (await mobileCodeRes.json()) as { code: string };

    const redeemed = await redeemMachineCode(
      {
        db: h.database.db,
        serverUrlTemplate: "https://{label}.relay.test",
      },
      pairCode,
      "Bob iPhone",
    );

    expect("credential" in redeemed).toBe(true);

    if (!("credential" in redeemed)) return;

    const labelRes = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/connect/machine-label",
      method: "POST",
      headers: {
        [MACHINE_CREDENTIAL_HEADER]: redeemed.credential,
        "content-type": "application/json",
      },
      body: JSON.stringify({ desiredName: "bob-phone" }),
    });

    expect(labelRes.status).toBe(200);
    const resolvedBobPhone = resolveLabel(h.database.db, "bob-phone");
    expect(resolvedBobPhone?.kind).toBe("machine");

    if (resolvedBobPhone?.kind === "machine") {
      expect(resolvedBobPhone.accountHandle).toBeNull();
    }

    const desktopRes = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/connect/desktop-session",
      method: "POST",
      headers: { [MACHINE_CREDENTIAL_HEADER]: redeemed.credential },
    });

    expect(desktopRes.status).toBe(200);

    const serversRes = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/connect/servers",
      headers: { [MACHINE_CREDENTIAL_HEADER]: redeemed.credential },
    });

    expect(serversRes.status).toBe(200);
    expect(JSON.parse(serversRes.body).servers).toEqual([
      {
        handle: "team-box",
        name: "team-box",
        live: true,
        role: "member",
      },
    ]);

    for (const [method, path] of [
      ["POST", "/api/v1/hosts/join-codes"],
      ["PATCH", "/api/v1/hosts/hst_bob"],
      ["DELETE", "/api/v1/hosts/hst_bob"],
      ["PATCH", "/api/v1/hosts/hst_bob/permission-ceiling"],
    ] as const) {
      const sessionRes = await send(h.port, {
        host: "team-box.relay.test",
        path,
        method,
        headers: {
          cookie: memberCookie,
          origin: "https://team-box.relay.test",
        },
      });

      expect(sessionRes.status, `session ${method} ${path}`).toBe(200);

      const machineRes = await send(h.port, {
        host: "team-box.relay.test",
        path,
        method,
        headers: {
          [MACHINE_CREDENTIAL_HEADER]: redeemed.credential,
        },
      });

      expect(machineRes.status, `machine ${method} ${path}`).toBe(403);
    }

    const memberEnrollRes = await send(h.port, {
      host: "team-box.relay.test",
      path: "/internal/hosts/enroll",
      method: "POST",
      headers: {
        [MACHINE_CREDENTIAL_HEADER]: redeemed.credential,
      },
    });

    expect(memberEnrollRes.status).toBe(200);

    h.addServer(stranger.id, "eve-box");

    const ownerSelfRevoke = await app.request(
      "https://relay.test/api/connect/team/members/revoke",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.56",
        },
        body: JSON.stringify({
          actorUserId: owner.id,
          userId: owner.id,
          expectedMembershipGeneration: 1,
        }),
      },
    );

    expect(ownerSelfRevoke.status).toBe(403);

    const journal = createRevocationJournal(h.journalPath);
    await journal.append({
      kind: "server-member",
      serverId: srv.id,
      userId: member.id,
      at: joinedAt - 10,
    });
    replayRevocationJournal(h.database.db, journal);

    const stillActive = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/v1/team/me",
      headers: { cookie: memberCookie },
    });

    expect(stillActive.status).toBe(200);

    h.database.db.run(
      sql`UPDATE server_member SET revoked_at = ${joinedAt + 100} WHERE server_id = ${srv.id} AND user_id = ${member.id}`,
    );
    h.gate.sweep();

    const afterDirectRevoke = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/v1/team/me",
      headers: { cookie: memberCookie },
    });

    expect(afterDirectRevoke.status).toBe(403);

    h.database.db.run(
      sql`UPDATE server_member SET revoked_at = NULL WHERE server_id = ${srv.id} AND user_id = ${member.id}`,
    );
    await journal.append({
      kind: "server-member",
      serverId: srv.id,
      userId: member.id,
      at: joinedAt + 100,
    });
    replayRevocationJournal(h.database.db, journal);
    h.gate.sweep();

    const afterRevoke = await send(h.port, {
      host: "team-box.relay.test",
      path: "/api/v1/team/me",
      headers: { cookie: memberCookie },
    });

    expect([401, 403]).toContain(afterRevoke.status);
  });

  it("rejects revoked invites, enforces duplicate handle 409, and mints member machine codes", async () => {
    const h: Harness = await startHarness();
    cleanups.push(() => h.close());

    const owner = h.addUser("owner3");
    const srv = h.addServer(owner.id, "box3");
    const bob = h.addUser("bob3");
    const alice = h.addUser("alice3");

    const app = createAccountApp({
      config: {
        appUrl: "https://relay.test",
        baseDomain: "relay.test",
        securityContact: "sec@relay.test",
      },
      database: h.database,
      tunnels: h.tunnels,
      revocations: { record: () => undefined },
      rateLimits: createRelayRateLimiters(h.clock.now),
      auth: {
        handler: async () => new Response(null, { status: 404 }),
        getSession: async () => null,
        findLiveSession: () => null,
        findUser: () => null,
        renewSession: () => null,
        resolveSession: async () => null,
        startGitHubSignIn: async () => new Response(null, { status: 500 }),
        signOut: async () => new Response(null, { status: 204 }),
      },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      now: h.clock.now,
    });

    const createInvRes = await app.request(
      "https://relay.test/api/connect/team/invites",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.60",
        },
        body: JSON.stringify({ actorUserId: owner.id, note: "Revoke check" }),
      },
    );

    expect(createInvRes.status).toBe(200);

    const { invite } = (await createInvRes.json()) as {
      invite: { id: string; code: string };
    };

    const revokeInvRes = await app.request(
      "https://relay.test/api/connect/team/invites/revoke",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.60",
        },
        body: JSON.stringify({ actorUserId: owner.id, inviteId: invite.id }),
      },
    );

    expect(revokeInvRes.status).toBe(200);

    const revokedLanding = await app.request(
      `https://relay.test/join/${invite.code}`,
    );

    expect(revokedLanding.status).toBe(410);

    const inv2Res = await app.request(
      "https://relay.test/api/connect/team/invites",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.61",
        },
        body: JSON.stringify({ actorUserId: owner.id }),
      },
    );

    const inv2 = ((await inv2Res.json()) as { invite: { code: string } })
      .invite;

    const acceptedBob = acceptServerInviteAtomic(h.database.db, {
      code: inv2.code,
      userId: bob.id,
      githubLogin: "bob3",
      displayName: "Bob Three",
      handle: "bob3",
      now: h.clock.now(),
    });

    expect(acceptedBob.ok).toBe(true);

    const inv3Res = await app.request(
      "https://relay.test/api/connect/team/invites",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.62",
        },
        body: JSON.stringify({ actorUserId: owner.id }),
      },
    );

    const inv3 = ((await inv3Res.json()) as { invite: { code: string } })
      .invite;

    const acceptedAlice = acceptServerInviteAtomic(h.database.db, {
      code: inv3.code,
      userId: alice.id,
      githubLogin: "alice3",
      displayName: "Alice Three",
      handle: "alice3",
      now: h.clock.now(),
    });

    expect(acceptedAlice.ok).toBe(true);

    const conflictProfile = await app.request(
      "https://relay.test/api/connect/team/profile",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.63",
        },
        body: JSON.stringify({
          actorUserId: alice.id,
          userId: alice.id,
          handle: "bob3",
        }),
      },
    );

    expect(conflictProfile.status).toBe(409);

    const memberMachineCodeRes = await app.request(
      "https://relay.test/api/connect/machine-code",
      {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          "content-type": "application/json",
          [CLIENT_IP_HEADER]: "198.51.100.64",
        },
        body: JSON.stringify({ actorUserId: alice.id, userId: alice.id }),
      },
    );

    expect(memberMachineCodeRes.status).toBe(200);
    await expect(memberMachineCodeRes.json()).resolves.toMatchObject({
      code: expect.any(String),
      expiresInMs: expect.any(Number),
    });
  });

  it("keeps owner, machine, and anonymous traffic working on v1/v2 tunnels while requiring v3 for team roles", async () => {
    const h: Harness = await startHarness();
    cleanups.push(() => h.close());

    const owner = h.addUser("owner-v2");
    const srv = h.addServer(owner.id, "legacy-box");
    const ownerMachine = h.addMachine(owner.id, "owner-mac");
    const member = h.addUser("member-v2");
    const admin = h.addUser("admin-v2");
    const joinedAt = h.clock.now();

    h.database.db.run(
      sql`INSERT INTO server_member (server_id, user_id, role, invited_by_user_id, display_name, handle, joined_at, revoked_at)
          VALUES (${srv.id}, ${member.id}, 'member', ${owner.id}, 'Member', 'member-v2', ${joinedAt}, NULL),
                 (${srv.id}, ${admin.id}, 'admin', ${owner.id}, 'Admin', 'admin-v2', ${joinedAt}, NULL)`,
    );

    const host = "legacy-box.relay.test";
    const ownerCookie = memberCookieForHost(h, owner, host);
    const memberCookie = memberCookieForHost(h, member, host);
    const adminCookie = memberCookieForHost(h, admin, host);

    const openAndCloseWs = async (
      path: string,
      headers?: Record<string, string>,
    ) => {
      const ws = await openWs(h.port, {
        host,
        path,
        ...(headers === undefined ? {} : { headers }),
      });

      ws.socket?.close();

      return ws.status;
    };

    h.tunnels.connect("legacy-box", 2);

    const ownerHttp = await send(h.port, {
      host,
      path: "/api/v1/threads",
      headers: { cookie: ownerCookie },
    });

    expect(ownerHttp.status).toBe(200);
    expect(await openAndCloseWs("/ws", { cookie: ownerCookie })).toBe(101);

    const machineHttp = await send(h.port, {
      host,
      path: "/api/v1/threads",
      headers: { [MACHINE_CREDENTIAL_HEADER]: ownerMachine.credential },
    });

    expect(machineHttp.status).toBe(200);
    expect(
      await openAndCloseWs("/api/v1/ws", {
        [MACHINE_CREDENTIAL_HEADER]: ownerMachine.credential,
      }),
    ).toBe(101);

    const installerHttp = await send(h.port, {
      host,
      path: "/install/version",
    });

    expect(installerHttp.status).toBe(200);

    for (const [label, cookie] of [
      ["member", memberCookie],
      ["admin", adminCookie],
    ] as const) {
      const deniedHttp = await send(h.port, {
        host,
        path: "/api/v1/threads",
        headers: { cookie },
      });

      expect(deniedHttp.status, `${label} HTTP on v2`).toBe(502);
      expect(deniedHttp.body).toContain("team server needs an update");
      expect(await openAndCloseWs("/ws", { cookie }), `${label} WS on v2`).toBe(
        502,
      );
    }

    h.tunnels.connect("legacy-box", 1);

    expect(
      (
        await send(h.port, {
          host,
          path: "/api/v1/threads",
          headers: { cookie: ownerCookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (await send(h.port, { host, path: "/install/version" })).status,
    ).toBe(200);
    expect(
      (
        await send(h.port, {
          host,
          path: "/api/v1/threads",
          headers: { cookie: memberCookie },
        })
      ).status,
    ).toBe(502);
    expect(
      (
        await send(h.port, {
          host,
          path: "/api/v1/threads",
          headers: { cookie: adminCookie },
        })
      ).status,
    ).toBe(502);

    h.tunnels.connect("legacy-box", 3);

    for (const [role, cookie] of [
      ["member", memberCookie],
      ["admin", adminCookie],
    ] as const) {
      const allowedHttp = await send(h.port, {
        host,
        path: "/api/v1/threads",
        headers: { cookie },
      });

      expect(allowedHttp.status, `${role} HTTP on v3`).toBe(200);
      const httpHeaders = new Map(h.tunnels.httpRequests.at(-1)!.headers);
      expect(httpHeaders.get(GATE_USER_ROLE_HEADER)).toBe(role);
      expect(httpHeaders.get(GATE_CALLER_SURFACE_HEADER)).toBe("app");

      expect(await openAndCloseWs("/ws", { cookie }), `${role} WS on v3`).toBe(
        101,
      );
      const wsHeaders = new Map(h.tunnels.wsRequests.at(-1)!.headers);
      expect(wsHeaders.get(GATE_USER_ROLE_HEADER)).toBe(role);
      expect(wsHeaders.get(GATE_CALLER_SURFACE_HEADER)).toBe("app");
    }
  });
});

function memberCookieHeader(h: Harness, member: TestUser): string {
  return memberCookieForHost(h, member, "team-box.relay.test");
}

function memberCookieForHost(
  h: Harness,
  member: TestUser,
  host: string,
): string {
  const gateKey = derivePurposeKey(h.config.betterAuthSecret, GATE_KEY_LABEL);

  const issued = issueGateCookie(
    gateKey,
    {
      userId: member.id,
      host,
      sessionId: member.sessionId,
      sessionExpiresAt: h.clock.now() + 3_600_000,
    },
    h.clock.now(),
  );

  return issued.setCookie.split(";", 1)[0]!;
}
