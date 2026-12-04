import { join } from "node:path";
import {
  DEFAULT_OMNYO_SENTRY_DSN,
  DEFAULT_OMNYO_USAGE_COLLECTOR_URL,
} from "@omnyo/config/default-sentry";

export function createPublicBetaEnvironment(
  profilePath: string,
  inheritedEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    OMNYO_DESKTOP_RELEASE_CHANNEL: "public-beta",
    OMNYO_DATA_DIR: join(profilePath, "local-instance"),
    OMNYO_SERVER_PORT: "47431",
    OMNYO_HOST_DAEMON_PORT: "47434",
    OMNYO_SERVER_BIND_HOST: "127.0.0.1",
    OMNYO_TELEMETRY:
      inheritedEnv.OMNYO_TELEMETRY === "false" ? "false" : "true",
    OMNYO_USAGE_COLLECTOR_URL:
      inheritedEnv.OMNYO_USAGE_COLLECTOR_URL === ""
        ? ""
        : DEFAULT_OMNYO_USAGE_COLLECTOR_URL,
    OMNYO_SENTRY_DSN:
      inheritedEnv.OMNYO_SENTRY_DSN === "" ? "" : DEFAULT_OMNYO_SENTRY_DSN,
    OMNYO_DESKTOP_APP_URL: "",
  };
}
