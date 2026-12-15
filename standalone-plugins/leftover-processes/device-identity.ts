export function appleTarget(command: string) {
  return (
    /(?:^|\s)\/.*\/CoreSimulator\/Devices\/([0-9A-Fa-f-]{36})\/data\/var\/run\/launchd_bootstrap\.plist(?:\s|$)/
      .exec(command)?.[1]
      ?.toUpperCase() ?? null
  );
}

export function androidTarget(command: string) {
  return /\s(?:-avd\s+|@)([a-zA-Z0-9_-][a-zA-Z0-9._-]{0,126})(?:\s|$)/.exec(command)?.[1] ?? null;
}
