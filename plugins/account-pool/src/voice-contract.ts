import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

const session = z.object({ id: z.uuid() }).strict();

export const voiceAnswer = z.string().startsWith("v=0").max(65536).nullable();

export const voicePoolContract = defineRpcContract({
  "experimental_voice.v1.start": {
    input: session.extend({ offer: z.string().startsWith("v=0").max(65536) }),
    output: voiceAnswer,
  },
  "experimental_voice.v1.heartbeat": { input: session, output: z.boolean() },
  "experimental_voice.v1.stop": { input: session, output: z.null() },
});
