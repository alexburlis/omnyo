import type { Logger } from "@omnyo/config/logger-runtime";

export type HostDaemonLogger = Pick<
  Logger,
  "debug" | "info" | "warn" | "error"
>;
