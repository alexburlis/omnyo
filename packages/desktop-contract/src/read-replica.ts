import { z } from "zod";

export const OMNYO_DESKTOP_READ_REPLICA_GRANT_CHANNEL =
  "omnyo-desktop:read-replica-grant";

export const OMNYO_DESKTOP_GET_READ_REPLICA_SCOPE_CHANNEL =
  "omnyo-desktop:get-read-replica-scope";

export const OMNYO_DESKTOP_READ_REPLICA_SCOPE_CHANGED_CHANNEL =
  "omnyo-desktop:read-replica-scope-changed";

export const omnyoDesktopReadReplicaScopeSchema = z
  .object({
    serverOrigin: z.url(),
    serverIdentity: z.string().min(1),
  })
  .strict();

export type OmnyoDesktopReadReplicaScope = z.infer<
  typeof omnyoDesktopReadReplicaScopeSchema
>;
