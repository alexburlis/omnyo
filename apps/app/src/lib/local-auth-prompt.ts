let localAuthRequired = false;

const listeners = new Set<(required: boolean) => void>();

export function isLocalAuthRequired(): boolean {
  return localAuthRequired;
}

export function subscribeLocalAuthRequired(
  listener: (required: boolean) => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function setLocalAuthRequired(next: boolean): void {
  if (localAuthRequired === next) {
    return;
  }

  localAuthRequired = next;

  for (const listener of listeners) {
    listener(next);
  }
}

export async function checkLocalAuthRequired(
  response: Response,
): Promise<boolean> {
  if (
    response.status !== 401 ||
    response.headers.get("x-omnyo-gate-reauth") === "1"
  ) {
    return false;
  }

  try {
    const body = (await response.clone().json()) as { code?: unknown };

    if (body?.code === "local_auth_required") {
      setLocalAuthRequired(true);

      return true;
    }
  } catch {
    return false;
  }

  return false;
}
