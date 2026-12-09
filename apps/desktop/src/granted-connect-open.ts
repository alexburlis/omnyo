import type { ConnectDesktopSessionResult } from "./connect-desktop-session.js";

export async function beginGrantedConnectOpen(args: {
  authenticate(): Promise<ConnectDesktopSessionResult>;
  hasGrant(): Promise<boolean>;
  open(isAuthorized: () => boolean): Promise<boolean>;
  revoke(): Promise<void>;
  isCurrent(): boolean;
}): Promise<{
  authentication: ConnectDesktopSessionResult;
  earlyPage: Promise<boolean> | null;
}> {
  let allowed = true;

  const authentication = args.authenticate().then(async (result) => {
    if (!result.ok && result.code === "unauthorized" && args.isCurrent()) {
      allowed = false;
      await args.revoke();
    }

    return result;
  });

  const granted = await args.hasGrant();
  const stillAuthorized = () => allowed && args.isCurrent();

  const earlyPage =
    granted && stillAuthorized() ? args.open(stillAuthorized) : null;

  return { authentication: await authentication, earlyPage };
}
