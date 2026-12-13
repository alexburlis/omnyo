import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

const session = z.object({ id: z.uuid() }).strict();

export const contract = defineRpcContract({
  start: {
    input: session.extend({ offer: z.string().startsWith("v=0").max(65536) }),
    output: z.string().startsWith("v=0").max(65536),
  },
  heartbeat: { input: session, output: z.boolean() },
  stop: { input: session, output: z.null() },
});
