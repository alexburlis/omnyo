import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const machineOsSchema = z.enum(["macos", "windows", "linux"]);

export type MachineOs = z.infer<typeof machineOsSchema>;

export const machineFactsSchema = z
  .object({
    availableParallelism: z.number().int().positive(),
    totalMemoryBytes: z.number().int().positive().optional(),
    os: machineOsSchema,
    arch: z.string().min(1),
    tools: z
      .object({
        xcode: z.boolean(),
        iosSimulator: z.boolean().optional(),
        nvidiaGpu: z.string().min(1).nullable(),
      })
      .strict(),
  })
  .strict();

export type MachineFacts = z.infer<typeof machineFactsSchema>;

export const hostLoadAverageSchema = z
  .object({
    loadavg1m: z.number().finite().nonnegative(),
    availableParallelism: z.number().int().positive(),
  })
  .strict();

export type HostLoadAverage = z.infer<typeof hostLoadAverageSchema>;

export const concurrencyLimitHostContract = defineRpcContract({
  getCapacity: {
    input: z.null(),
    output: z
      .object({
        availableParallelism: z.number().int().positive(),
      })
      .strict(),
  },
  getLoadAverage: {
    input: z.null(),
    output: hostLoadAverageSchema,
  },
  getMachineFacts: {
    input: z.null(),
    output: machineFactsSchema,
  },
});
