const blockers = new Set<() => boolean>();

export function registerWebInterfaceRefreshBlocker(blocker: () => boolean) {
  blockers.add(blocker);

  return () => {
    blockers.delete(blocker);
  };
}

export function holdWebInterfaceRefresh(): () => void {
  return registerWebInterfaceRefreshBlocker(() => true);
}

export function isWebInterfaceRefreshBlocked(): boolean {
  for (const blocker of blockers) {
    if (blocker()) return true;
  }

  return false;
}
