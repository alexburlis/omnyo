import { z } from "zod";
import { botOperations } from "./bot-operation-catalog.js";

export { mapping, botOperations } from "./bot-operation-catalog.js";

export const proposedReads = z
  .array(
    z.strictObject({
      operation: z.enum(
        Object.keys(botOperations) as (keyof typeof botOperations)[],
      ),
      purpose: z.string().trim().min(1).max(500),
      required: z.boolean(),
    }),
  )
  .max(5);
