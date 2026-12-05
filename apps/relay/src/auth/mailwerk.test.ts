import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openRelayDatabase, type RelayDatabase } from "../db.js";
import { sourceMigrationDirectories } from "../migrations.js";
import { createMailwerkEmailSender, EmailDeliveryError } from "./mailwerk.js";

let database: RelayDatabase;

beforeEach(() => {
  database = openRelayDatabase(":memory:", sourceMigrationDirectories());
});

afterEach(() => {
  database.close();
});

const config = {
  kind: "mailwerk",
  url: "https://mail.example",
  apiKey: "local-test-only",
  projectSlug: "omnyo",
} as const;

describe("transactional Mailwerk delivery", () => {
  it("uses exact template variables, durable opaque recipients and fresh request UUIDs", async () => {
    const bodies: unknown[] = [];

    const transport = vi.fn<typeof fetch>(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));

      return Response.json({ status: "sent" });
    });

    await createMailwerkEmailSender({
      db: database.db,
      config,
      fetch: transport,
    }).sendSignInCode({ email: "Person@Example.com", code: "654321" });
    await createMailwerkEmailSender({
      db: database.db,
      config,
      fetch: transport,
    }).sendTeamInvite({
      email: "person@example.com",
      inviterName: "Example Inviter",
      workspaceName: "Example Team",
      inviteUrl: "https://relay.example/join/example-invite",
    });
    expect(bodies).toEqual([
      {
        template: "sign_in_code",
        externalId: expect.any(String),
        email: "person@example.com",
        requestId: expect.any(String),
        variables: { code: "654321" },
      },
      {
        template: "team_invite",
        externalId: expect.any(String),
        email: "person@example.com",
        requestId: expect.any(String),
        variables: {
          inviterName: "Example Inviter",
          workspaceName: "Example Team",
          inviteUrl: "https://relay.example/join/example-invite",
        },
      },
    ]);

    const contacts = database.db.all<{ external_id: string }>(
      sql`SELECT external_id FROM mailwerk_contact`,
    );

    expect(contacts).toHaveLength(1);
    expect(contacts[0]?.external_id).toMatch(/^[a-f0-9-]{36}$/u);

    const delivery = database.db.all<{
      external_id: string;
      request_id: string;
      state: string;
    }>(sql`SELECT * FROM mailwerk_delivery`);

    expect(delivery).toHaveLength(2);
    expect(
      delivery.every(
        (row) =>
          row.external_id === contacts[0]?.external_id && row.state === "sent",
      ),
    ).toBe(true);
    expect(delivery[0]?.request_id).not.toBe(delivery[1]?.request_id);
    expect(JSON.stringify(delivery)).not.toContain("654321");
  });
  it("looks up an ambiguous send with its original request ID without sending again", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];

    const transport = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({
        url: input.toString(),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });

      if (calls.length === 1) throw new Error("Response lost after acceptance");

      return Response.json({ status: "sent" });
    });

    const sender = createMailwerkEmailSender({
      db: database.db,
      config,
      fetch: transport,
    });

    await sender.sendSignInCode({
      email: "person@example.com",
      code: "654321",
    });

    const row = database.db.get<{ request_id: string; state: string }>(
      sql`SELECT request_id,state FROM mailwerk_delivery`,
    );

    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
    expect(calls[1]?.url).toBe(
      `https://mail.example/v1/messages/request/${row?.request_id}`,
    );
    expect(row?.state).toBe("sent");
  });
  it("retains an unknown send and reuses its ID for an explicit retry", async () => {
    const requestIds: string[] = [];
    let resolved = false;

    const transport = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.body) {
        const body = JSON.parse(String(init.body));
        requestIds.push(body.requestId);
      }

      return Response.json({ status: resolved ? "sent" : "unknown" });
    });

    const sender = createMailwerkEmailSender({
      db: database.db,
      config,
      fetch: transport,
    });

    let requestId: string | undefined;

    try {
      await sender.sendSignInCode({
        email: "person@example.com",
        code: "654321",
      });
    } catch (error) {
      expect(error).toBeInstanceOf(EmailDeliveryError);

      if (!(error instanceof EmailDeliveryError)) throw error;
      expect(error.uncertain).toBe(true);
      requestId = error.requestId;
    }

    expect(requestId).toBeDefined();
    expect(database.db.get(sql`SELECT state FROM mailwerk_delivery`)).toEqual({
      state: "pending",
    });
    resolved = true;
    await sender.sendSignInCode({
      email: "person@example.com",
      code: "654321",
      requestId,
    });
    expect(requestIds).toEqual([requestId, requestId]);
    expect(
      database.db.all(sql`SELECT request_id FROM mailwerk_delivery`),
    ).toHaveLength(1);
  });
});
