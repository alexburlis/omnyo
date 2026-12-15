import type { PluginCliContext, PluginCliResult } from "@omnyo/plugin-sdk";
import type { DeviceService } from "./device-service";
import { target } from "./device-contract";

const usage =
  "omnyo leftover-processes device list | start <android|apple> <dedicated-id> [--keep] | acquire <lease> | release <lease> <claim> | keep|unkeep|reconcile <lease>";

export const deviceCommand = {
  name: "device",
  summary: "Track dedicated headless devices on this chat’s machine",
  usage,
};

export async function deviceCli(
  service: DeviceService,
  args: readonly string[],
  context: PluginCliContext,
  resolveHost: (thread: string) => Promise<string>,
): Promise<PluginCliResult> {
  const [command, id, value, extra] = args.filter((v) => v !== "--json");
  const count = args.filter((v) => v !== "--json").length;

  const result = (
    data:
      | ReturnType<DeviceService["list"]>
      | ReturnType<DeviceService["get"]>
      | ReturnType<DeviceService["acquire"]>
      | { released: boolean }
      | { kept: boolean },
  ) => ({ exitCode: 0, stdout: JSON.stringify(data) });

  const thread = context.threadId;

  try {
    if (command === "list" && count === 1) return result(service.list());

    if (!thread || !id) throw Error(usage);
    const hostId = await resolveHost(thread);

    if (command === "start" && value && (count === 3 || (count === 4 && extra === "--keep"))) {
      if (
        id === "android"
          ? !/^Omnyo_[A-Za-z0-9_-]+$/.test(value)
          : !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/.test(value)
      )
        throw Error(usage);

      return result(
        await service.start(
          target.parse({ backend: id, deviceId: value, hostId }),
          thread,
          extra === "--keep",
        ),
      );
    }

    if (service.get(id).hostId !== hostId) throw Error("Lease belongs to another machine");

    if (command === "release" && count === 3 && value) {
      service.release(id, thread, value);

      return result({ released: true });
    }

    if (count !== 2) throw Error(usage);

    if (command === "acquire") return result(service.acquire(id, thread));

    if (command === "keep" || command === "unkeep") {
      service.keep(id, thread, command === "keep");

      return result({ kept: command === "keep" });
    }

    if (command === "reconcile") return result(await service.reconcile(id, thread));
    throw Error(usage);
  } catch (error) {
    return {
      exitCode: 1,
      stderr:
        error instanceof Error && error.message === usage
          ? usage
          : "Device action refused. Check the owning chat, host and device list.",
    };
  }
}
