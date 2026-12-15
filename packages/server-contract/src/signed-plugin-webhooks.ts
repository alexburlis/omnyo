export const SENTRY_WEBHOOK_MAX_BYTES = 1024 * 1024;

const connectorLimit = 64 * 1024;

export function signedPluginWebhook(method: string, path: string) {
  if (method !== "POST") return null;

  switch (path) {
    case "/api/v1/plugins/sentry/http/webhook":
      return {
        maxBytes: SENTRY_WEBHOOK_MAX_BYTES,
        builtin: null,
        handler: "/webhook",
      };
    case "/api/v1/plugins/omnyo--slack-bot/http/events":
      return {
        maxBytes: connectorLimit,
        builtin: "slack-bot",
        handler: "/events",
      };
    case "/api/v1/plugins/omnyo--linear-bot/http/webhook":
      return {
        maxBytes: connectorLimit,
        builtin: "linear-bot",
        handler: "/webhook",
      };
    default:
      return /^\/api\/v1\/plugins\/automations\/http\/webhooks\/[a-zA-Z0-9_-]{1,128}$/u.test(
        path,
      )
        ? {
            maxBytes: connectorLimit,
            builtin: "automations",
            handler: "/webhooks/:hookId",
          }
        : null;
  }
}
