import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { RelayDb } from "../db.js";

export type RelayEmailProviderConfig =
  | { kind: "mailwerk"; url: string; apiKey: string; projectSlug: string }
  | { kind: "local" };

export interface SignInCodeMail {
  email: string;
  code: string;
  requestId?: string;
}

export interface TeamInviteMail {
  email: string;
  inviterName: string;
  workspaceName: string;
  inviteUrl: string;
  requestId?: string;
}

export interface RelayEmailSender {
  sendSignInCode(input: SignInCodeMail): Promise<void>;
  sendTeamInvite(input: TeamInviteMail): Promise<void>;
}

export class EmailDeliveryError extends Error {
  constructor(
    readonly requestId: string,
    readonly uncertain: boolean,
  ) {
    super(
      uncertain ? "Email delivery is checking status" : "Email delivery failed",
    );
    this.name = "EmailDeliveryError";
  }
}

const messageSchema = z.object({
  status: z.enum(["sent", "failed", "unknown"]),
});

/** A capture adapter for reserved local/test hosts; never prints codes or addresses. */
export function createLocalEmailSender() {
  const messages: (SignInCodeMail | TeamInviteMail)[] = [];

  function capture(input: SignInCodeMail | TeamInviteMail): void {
    if (messages.length === 20) messages.shift();
    messages.push({ ...input });
  }

  return {
    messages,
    async sendSignInCode(input: SignInCodeMail) {
      capture(input);
    },
    async sendTeamInvite(input: TeamInviteMail) {
      capture(input);
    },
  } satisfies RelayEmailSender & {
    messages: (SignInCodeMail | TeamInviteMail)[];
  };
}

export function createMailwerkEmailSender(options: {
  db: RelayDb;
  config: Extract<RelayEmailProviderConfig, { kind: "mailwerk" }>;
  fetch?: typeof fetch;
}): RelayEmailSender {
  const { db, config } = options;
  const base = new URL(config.url);

  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error("Mailwerk requires an HTTPS service URL");
  }

  if (!config.apiKey.trim() || !config.projectSlug.trim())
    throw new Error("Mailwerk configuration is incomplete");
  const transport = options.fetch ?? fetch;

  async function request(path: string, body?: unknown): Promise<Response> {
    return transport(new URL(path, base), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
  }

  async function send(
    emailValue: string,
    template: "sign_in_code" | "team_invite",
    variables: Record<string, string>,
    retryId?: string,
  ): Promise<void> {
    const email = z.email().parse(emailValue.trim().toLowerCase());

    const requestId =
      retryId === undefined ? randomUUID() : z.uuid().parse(retryId);

    const externalId = db.transaction((tx) => {
      tx.run(
        sql`INSERT INTO mailwerk_contact (external_id, email, created_at) VALUES (${randomUUID()}, ${email}, ${Date.now()}) ON CONFLICT(email) DO NOTHING`,
      );

      const contact = tx.get<{ externalId: string }>(
        sql`SELECT external_id AS externalId FROM mailwerk_contact WHERE email = ${email}`,
      );

      if (!contact) throw new Error("Email recipient was not recorded");
      tx.run(
        sql`INSERT INTO mailwerk_delivery (request_id, external_id, template, state, created_at) VALUES (${requestId}, ${contact.externalId}, ${template}, 'pending', ${Date.now()}) ON CONFLICT(request_id) DO NOTHING`,
      );

      const delivery = tx.get<{ externalId: string; template: string }>(
        sql`SELECT external_id AS externalId, template FROM mailwerk_delivery WHERE request_id = ${requestId}`,
      );

      if (
        delivery?.externalId !== contact.externalId ||
        delivery.template !== template
      )
        throw new Error("Email retry does not match the original recipient");

      return contact.externalId;
    });

    let response: Response | undefined;

    try {
      response = await request("/v1/transactional", {
        template,
        externalId,
        email,
        requestId,
        variables,
      });

      if (!response.ok && response.status < 500) {
        db.run(
          sql`UPDATE mailwerk_delivery SET state = 'failed' WHERE request_id = ${requestId}`,
        );
        throw new EmailDeliveryError(requestId, false);
      }

      if (!response.ok) response = undefined;

      if (response) {
        const result = messageSchema.safeParse(await response.json());

        if (result.success && result.data.status !== "unknown") {
          db.run(
            sql`UPDATE mailwerk_delivery SET state = ${result.data.status} WHERE request_id = ${requestId}`,
          );

          if (result.data.status === "sent") return;
          throw new EmailDeliveryError(requestId, false);
        }
      }
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
    }

    try {
      const lookup = await request(`/v1/messages/request/${requestId}`);

      if (lookup.ok) {
        const result = messageSchema.safeParse(await lookup.json());

        if (result.success && result.data.status !== "unknown") {
          db.run(
            sql`UPDATE mailwerk_delivery SET state = ${result.data.status} WHERE request_id = ${requestId}`,
          );

          if (result.data.status === "sent") return;
          throw new EmailDeliveryError(requestId, false);
        }
      }
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
    }

    throw new EmailDeliveryError(requestId, true);
  }

  return {
    sendSignInCode: ({ email, code, requestId }) =>
      send(email, "sign_in_code", { code }, requestId),
    sendTeamInvite: ({
      email,
      inviterName,
      workspaceName,
      inviteUrl,
      requestId,
    }) =>
      send(
        email,
        "team_invite",
        { inviterName, workspaceName, inviteUrl },
        requestId,
      ),
  };
}
