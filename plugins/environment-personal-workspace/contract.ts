import { defineRpcContract } from "@omnyo/plugin-sdk";
import { experimental_privateWorkspaceHostContract } from "@omnyo/plugin-sdk/host";
import { z } from "zod";

export type {
  ProtectedDirectoryKey,
  ProtectedDirectory,
} from "@omnyo/plugin-sdk/host";

export const personalWorkspaceHostContract = defineRpcContract({
  ...experimental_privateWorkspaceHostContract,
  createWorkspace: {
    input: z
      .object({
        pathKey: z.string().min(1),
      })
      .strict(),
    output: z.object({ path: z.string().min(1) }).strict(),
  },
  removeWorkspace: {
    input: z
      .object({
        pathKey: z.string().min(1),
        path: z.string().min(1).nullable(),
      })
      .strict(),
    output: z.object({ removed: z.boolean() }).strict(),
  },
});
