const INOTIFY_WATCH_LIMIT_HINT =
  "inotify watch limit reached; see fs.inotify.max_user_watches";

export function toWatchErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "Unknown watch error";
}

export function describeSubscribeFailure(message: string): string {
  if (
    message.includes("inotify_add_watch") &&
    message.includes("No space left on device") &&
    !message.includes(INOTIFY_WATCH_LIMIT_HINT)
  ) {
    return `${message} (${INOTIFY_WATCH_LIMIT_HINT})`;
  }

  return message;
}

/** A child may vanish between directory enumeration and native watch registration. */
export function isMissingWatchPath(message: string): boolean {
  return (
    message.startsWith("Watched path does not exist yet: ") ||
    (message.includes("inotify_add_watch") &&
      /No such file or directory|\bENOENT\b/u.test(message)) ||
    (message.startsWith("error watching ") &&
      message.endsWith(": No such file or directory")) ||
    message.startsWith("ENOENT:")
  );
}
