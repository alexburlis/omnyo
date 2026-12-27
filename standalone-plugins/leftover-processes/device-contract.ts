import { z } from "zod";

export const backend = z.enum(["android", "apple"]);

export type Backend = z.infer<typeof backend>;

export const simulatorAdvisory = z.object({
  kind: z.literal("explicit-user-shutdown"),
  reason: z.string(),
  processCount: z.number().int().positive(),
  memoryBytes: z.number().nonnegative(),
});

export type SimulatorAdvisory = z.infer<typeof simulatorAdvisory>;

export const standaloneSimulatorAdvisory = simulatorAdvisory.extend({
  pids: z.array(z.number().int().positive()),
});

export type StandaloneSimulatorAdvisory = z.infer<typeof standaloneSimulatorAdvisory>;

export const device = z.object({
  backend,
  pid: z.number().int().positive(),
  startedAt: z.string(),
  members: z.array(z.number().int().positive()),
  memoryBytes: z.number().nonnegative().nullable(),
  source: z.enum(["rss", "footprint", "mixed", "unknown"]),
  deviceId: z.string().optional(),
  keep: z.boolean().optional(),
  owner: z.string().optional(),
  reason: z.string().optional(),
  nextStopAt: z.number().nullable().optional(),
  advisory: simulatorAdvisory.optional(),
});

export type Device = z.infer<typeof device>;

export const deviceInventory = z.object({
  devices: z.array(device),
  failures: z.array(z.string()),
  lastSuccess: z.record(backend, z.number().nullable()).optional(),
  simulatorAdvisories: z.array(standaloneSimulatorAdvisory).optional(),
});

export type DeviceInventory = z.infer<typeof deviceInventory>;

export const target = z
  .object({
    hostId: z.string().regex(/^[\w-]{1,128}$/),
    backend,
    deviceId: z.string().regex(/^[\w.-]{1,128}$/),
  })
  .strict();

export const boot = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string().min(1),
  generation: z.string().min(1),
  port: z.number().int().min(5554).max(5682).nullable(),
});

export const owned = target.extend({ id: z.string().uuid(), boot });

export const startInput = target.extend({ id: z.string().uuid() });

export type Target = z.infer<typeof target>;

export type Boot = z.infer<typeof boot>;

export type Owned = z.infer<typeof owned>;

export type Launch = z.infer<typeof startInput>;

export const deviceHostContract = {
  deviceOff: { input: startInput, output: z.boolean() },
  deviceStart: { input: startInput, output: boot },
  deviceCheck: { input: owned, output: z.string().nullable() },
  deviceStop: { input: owned, output: z.enum(["stopped", "uncertain"]) },
};
