import { usePathname, useRouter } from "expo-router";
import { useEffect } from "react";
import { SHELL_ROUTE_PATH } from "@/lib/shell/shell-links";
import { webViewShellHref } from "@/screens/shell/hrefs";
import { useProfiles } from "./ProfilesProvider";

export function ThreadOpenSignalHandler() {
  const { connection } = useProfiles();
  const router = useRouter();
  const pathname = usePathname();
  const realtime = connection?.client?.realtime ?? null;
  const profileId = connection?.profile.id;
  useEffect(() => {
    if (!realtime || profileId === undefined || isShellPathname(pathname)) {
      return;
    }

    return realtime.onThreadOpen((signal) => {
      if (pathnameIsThread(pathname, signal.threadId)) return;
      router.push(
        webViewShellHref({ profileId, path: `/threads/${signal.threadId}` }),
      );
    });
  }, [realtime, router, pathname, profileId]);

  return null;
}

function pathnameIsThread(pathname: string, threadId: string): boolean {
  return (
    pathname === `/threads/${threadId}` ||
    pathname.endsWith(`/threads/${threadId}`)
  );
}

/**
 * Every native tab hosts a page that opens realtime threads itself.
 */
function isShellPathname(pathname: string): boolean {
  return (
    pathname === SHELL_ROUTE_PATH || pathname.startsWith(`${SHELL_ROUTE_PATH}/`)
  );
}
