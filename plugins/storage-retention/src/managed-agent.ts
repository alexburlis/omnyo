import type { PluginApi } from "@omnyo/plugin-sdk";
import { managedOwnerRequestSchema } from "./managed-contract.js";
import type { ManagedService } from "./managed-service.js";

export function registerManagedAgent(api: PluginApi, service: ManagedService) {
  api.agents.registerTool({
    name: "ManagedScratch",
    description:
      "Allocate fresh managed scratch or record the native owner's keep/release decision. Omit expectedOutputs until absolute paths are known. Inspect before verify-outputs or release and supply the current revision and snapshotDigest. For each copied output supply its sourceRelativePath and permanent path. Verification grants nothing. Release records a proposal and removes nothing. Administrative review and policy changes are separate account actions.",
    parameters: managedOwnerRequestSchema,
    async execute(input, ctx) {
      try {
        const state = await service.owner(input, ctx);

        return JSON.stringify({
          message:
            input.request.action === "release"
              ? "The release decision was recorded. Nothing was removed. Cleanup still requires settled consumers, policy or review, and host safety checks."
              : input.request.action === "verify-outputs"
                ? "The mapped outputs matched. This preview grants no cleanup authority."
                : "The managed scratch request completed.",
          ...state,
        });
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
          isError: true,
        };
      }
    },
  });
  api.agents.configure(() => ({
    tools: ["ManagedScratch"],
    skills: ["storage-retention"],
    instructions:
      "Use ManagedScratch for fresh disposable intermediates with a stable request key, disposition, role, finite byte budget, free-space reserve and immutable restore inputs. Use vm-install for VMs. Existing directories cannot be enrolled. Stop at budget and request a native extension. Register consuming chats. After consumers stop, copy outputs outside all scratch. Protect thread copies with storage-retention.json. Inspect, verify-outputs with sourceRelativePath for each copy, then release with outcome, paths and removal conditions. Release removes nothing. See storage-retention for review and the seven-day restore period.",
  }));
}
