import { z } from "zod";

export const readReplicaScopeSchema = z.strictObject({
  serverOrigin: z
    .string()
    .url()
    .refine((value) => {
      const url = new URL(value);

      return url.protocol === "https:" && url.origin === value;
    }),
  serverIdentity: z.string().min(1).max(4096),
});

export type ReadReplicaScope = z.infer<typeof readReplicaScopeSchema>;

export function parseReadReplicaScope(value: unknown): ReadReplicaScope | null {
  const parsed = readReplicaScopeSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}
