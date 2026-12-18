export const CHUNK_RELOAD_STORAGE_KEY = "omnyo:chunk-reload";

export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const CHUNK_LOAD_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Loading (?:CSS )?chunk/iu;

const RETRY_DELAY_MS = 150;

export function isChunkLoadError(error: unknown): boolean {
  let current: unknown = error;

  for (let depth = 0; depth < 4 && current != null; depth += 1) {
    if (typeof current === "string") {
      return CHUNK_LOAD_ERROR_PATTERN.test(current);
    }

    if (current instanceof Error) {
      if (
        CHUNK_LOAD_ERROR_PATTERN.test(current.message) ||
        CHUNK_LOAD_ERROR_PATTERN.test(current.name)
      ) {
        return true;
      }

      current = current.cause;
      continue;
    }

    if (typeof current === "object" && "message" in current) {
      const message = (current as { message?: unknown }).message;

      if (typeof message === "string" && CHUNK_LOAD_ERROR_PATTERN.test(message)) {
        return true;
      }
    }

    break;
  }

  return false;
}

export function reloadOnceForChunkError(targetHref?: string): boolean {
  if (typeof window === "undefined") return false;

  const destination = targetHref
    ? new URL(targetHref, window.location.href).href
    : window.location.href;

  const now = Date.now();

  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);

    if (raw) {
      const parsed = JSON.parse(raw) as { at?: unknown; href?: unknown };

      if (
        parsed.href === destination &&
        typeof parsed.at === "number" &&
        now - parsed.at < CHUNK_RELOAD_COOLDOWN_MS
      ) {
        return false;
      }
    }

    window.sessionStorage.setItem(
      CHUNK_RELOAD_STORAGE_KEY,
      JSON.stringify({ at: now, href: destination }),
    );
  } catch {
    return false;
  }

  if (targetHref) {
    window.location.assign(destination);
  } else {
    window.location.reload();
  }

  return true;
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export async function loadChunkWithRetry<T>(
  loader: () => Promise<T>,
): Promise<T> {
  try {
    return await loader();
  } catch (error) {
    if (typeof window === "undefined" || !isChunkLoadError(error)) {
      throw error;
    }

    await wait(RETRY_DELAY_MS);

    try {
      return await loader();
    } catch (retryError) {
      if (isChunkLoadError(retryError) && reloadOnceForChunkError()) {
        return new Promise<never>(() => {});
      }

      throw retryError;
    }
  }
}

export function installChunkRecoveryListeners(): () => void {
  if (typeof window === "undefined") return () => {};

  const onPreloadError = (event: Event) => {
    event.preventDefault();
    reloadOnceForChunkError();
  };

  window.addEventListener("vite:preloadError", onPreloadError);

  return () => {
    window.removeEventListener("vite:preloadError", onPreloadError);
  };
}

export const ASSET_ERROR_RECOVERY_SCRIPT = `(function(){try{var s=document.currentScript,K=s.dataset.reloadStorageKey,M=Number(s.dataset.reloadCooldownMs);window.addEventListener("error",function(e){var t=e&&e.target;if(!t||(t.tagName!=="SCRIPT"&&!(t.tagName==="LINK"&&t.rel==="stylesheet")))return;var u=t.src||t.href||"";if(u.indexOf("/assets/")===-1)return;var now=Date.now(),h=window.location.href;try{var raw=sessionStorage.getItem(K);if(raw){var prev=JSON.parse(raw);if(prev&&prev.href===h&&now-prev.at<M)return}sessionStorage.setItem(K,JSON.stringify({at:now,href:h}))}catch(_){return}window.location.reload()},true)}catch(_){}})();`;
