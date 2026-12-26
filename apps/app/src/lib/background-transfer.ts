import { isLoopbackHostname } from "./loopback-hostname";

export function isSaveDataEnabled(): boolean {
  if (typeof navigator === "undefined") return false;

  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean } }
  ).connection;

  return connection?.saveData === true;
}

export function canPreloadLocalContent(): boolean {
  return (
    typeof location !== "undefined" &&
    isLoopbackHostname(location.hostname) &&
    !isSaveDataEnabled()
  );
}
