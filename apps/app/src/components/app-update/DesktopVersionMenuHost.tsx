import { useDesktopVersionMenuSync } from "@/hooks/useVersionSummary";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

function DesktopVersionMenuSync() {
  useDesktopVersionMenuSync();

  return null;
}

/** Fills the desktop Help menu with this window's server, interface and update status. */
export function DesktopVersionMenuHost() {
  return getOmnyoDesktopInfo()?.setVersionSummary === undefined ? null : (
    <DesktopVersionMenuSync />
  );
}
