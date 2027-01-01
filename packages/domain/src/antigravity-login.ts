import { z } from "zod";

export const ANTIGRAVITY_LOGIN_CODE_MAX_LENGTH = 4096;

export const ANTIGRAVITY_INTERACTIVE_SESSION_REQUIRED =
  "Antigravity requires an interactive Windows session. Use the Windows desktop where you signed in. This worker cannot check the saved sign-in.";

// SAFETY: Only open Google's authorization endpoint from CLI output.
export function isAntigravityLoginUrl(url: string): boolean {
  return /^https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?[^#\\\s\p{Cc}]+$/u.test(
    url,
  );
}

const invalidRequest = { error: "Invalid Antigravity login request" };

export const antigravityLoginRequestSchema = z.discriminatedUnion("action", [
  z.strictObject(
    { action: z.enum(["start", "cancel"]), attemptId: z.uuid() },
    invalidRequest,
  ),
  z.strictObject(
    {
      action: z.literal("submit"),
      attemptId: z.uuid(),
      code: z
        .string()
        .trim()
        .min(1)
        .max(ANTIGRAVITY_LOGIN_CODE_MAX_LENGTH)
        .regex(/^[^\s\p{Cc}]+$/u, "Invalid authorization code"),
    },
    invalidRequest,
  ),
]);

export type AntigravityLoginRequest = z.infer<
  typeof antigravityLoginRequestSchema
>;

export const antigravityLoginResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("challenge"),
    url: z.string().refine(isAntigravityLoginUrl, "Invalid authorization URL"),
  }),
  z.strictObject({
    status: z.enum([
      "ready",
      "cancelled",
      "unavailable",
      "interactive_session_required",
      "expired",
      "busy",
      "failed",
    ]),
  }),
]);

export type AntigravityLoginResult = z.infer<
  typeof antigravityLoginResultSchema
>;
