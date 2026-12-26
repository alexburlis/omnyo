import { z } from "zod";

const id = z.string().min(1);

const savedCapability = z.enum(["command", "read", "write", "inspect"]);

const capability = savedCapability.or(z.literal("spawn"));

const scope = z.enum(["chat", "project", "automation"]);

const decision = scope.or(z.enum(["once", "deny"]));

const automation = z.object({
  automationId: id,
  projectId: id,
  name: z.string(),
  fingerprint: id,
  sourceHostId: id,
});

const access = z.object({
  id,
  threadId: z.string(),
  threadTitle: z.string(),
  projectId: id,
  projectName: z.string(),
  sourceHostId: id,
  sourceName: z.string(),
  targetHostId: id,
  targetName: z.string(),
  automationId: id.nullable(),
  capability,
  createdAt: z.number(),
});

const request = access.extend({ detail: z.string(), expiresAt: z.number() });

const grant = access.extend({ scope, capability: savedCapability });

const event = access.extend({
  decision: decision.or(z.enum(["revoke", "expired"])),
});

export const machineAccessAutomaticSchema = z.union([
  z.strictObject({ targetHostId: id }),
  z.strictObject({ allMachines: z.literal(true) }),
]);

export type MachineAccessAutomatic = z.infer<
  typeof machineAccessAutomaticSchema
>;

const automaticGrant = z.object({
  id,
  targetHostId: id,
  createdAt: z.number(),
});

export const crossProjectCommandsSchema = z.union([
  z.strictObject({ enabled: z.boolean() }),
  z.strictObject({
    targetHostId: id,
    mode: z.enum(["inherit", "allow", "block"]),
  }),
]);

export type CrossProjectCommandsChange = z.infer<
  typeof crossProjectCommandsSchema
>;

export const machineAccessStateSchema = z.object({
  globalAutomatic: z
    .object({
      grantId: id.nullable(),
      audit: z.array(
        z.object({ id, createdAt: z.number(), enabled: z.boolean() }),
      ),
    })
    .optional(),
  crossProject: z
    .object({
      enabled: z.boolean(),
      overrides: z.array(z.object({ targetHostId: id, enabled: z.boolean() })),
    })
    .optional(),
  automatic: z.array(automaticGrant).optional(),
  automaticAudit: z
    .array(
      automaticGrant.extend({ targetName: z.string(), enabled: z.boolean() }),
    )
    .optional(),
  requests: z.array(request),
  grants: z.array(grant),
  audit: z.array(event),
  automations: z.array(automation),
});

export type MachineAccessRequest = z.infer<typeof request>;

export type MachineAccessGrant = z.infer<typeof grant>;

export type MachineAccessEvent = z.infer<typeof event>;

export type MachineAccessState = z.infer<typeof machineAccessStateSchema>;

export const machineAccessQuerySchema = z.strictObject({
  pending: z.literal("true").optional(),
});

export const machineAccessDecisionSchema = z.strictObject({ id, decision });

export const machineAccessAuthorizationSchema = automation
  .pick({ automationId: true, fingerprint: true, sourceHostId: true })
  .extend({ targetHostId: id, capability: savedCapability })
  .strict();

export const machineAccessRevocationSchema = z.strictObject({ id });
