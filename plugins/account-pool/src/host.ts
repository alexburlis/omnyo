import { nativeWorkflowEligibility } from "./native-workflow-eligibility.js";
import { completeWorkflowCli } from "./workflow-cli.js";
import { workflowHostContract } from "./workflow-contract.js";
import { experimental_defineHostEntry } from "@omnyo/plugin-sdk/host";

export default experimental_defineHostEntry({
  contract: workflowHostContract,
  handlers: {
    workflowModelCapabilities: (input, context) =>
      input.maintenance
        ? {
            available: false as const,
            code: "allowance_unavailable" as const,
            message: "Maintenance requires the reviewed pool account.",
          }
        : nativeWorkflowEligibility(input, context.signal),
    workflowModelComplete: (input, context) =>
      completeWorkflowCli(input, context.signal),
  },
});
