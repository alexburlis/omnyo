import type { PluginApi, PluginSettingDescriptor } from "@omnyo/plugin-sdk";

export const NEEDS_YOU_INTENSITIES = ["subtle", "bold"] as const;

export type NeedsYouIntensity = (typeof NEEDS_YOU_INTENSITIES)[number];

export type NeedsYouSettings = {
  needsInput: boolean;
  unreadFailed: boolean;
  unreadSuccess: boolean;
  queued: boolean;
  callbacks: boolean;
  callbackLinks: boolean;
  intensity: NeedsYouIntensity;
};

export const NEEDS_YOU_DEFAULTS: NeedsYouSettings = {
  needsInput: true,
  unreadFailed: true,
  unreadSuccess: true,
  queued: true,
  callbacks: true,
  callbackLinks: true,
  intensity: "subtle",
};

export const NEEDS_YOU_KEYS = {
  needsInput: "needsInput",
  unreadFailed: "unreadFailed",
  unreadSuccess: "unreadSuccess",
  queued: "queued",
  callbacks: "callbacks",
  callbackLinks: "callbackLinks",
  intensity: "intensity",
} as const satisfies {
  [K in keyof NeedsYouSettings]: K;
};

export function defineNeedsYouSettings(api: PluginApi): void {
  const descriptors: Record<keyof NeedsYouSettings, PluginSettingDescriptor> = {
    [NEEDS_YOU_KEYS.needsInput]: {
      type: "boolean",
      label: "Needs your input",
      description: "Threads with an approval, question or open decision.",
      default: NEEDS_YOU_DEFAULTS.needsInput,
    },
    [NEEDS_YOU_KEYS.unreadFailed]: {
      type: "boolean",
      label: "Finished with an error, unread",
      description: "Threads that failed while you were somewhere else.",
      default: NEEDS_YOU_DEFAULTS.unreadFailed,
    },
    [NEEDS_YOU_KEYS.unreadSuccess]: {
      type: "boolean",
      label: "Finished, unread",
      description: "Threads that succeeded while you were somewhere else.",
      default: NEEDS_YOU_DEFAULTS.unreadSuccess,
    },
    [NEEDS_YOU_KEYS.queued]: {
      type: "boolean",
      label: "Queued messages",
      description:
        "Mark messages that failed to send. Waiting messages keep Omnyo’s native queued indicator.",
      default: NEEDS_YOU_DEFAULTS.queued,
    },
    [NEEDS_YOU_KEYS.callbacks]: {
      type: "boolean",
      label: "Waiting for a callback",
      description: "Track chats waiting for a callback.",
      default: NEEDS_YOU_DEFAULTS.callbacks,
    },
    [NEEDS_YOU_KEYS.callbackLinks]: {
      type: "boolean",
      label: "Callback groups",
      description:
        "Mark chats linked by callbacks with a coloured dot and lane per group. Hover one to trace what it waits for and who it calls back, across projects.",
      default: NEEDS_YOU_DEFAULTS.callbackLinks,
    },
    [NEEDS_YOU_KEYS.intensity]: {
      type: "select",
      label: "Intensity",
      description:
        "Subtle marks chats that need you with a dot and semibold title. Bold also colours Omnyo’s own indicator.",
      options: [...NEEDS_YOU_INTENSITIES],
      default: NEEDS_YOU_DEFAULTS.intensity,
    },
  };

  api.settings.define(descriptors);
}
