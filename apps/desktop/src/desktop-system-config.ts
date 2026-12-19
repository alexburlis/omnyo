import {
  appCommandIdSchema,
  appKeybindingSchema,
  type AppKeybinding,
  type AppKeybindings,
} from "@omnyo/domain";
import { z } from "zod";

const desktopKeybindingSchema = appKeybindingSchema.extend({
  command: z.string(),
});

const desktopSystemConfigSchema = z.object({
  keybindings: z.array(desktopKeybindingSchema).max(256),
  diagnostics: z
    .object({
      sentryDsn: z.string().nullable().optional(),
      release: z.string().optional(),
    })
    .optional(),
  generalSettings: z
    .object({
      crashReportsEnabled: z.boolean().optional(),
    })
    .optional(),
});

interface DesktopSystemConfig {
  keybindings: AppKeybindings;
  diagnostics?: {
    sentryDsn?: string | null;
    release?: string;
  };
  crashReportsEnabled?: boolean;
}

export function parseDesktopSystemConfig(
  payload: unknown,
): DesktopSystemConfig {
  const parsed = desktopSystemConfigSchema.parse(payload);
  const keybindings: AppKeybinding[] = [];

  for (const binding of parsed.keybindings) {
    const command = appCommandIdSchema.safeParse(binding.command);

    if (!command.success) {
      continue;
    }

    keybindings.push({ ...binding, command: command.data });
  }

  return {
    keybindings,
    ...(parsed.diagnostics ? { diagnostics: parsed.diagnostics } : {}),
    ...(parsed.generalSettings?.crashReportsEnabled !== undefined
      ? { crashReportsEnabled: parsed.generalSettings.crashReportsEnabled }
      : {}),
  };
}
