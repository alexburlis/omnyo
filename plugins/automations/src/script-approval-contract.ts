import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

import { approval, detail } from "./script-approval-schema.js";

export type { Approval, ApprovalDetail } from "./script-approval-schema.js";

export const scriptApprovalContract = defineRpcContract({
  automation_approvals: {
    input: z.strictObject({}),
    output: z.strictObject({ requests: z.array(approval) }),
  },
  automation_approval_detail: {
    input: z.strictObject({ id: z.string().min(1) }),
    output: detail,
  },
  automation_approval_decide: {
    input: z.strictObject({
      id: z.string().min(1),
      review: z.string().length(64),
      action: z.enum(["approve", "decline", "revoke"]),
    }),
    output: z.strictObject({ ok: z.literal(true) }),
  },
});
