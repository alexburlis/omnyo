import {
  usableNativeReadGrant,
  type NativeReadGrant,
  type ReadGrantOperation,
} from "@omnyo/domain/native-read-grant";
import { prepareEnrolledAppShell } from "./enrolled-app-shell";
import { getNativeShell } from "./native-shell/native-shell";
import { getOmnyoDesktopInfo } from "./omnyo-desktop";

export type { NativeReadGrant };

async function request(
  operation: ReadGrantOperation,
): Promise<NativeReadGrant | null> {
  const desktop = getOmnyoDesktopInfo();
  const native = getNativeShell();
  let value: unknown;

  if (desktop?.readReplicaGrant) {
    value = await desktop.readReplicaGrant(operation);
  } else if (native?.has("read-replica-grant")) {
    const response = await native.request("read-replica-grant", { operation });
    value =
      response && typeof response === "object"
        ? Reflect.get(response, "grant")
        : null;
  }

  const grant = usableNativeReadGrant(value);

  if (grant?.serverOrigin !== window.location.origin) return null;

  if (operation === "refresh") prepareEnrolledAppShell();

  return grant;
}

export const getNativeReadGrant = () => request("get");

export const refreshNativeReadGrant = () => request("refresh");

export async function clearNativeReadGrant(): Promise<void> {
  await request("clear");
}
