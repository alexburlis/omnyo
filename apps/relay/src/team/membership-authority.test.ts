import { sql } from "drizzle-orm";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../test/gate-test-harness.js";
import { createAccountApp } from "../account/routes.js";
import { SERVER_CREDENTIAL_HEADER } from "../connect-db/index.js";
import { CLIENT_IP_HEADER } from "../contracts.js";
import { createRelayRateLimiters } from "../rate-limit.js";
import {
  readConnectDbMigrations,
  readRelayLocalMigrations,
  sourceMigrationDirectories,
} from "../migrations.js";
import { createLocalEmailSender } from "../auth/mailwerk.js";
import { githubNoReplyEmail } from "../auth/better-auth.js";
import { createAuthenticatedEmailChallenge } from "../auth/verified-email.js";
import {
  acceptServerInviteAtomic,
  createServerInvite,
  getServerTeamSnapshot,
  lookupPendingInviteByCode,
  revokeServerMember,
} from "./server-team.js";

describe("relay membership authority", () => {
  const harnesses: Harness[] = [];
  afterEach(async () => {
    for (const h of harnesses.splice(0)) await h.close();
  });

  it("migrates historical synthetic email claims and preserves membership generations", () => {
    const sqlite = new Database(":memory:");

    try {
      const directories = sourceMigrationDirectories();

      for (const migration of readConnectDbMigrations(directories.connectDb)
        .entries)
        sqlite.exec(migration.sql);

      const migrations = readRelayLocalMigrations(
        directories.relayLocal,
      ).entries;

      const identity = migrations.find(
        (entry) => entry.tag === "0010_relay_membership_identity",
      );

      if (identity === undefined)
        throw new Error("Membership migration missing");

      for (const migration of migrations.filter(
        (entry) => entry.tag < identity.tag,
      ))
        sqlite.exec(migration.sql);
      sqlite
        .prepare(
          "INSERT INTO user (id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?)",
        )
        .run("owner", "Owner", "owner@example.com", 1, 10, 10);
      sqlite
        .prepare(
          "INSERT INTO user (id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?)",
        )
        .run(
          "member",
          "Member",
          githubNoReplyEmail("123", "member"),
          1,
          20,
          20,
        );
      sqlite
        .prepare(
          "INSERT INTO server (id,user_id,name,subdomain,created_at) VALUES (?,?,?,?,?)",
        )
        .run("workspace", "owner", "Workspace", "workspace", 10);
      sqlite
        .prepare(
          "INSERT INTO server_member (server_id,user_id,role,joined_at) VALUES (?,?,?,?)",
        )
        .run("workspace", "member", "admin", 25);
      sqlite.exec(identity.sql);
      expect(
        sqlite
          .prepare("SELECT email_verified FROM user WHERE id = 'member'")
          .get(),
      ).toEqual({ email_verified: 0 });
      expect(
        sqlite
          .prepare("SELECT email_verified FROM user WHERE id = 'owner'")
          .get(),
      ).toEqual({ email_verified: 1 });
      expect(
        sqlite
          .prepare(
            "SELECT role,membership_generation FROM server_member WHERE user_id = 'member'",
          )
          .get(),
      ).toEqual({ role: "admin", membership_generation: 25 });
      expect(
        sqlite.prepare("SELECT COUNT(*) AS total FROM verified_email").get(),
      ).toEqual({ total: 0 });
      expect(sqlite.pragma("foreign_key_check")).toEqual([]);
    } finally {
      sqlite.close();
    }
  });

  async function fixture() {
    const h = await startHarness();
    harnesses.push(h);
    const owner = h.addUser("owner");
    const admin = h.addUser("admin");
    const member = h.addUser("member");
    const otherAdmin = h.addUser("other-admin");
    const stranger = h.addUser("stranger");
    const srv = h.addServer(owner.id, "team");

    for (const [person, role] of [
      [admin, "admin"],
      [member, "member"],
      [otherAdmin, "admin"],
    ] as const) {
      h.database.db.run(
        sql`INSERT INTO server_member (server_id,user_id,role,joined_at,membership_generation) VALUES (${srv.id},${person.id},${role},${h.clock.now()},${h.clock.now()})`,
      );
    }

    const sender = createLocalEmailSender();

    const challenge = createAuthenticatedEmailChallenge({
      db: h.database.db,
      sender,
      secret: "fixture-only-email-challenge-secret",
      now: h.clock.now,
    });

    let sessionUserId: string | null = null;

    const app = createAccountApp({
      config: {
        appUrl: "https://relay.test",
        baseDomain: "relay.test",
        securityContact: "security@example.com",
        betterAuthSecret: "fixture-only-root-key-material-0123456789",
      },
      database: h.database,
      tunnels: h.tunnels,
      revocations: { record: () => undefined },
      rateLimits: createRelayRateLimiters(h.clock.now),
      now: h.clock.now,
      log: {
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
      auth: {
        emailSender: sender,
        emailChallenge: challenge,
        handler: async () => new Response(null, { status: 404 }),
        getSession: async () => null,
        findLiveSession: () => null,
        findUser: () => null,
        renewSession: () => null,
        resolveSession: async () =>
          sessionUserId === null
            ? null
            : {
                session: {
                  id: "fixture-session",
                  userId: sessionUserId,
                  expiresAt: new Date(h.clock.now() + 60_000),
                  updatedAt: new Date(h.clock.now()),
                },
                user: {
                  id: sessionUserId,
                  name: "Invited user",
                  email: "untrusted@example.com",
                  image: null,
                  githubLogin: null,
                },
                setCookies: [],
              },
        startGitHubSignIn: async () =>
          new Response(null, { status: 302, headers: { location: "/oauth" } }),
        signOut: async () => new Response(null, { status: 204 }),
      },
    });

    const request = (path: string, body: unknown) =>
      app.request(`https://relay.test/api/connect/team/${path}`, {
        method: "POST",
        headers: {
          [SERVER_CREDENTIAL_HEADER]: srv.credential,
          [CLIENT_IP_HEADER]: "198.51.100.7",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    return {
      h,
      owner,
      admin,
      member,
      otherAdmin,
      stranger,
      srv,
      app,
      sender,
      request,
      signInAs: (userId: string) => {
        sessionUserId = userId;
      },
    };
  }

  it("attributes invitations to the verified admin and enforces the role matrix", async () => {
    const { request, owner, admin, member, otherAdmin, stranger, h, srv } =
      await fixture();

    expect((await request("invites", {})).status).toBe(400);

    for (const actorUserId of [member.id, stranger.id])
      expect((await request("invites", { actorUserId })).status).toBe(403);
    expect(
      (await request("invites", { actorUserId: admin.id, role: "admin" }))
        .status,
    ).toBe(403);

    const response = await request("invites", {
      actorUserId: admin.id,
      role: "member",
    });

    expect(response.status).toBe(200);
    const { invite } = await response.json();
    expect(
      h.database.db.get<{ creator: string }>(
        sql`SELECT created_by_user_id AS creator FROM server_invite WHERE id = ${invite.id}`,
      )?.creator,
    ).toBe(admin.id);
    const generation = h.clock.now();
    expect(
      (
        await request("members/role", {
          actorUserId: admin.id,
          userId: member.id,
          role: "admin",
          expectedMembershipGeneration: generation,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("members/revoke", {
          actorUserId: admin.id,
          userId: otherAdmin.id,
          memberOnly: false,
          expectedMembershipGeneration: generation,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("members/role", {
          actorUserId: owner.id,
          userId: member.id,
          role: "admin",
          expectedMembershipGeneration: generation,
        })
      ).status,
    ).toBe(200);
    expect(
      getServerTeamSnapshot(h.database.db, srv.id)?.members.find(
        (item) => item.userId === member.id,
      ),
    ).toMatchObject({ role: "admin", membershipGeneration: generation });

    const ownerInvite = await request("invites", {
      actorUserId: owner.id,
      role: "admin",
    });

    const adminInvite = await ownerInvite.json();
    expect(
      (
        await request("invites/revoke", {
          actorUserId: admin.id,
          inviteId: adminInvite.invite.id,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("profile", {
          actorUserId: member.id,
          userId: otherAdmin.id,
          displayName: "Changed",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("mobile-code", {
          actorUserId: admin.id,
          userId: owner.id,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("profile", {
          actorUserId: member.id,
          userId: member.id,
          displayName: "My name",
        })
      ).status,
    ).toBe(200);
    h.database.db.run(
      sql`UPDATE server_member SET role = 'member' WHERE server_id = ${srv.id} AND user_id = ${admin.id}`,
    );
    expect((await request("invites", { actorUserId: admin.id })).status).toBe(
      403,
    );
    expect(
      lookupPendingInviteByCode(h.database.db, invite.code, h.clock.now()).kind,
    ).toBe("revoked");
  });

  it("revokes creator and target invites and preserves the new generation on stale retries", async () => {
    const { h, srv, owner, admin, member, request } = await fixture();
    const now = h.clock.now();

    const creatorInvite = createServerInvite(h.database.db, {
      serverId: srv.id,
      createdByUserId: admin.id,
      appUrl: "https://relay.test",
      now,
    });

    const targetInvite = createServerInvite(h.database.db, {
      serverId: srv.id,
      createdByUserId: owner.id,
      expectedGithubLogin: "admin",
      appUrl: "https://relay.test",
      now,
    });

    expect(
      (
        await request("members/revoke", {
          actorUserId: owner.id,
          userId: admin.id,
          expectedMembershipGeneration: now,
        })
      ).status,
    ).toBe(200);
    expect(
      lookupPendingInviteByCode(h.database.db, creatorInvite.code, now).kind,
    ).toBe("revoked");
    expect(
      lookupPendingInviteByCode(h.database.db, targetInvite.code, now).kind,
    ).toBe("revoked");

    const stale = createServerInvite(h.database.db, {
      serverId: srv.id,
      createdByUserId: owner.id,
      appUrl: "https://relay.test",
      now,
    });

    const removal = {
      actorUserId: owner.id,
      userId: member.id,
      expectedMembershipGeneration: now,
    };

    expect((await request("members/revoke", removal)).status).toBe(200);
    expect((await request("members/revoke", removal)).status).toBe(200);

    const accept = (code: string, at: number) =>
      acceptServerInviteAtomic(h.database.db, {
        code,
        userId: member.id,
        githubLogin: "member",
        displayName: "Member",
        handle: "member",
        now: at,
      });

    expect(accept(stale.code, now + 1)).toMatchObject({
      ok: false,
      error: "stale-invite",
    });

    const fresh = createServerInvite(h.database.db, {
      serverId: srv.id,
      createdByUserId: owner.id,
      appUrl: "https://relay.test",
      now: now + 1,
    });

    expect(accept(fresh.code, now + 2)).toMatchObject({
      ok: true,
      membershipGeneration: now + 2,
    });
    expect((await request("members/revoke", removal)).status).toBe(409);
    expect(
      (await request("members/role", { ...removal, role: "admin" })).status,
    ).toBe(409);
    expect(
      getServerTeamSnapshot(h.database.db, srv.id)?.members.find(
        (item) => item.userId === member.id,
      ),
    ).toMatchObject({ role: "member", membershipGeneration: now + 2 });
  });

  it("requires authoritative address proof and completes the invite challenge flow", async () => {
    const { h, srv, owner, stranger, app, request, sender, signInAs } =
      await fixture();

    const response = await request("invites", {
      actorUserId: owner.id,
      expectedEmail: "Invited@Example.com",
      role: "admin",
    });

    expect(response.status).toBe(200);
    const { invite } = await response.json();
    expect(invite).toMatchObject({
      expectedEmail: "invited@example.com",
      deliveryStatus: "sent",
    });
    expect(sender.messages).toHaveLength(1);

    const accept = () =>
      acceptServerInviteAtomic(h.database.db, {
        code: invite.code,
        userId: stranger.id,
        githubLogin: null,
        displayName: "Invited",
        handle: "invited",
        now: h.clock.now(),
      });

    h.database.db.run(
      sql`UPDATE user SET email = 'invited@example.com', email_verified = 1 WHERE id = ${stranger.id}`,
    );
    expect(accept()).toMatchObject({
      ok: false,
      error: "email-verification-required",
    });
    signInAs(stranger.id);
    const landing = await app.request(`https://relay.test/join/${invite.code}`);
    expect(await landing.text()).toContain("invited@example.com");

    const form = (suffix: string, body: string) =>
      app.request(`https://relay.test/join/${invite.code}${suffix}`, {
        method: "POST",
        headers: {
          origin: "https://relay.test",
          "content-type": "application/x-www-form-urlencoded",
          [CLIENT_IP_HEADER]: "198.51.100.9",
        },
        body,
      });

    expect((await form("/email/start", "")).status).toBe(200);
    const message = sender.messages.at(-1);

    if (message === undefined || !("code" in message))
      throw new Error("Email code was not delivered");
    expect((await form("/email/verify", `otp=${message.code}`)).status).toBe(
      303,
    );
    expect((await form("", "displayName=Invited&handle=invited")).status).toBe(
      303,
    );
    expect(
      getServerTeamSnapshot(h.database.db, srv.id)?.members.find(
        (item) => item.userId === stranger.id,
      )?.role,
    ).toBe("admin");
    expect(accept()).toMatchObject({ ok: false, error: "already-used" });
  });

  it("cannot reactivate invitations from a removed admin after the admin rejoins", async () => {
    const { h, srv, owner, admin, stranger } = await fixture();
    const now = h.clock.now();

    const invite = createServerInvite(h.database.db, {
      serverId: srv.id,
      createdByUserId: admin.id,
      appUrl: "https://relay.test",
      now,
    });

    revokeServerMember(h.database.db, srv.id, admin.id, now, now);

    const fresh = createServerInvite(h.database.db, {
      serverId: srv.id,
      createdByUserId: owner.id,
      role: "admin",
      appUrl: "https://relay.test",
      now: now + 1,
    });

    expect(
      acceptServerInviteAtomic(h.database.db, {
        code: fresh.code,
        userId: admin.id,
        githubLogin: "admin",
        displayName: "Admin",
        handle: "admin",
        now: now + 2,
      }).ok,
    ).toBe(true);

    h.database.db.run(
      sql`UPDATE server_invite SET revoked_at = NULL WHERE id = ${invite.id}`,
    );
    expect(
      acceptServerInviteAtomic(h.database.db, {
        code: invite.code,
        userId: stranger.id,
        githubLogin: "stranger",
        displayName: "Stranger",
        handle: "stranger",
        now: now + 3,
      }),
    ).toMatchObject({ ok: false, error: "revoked" });
  });

  it("returns the same retired machines when journal delivery is retried", async () => {
    const { h, srv, member } = await fixture();
    const now = h.clock.now();
    const machine = h.addMachine(member.id, "member-phone");
    h.database.db.run(
      sql`INSERT INTO relay_machine_server (machine_id,server_id,created_at) VALUES (${machine.id},${srv.id},${now})`,
    );

    const first = revokeServerMember(
      h.database.db,
      srv.id,
      member.id,
      now,
      now,
    );

    expect(first.revokedMachineIds).toEqual([machine.id]);

    const retry = revokeServerMember(
      h.database.db,
      srv.id,
      member.id,
      now + 100,
      now,
    );

    expect(retry).toEqual(first);
    expect(
      h.database.db.get<{ revokedAt: number }>(
        sql`SELECT revoked_at AS revokedAt FROM machine WHERE id = ${machine.id}`,
      )?.revokedAt,
    ).toBe(now);
  });
});
