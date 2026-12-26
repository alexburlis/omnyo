import { z } from "zod";

const hostDaemonSkillTreeEntrySchema = z
  .object({
    path: z.string().min(1),
    mode: z.number().int().min(0).max(0o777),
    contentBase64: z.string(),
  })
  .strict();

export const hostDaemonSkillTreeSchema = z
  .object({
    treeHash: z.string().regex(/^[a-f0-9]{64}$/u),
    entries: z.array(hostDaemonSkillTreeEntrySchema),
  })
  .strict();

export type HostDaemonSkillTree = z.infer<typeof hostDaemonSkillTreeSchema>;
