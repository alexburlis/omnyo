import type { ChildProcess, Serializable } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { APP_SURFACE_DESKTOP, APP_SURFACE_ENV_NAME } from "./app-surface.js";

const label = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);

export const botOwnerRequest = z.strictObject({
  channel: z.literal("omnyo-bot-owner/request"),
  nonce: z.uuid(),
  challenge: z.strictObject({
    id: label.min(8),
    installationId: label,
    account: label,
    device: label,
    scriptAction: z.enum(["approve", "decline", "revoke"]).optional(),
    expiresAt: z.number().int().positive(),
  }),
});

export const botOwnerCancel = z.strictObject({
  channel: z.literal("omnyo-bot-owner/cancel"),
  nonce: z.uuid(),
});

const botOwnerDecision = z.strictObject({
  channel: z.literal("omnyo-bot-owner/decision"),
  nonce: z.uuid(),
  allowed: z.boolean(),
});

export type BotOwnerChallenge = z.infer<typeof botOwnerRequest>["challenge"];

export type BotOwnerDialog = (
  challenge: BotOwnerChallenge,
  signal?: AbortSignal,
) => Promise<boolean>;

export function createBotOwnerDialog(): BotOwnerDialog | null {
  if (
    process.env[APP_SURFACE_ENV_NAME] !== APP_SURFACE_DESKTOP ||
    !process.connected ||
    !process.send
  )
    return null;

  const send = process.send.bind(process);

  return (challenge, signal) =>
    new Promise<boolean>((resolve) => {
      const remaining = challenge.expiresAt - Date.now();

      if (
        signal?.aborted ||
        !process.connected ||
        remaining <= 0 ||
        remaining > 300_000
      ) {
        resolve(false);

        return;
      }

      const nonce = randomUUID();

      const finish = (allowed: boolean) => {
        clearTimeout(timer);
        process.off("message", receive);
        process.off("disconnect", deny);
        signal?.removeEventListener("abort", cancel);
        resolve(
          allowed && process.connected && Date.now() < challenge.expiresAt,
        );
      };

      const receive = (message: unknown) => {
        const result = botOwnerDecision.safeParse(message);

        if (result.success && result.data.nonce === nonce)
          finish(result.data.allowed);
      };

      const deny = () => finish(false);

      const post = (message: Serializable) => {
        try {
          send(message, (error: Error | null) => {
            if (error) deny();
          });
        } catch {
          deny();
        }
      };

      const cancel = () => {
        deny();

        if (process.connected)
          post({ channel: "omnyo-bot-owner/cancel", nonce });
      };

      const timer = setTimeout(cancel, remaining);
      process.on("message", receive);
      process.once("disconnect", deny);
      signal?.addEventListener("abort", cancel, { once: true });
      post({ channel: "omnyo-bot-owner/request", challenge, nonce });
    });
}

export function relayBotOwnerDialog(child: ChildProcess): void {
  const request = (message: Serializable) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "channel" in message &&
      (message.channel === "omnyo-bot-owner/request" ||
        message.channel === "omnyo-bot-owner/cancel") &&
      process.connected
    ) {
      process.send?.(message, (error: Error | null) => {
        if (error && child.connected) child.disconnect();
      });
    }
  };

  const decision = (message: Serializable) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "channel" in message &&
      message.channel === "omnyo-bot-owner/decision" &&
      child.connected
    ) {
      child.send(message, (error) => {
        if (error && child.connected) child.disconnect();
      });
    }
  };

  const disconnect = () => {
    if (child.connected) child.disconnect();
  };

  process.on("message", decision);
  process.once("disconnect", disconnect);
  process.channel?.unref();
  child.on("message", request);
  child.once("disconnect", () => {
    process.off("message", decision);
    process.off("disconnect", disconnect);
    child.off("message", request);
  });
}
