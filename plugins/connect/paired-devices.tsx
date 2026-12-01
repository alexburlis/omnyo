import { useCallback, useEffect, useState } from "react";
import { usePluginResource, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import type { connectRpcContract } from "./src/rpc.js";
import type { PairedDevices } from "./src/hosted.js";

export function PairedDeviceList() {
  const rpc = useRpc<typeof connectRpcContract>();

  const [lastDevices, setLastDevices] = useState<
    PairedDevices["devices"] | null
  >(null);

  const resource = usePluginResource({
    key: ["paired-devices"],
    staleTime: 60_000,
    load: async () => (await rpc.call("listPairedDevices")).devices,
  });

  useEffect(() => {
    if (resource.data !== undefined) {
      setLastDevices(resource.data);
    }
  }, [resource.data]);

  const refresh = useCallback(() => {
    resource.invalidate();
    void resource.refresh().catch(() => undefined);
  }, [resource]);

  const devices = resource.data ?? lastDevices;
  const loading = resource.status === "loading" || resource.isRefreshing;
  const failed = resource.status === "error" && devices === null;

  return (
    <section
      aria-label="Paired devices"
      className="mt-4 space-y-2.5 border-t border-border-seam pt-3"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xs font-medium">Paired devices</h3>
        <Button variant="ghost" size="sm" onClick={refresh} disabled={loading}>
          Refresh
        </Button>
      </div>
      {devices === null && loading ? (
        <p role="status" className="text-xs text-subtle-foreground">
          Loading devices…
        </p>
      ) : failed || devices === null ? (
        <p role="alert" className="text-xs text-destructive-text">
          Could not load paired devices. Try Refresh.
        </p>
      ) : devices.length === 0 ? (
        <p className="text-xs text-subtle-foreground">
          No devices are paired with this server.
        </p>
      ) : (
        <ul className="divide-y divide-border-seam">
          {devices.map((device) => (
            <li key={device.id} className="min-w-0 py-2">
              <p className="break-words text-sm font-medium">
                {device.name ?? "Unnamed device"}
              </p>
              <p className="break-all text-xs text-subtle-foreground">
                {device.id}
              </p>
              <p className="text-xs text-subtle-foreground">
                {device.lastSeenAt === null
                  ? "No activity yet"
                  : `Last active ${new Date(device.lastSeenAt).toLocaleString()}`}
              </p>
              <p className="text-xs text-subtle-foreground">
                Paired {new Date(device.createdAt).toLocaleDateString()}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
