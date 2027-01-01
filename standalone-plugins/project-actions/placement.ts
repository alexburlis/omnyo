import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";

const changed = "omnyo:project-actions-placement";

const ids = z.array(z.string());

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);

  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

function read(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parse(raw: string | null) {
  try {
    return new Set(ids.parse(JSON.parse(raw ?? "[]")));
  } catch {
    return new Set<string>();
  }
}

export function usePlacement(projectId: string | null) {
  const key = "omnyo.project-actions.menu-only." + projectId;

  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );

  return useMemo(
    () => ({
      menuOnly: parse(raw),
      setMenuOnly(id: string, hidden: boolean) {
        const next = parse(read(key));

        if (hidden) next.add(id);
        else next.delete(id);

        try {
          window.localStorage.setItem(key, JSON.stringify([...next]));
        } catch {
          return false;
        }

        window.dispatchEvent(new Event(changed));

        return true;
      },
    }),
    [key, raw],
  );
}
