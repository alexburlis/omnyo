import { z } from "zod";
import {
  machineOsSchema,
  type MachineFacts,
  type MachineOs,
} from "./contract.js";

export const tagSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9-]*$/u);

export const needSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("os"), os: machineOsSchema }).strict(),
  z
    .object({ kind: z.literal("arch"), arch: z.enum(["arm64", "x64"]) })
    .strict(),
  z
    .object({
      kind: z.literal("tool"),
      tool: z.enum(["xcode", "ios-simulator", "nvidia-gpu"]),
    })
    .strict(),
  z.object({ kind: z.literal("tag"), tag: tagSchema }).strict(),
]);

export type Need = z.infer<typeof needSchema>;

export const overflowHostSchema = z
  .object({
    hostId: z.string().min(1).max(256),
    takesOverflow: z.boolean(),
    tags: z.array(tagSchema).max(20),
  })
  .strict();

export type OverflowHost = z.infer<typeof overflowHostSchema>;

export const projectNeedsSchema = z
  .object({
    projectId: z.string().min(1).max(256),
    needs: z.array(needSchema).max(20),
  })
  .strict();

const originSchema = z
  .strictObject({
    hostId: z.string().min(1).max(256),
    enabled: z.boolean(),
    destinationHostIds: z.array(z.string().min(1).max(256)).max(256),
    includeLocalEdits: z.boolean().optional(),
    existingChats: z.enum(["off", "automatic", "include-older"]).optional(),
  })
  .refine(
    (route) =>
      !route.destinationHostIds.includes(route.hostId) &&
      new Set(route.destinationHostIds).size ===
        route.destinationHostIds.length,
    "Choose distinct destinations other than the origin",
  );

export type OverflowOrigin = z.infer<typeof originSchema>;

export const overflowConfigurationSchema = z
  .object({
    enabled: z.boolean(),
    hosts: z
      .array(overflowHostSchema)
      .max(256)
      .refine(
        (hosts) =>
          new Set(hosts.map((host) => host.hostId)).size === hosts.length,
        "Duplicate receiver",
      ),
    origins: z
      .array(originSchema)
      .max(256)
      .refine(
        (routes) =>
          new Set(routes.map((route) => route.hostId)).size === routes.length,
        "Duplicate origin",
      )
      .optional(),
    projectNeeds: z.array(projectNeedsSchema).max(512),
    preferProjectSources: z
      .array(z.string().min(1).max(256))
      .max(512)
      .optional(),
  })
  .strict();

export type OverflowConfiguration = z.infer<typeof overflowConfigurationSchema>;

export const DEFAULT_OVERFLOW: OverflowConfiguration = {
  enabled: false,
  origins: [],
  hosts: [],
  projectNeeds: [],
};

export const NEED_TOKENS =
  "macos, windows, linux, arm64, x64, xcode, ios-simulator, nvidia-gpu or tag:<name>";

export function parseNeedToken(raw: string): Need | null {
  const token = raw.trim().toLowerCase();

  if (token === "macos" || token === "windows" || token === "linux") {
    return { kind: "os", os: token };
  }

  if (token === "arm64" || token === "x64")
    return { kind: "arch", arch: token };

  if (
    token === "xcode" ||
    token === "ios-simulator" ||
    token === "nvidia-gpu"
  ) {
    return { kind: "tool", tool: token };
  }

  if (token.startsWith("tag:")) {
    const parsed = needSchema.safeParse({ kind: "tag", tag: token.slice(4) });

    return parsed.success ? parsed.data : null;
  }

  return null;
}

export function formatNeed(need: Need): string {
  switch (need.kind) {
    case "os":
      return need.os;
    case "arch":
      return need.arch;
    case "tool":
      return need.tool;
    case "tag":
      return `tag:${need.tag}`;
  }
}

export function hostSetting(
  overflow: OverflowConfiguration,
  hostId: string,
): OverflowHost {
  return (
    overflow.hosts.find((host) => host.hostId === hostId) ?? {
      hostId,
      takesOverflow: true,
      tags: [],
    }
  );
}

export function declaredNeeds(
  overflow: OverflowConfiguration,
  projectId: string,
): Need[] | null {
  return (
    overflow.projectNeeds.find((entry) => entry.projectId === projectId)
      ?.needs ?? null
  );
}

function sameOs(os: MachineOs): Need[] {
  return [{ kind: "os", os }];
}

export function satisfiesNeed(
  need: Need,
  facts: MachineFacts,
  tags: readonly string[],
): boolean {
  switch (need.kind) {
    case "os":
      return facts.os === need.os;
    case "arch":
      return facts.arch === need.arch;
    case "tool":
      if (need.tool === "ios-simulator")
        return (
          facts.os === "macos" &&
          facts.tools.xcode &&
          facts.tools.iosSimulator === true
        );

      return need.tool === "xcode"
        ? facts.tools.xcode
        : facts.tools.nvidiaGpu !== null;
    case "tag":
      return tags.includes(need.tag);
  }
}

const HOME_MACHINE_WORDS =
  /\b(?:xcode|xcodebuild|ios|ipados|iphone|ipad|macos|swift|cocoapods|pod install|simctl|xcrun|instruments|catalyst|watchos|tvos|visionos|runshelf|applescript|osascript|dmg|pkg|codesign|simulators?|testflight|app store|releases?|releasing|ship|shipping|deploy|deploying|notari[sz]e)\b/iu;

export const OS_LOCKING_SOURCE_MARKERS = [
  "ios",
  "macos",
  "apple",
  "Podfile",
  "project.yml",
  "Info.plist",
  "Package.swift",
  "Package.appxmanifest",
] as const;

export function resolveEffectiveProjectNeeds(
  declared: Need[] | null,
  originOs: MachineOs | undefined,
  detectedAnyOs: boolean,
): Need[] | null {
  if (declared !== null) return declared;

  if (detectedAnyOs) return [];

  return originOs === undefined ? null : sameOs(originOs);
}

const CLAUSE_BREAK = /[.!?;\n]|\b(?:then|but)\b/iu;

function needsBrowserSession(clause: string): boolean {
  if (
    !/\bbrowser\b/iu.test(clause) ||
    /\b(?:don['’]t|do not|never|avoid|without)\s+(?:use|using|open|access)\b/iu.test(
      clause,
    )
  )
    return false;

  return (
    /\b(?:signed|logged)[ -]in\s+(?:(?:in|on|to|using|via)\s+)?(?:(?:the|my|this|omnyo|in-app|desktop)\s+){0,3}browser\b/iu.test(
      clause,
    ) ||
    /\bbrowser(?:\s+(?:tab|session))?\s+(?:is\s+)?(?:already\s+)?(?:signed|logged)[ -]in\b/iu.test(
      clause,
    ) ||
    /\b(?:use|using|open|access|continue in|resume in)\s+(?:the\s+)?(?:(?:my|this|existing|current|omnyo|in-app|desktop)\s+){1,3}browser\b/iu.test(
      clause,
    )
  );
}

export function homeMachineWord(text: string): string | null {
  return (
    HOME_MACHINE_WORDS.exec(text)?.[0] ??
    (text.split(CLAUSE_BREAK).some(needsBrowserSession) ? "browser" : null)
  );
}

export interface ExecutionIntent {
  keepLocal: boolean;
  needs: Need[];
}

export function executionIntent(text: string): ExecutionIntent {
  const needs: Need[] = [];
  let keepLocal = false;

  for (const clause of text.split(CLAUSE_BREAK)) {
    if (needsBrowserSession(clause)) keepLocal = true;

    const action =
      /\b(?:runs?|running|execute|test|verify|build|launch|boot|install|deploy|debug|open|use|drive|reproduce|access|connect|requires?|needs?)\b/iu.exec(
        clause,
      );

    if (
      !action ||
      /\b(?:don't|do not|never|avoid|without)\s*$/iu.test(
        clause.slice(0, action.index),
      )
    )
      continue;
    const request = clause.slice(action.index);

    if (
      /\b(?:on|using|from|to|with)\s+(?:this|my|the local|the original|the origin)\s+(?:machine|computer|mac|macbook|pc|laptop|desktop|host)\b|\blocally\b/iu.test(
        request,
      )
    )
      keepLocal = true;

    if (
      /\b(?:(?:in|on|using|with|via|to|runs?|running|boot|launch|open|use|drive|requires?|needs?)\s+(?:an? |the )?(?:(?:iOS|iPhone|iPad)(?: \d+(?: Pro(?: Max)?)?)? )?simulators?|simctl)\b/iu.test(
        request,
      )
    ) {
      needs.push({ kind: "tool", tool: "ios-simulator" });
    }

    if (
      /\b(?:my|this|physical|actual|real|connected|attached|local|paired|named|[\w-]+['’]s)\s+(?:[\w-]+\s+){0,2}(?:iphone|ipad|phone|device|apple watch|android|pixel)\b|\b(?:on|to|using)\s+(?:the )?(?:iphone|ipad|pixel)\s+\d+\b(?!\s+(?:Pro(?: Max)?\s+)?simulators?\b)/iu.test(
        request,
      )
    ) {
      keepLocal = true;
    } else if (
      /\b(?:in|with|using|via|run|use)\s+(?:the )?xcode(?:build)?\b/iu.test(
        request,
      )
    ) {
      needs.push({ kind: "tool", tool: "xcode" });
    }

    const os =
      /\b(?:on|in|under|using|via|requires?|needs?)\s+(?:(?:the|a|an|native|real)\s+)?(windows|linux|macos)\b/iu
        .exec(request)?.[1]
        ?.toLowerCase();

    if (os === "windows" || os === "linux" || os === "macos")
      needs.push({ kind: "os", os });
  }

  return { keepLocal, needs };
}

export function originSetting(
  overflow: OverflowConfiguration,
  hostId: string,
): OverflowOrigin | undefined {
  return overflow.origins?.find((route) => route.hostId === hostId);
}

export function activeOrigin(
  overflow: OverflowConfiguration,
  hostId: string,
): boolean {
  const route = originSetting(overflow, hostId);

  return (
    overflow.enabled &&
    route?.enabled === true &&
    route.destinationHostIds.some(
      (id) => hostSetting(overflow, id).takesOverflow,
    )
  );
}

export interface OverflowCandidate {
  hostId: string;
  name: string;
}

export interface ChooseOverflowTargetInput {
  originHostId: string;
  projectId: string;
  candidates: readonly OverflowCandidate[];
  facts: ReadonlyMap<string, MachineFacts>;
  overflow: OverflowConfiguration;
  freeSlots: (hostId: string) => number;
  detectedAnyOs?: boolean;
  intent?: ExecutionIntent;
  spareCpu?: (hostId: string) => number;

  projectSourceHosts?: ReadonlySet<string>;
}

export function chooseOverflowTarget(
  input: ChooseOverflowTargetInput,
): OverflowCandidate | null {
  if (!input.overflow.enabled) return null;
  const originFacts = input.facts.get(input.originHostId);

  const explicit = input.overflow.origins !== undefined;
  const route = originSetting(input.overflow, input.originHostId);

  if (explicit && (!route?.enabled || input.intent?.keepLocal)) return null;
  const declared = declaredNeeds(input.overflow, input.projectId);

  const needs = explicit
    ? [...(declared ?? []), ...(input.intent?.needs ?? [])]
    : resolveEffectiveProjectNeeds(
        declared,
        originFacts?.os,
        input.detectedAnyOs === true,
      );

  if (needs === null) return null;

  const ranked = input.candidates
    .filter((candidate) => candidate.hostId !== input.originHostId)
    .flatMap((candidate) => {
      if (route && !route.destinationHostIds.includes(candidate.hostId))
        return [];
      const facts = input.facts.get(candidate.hostId);
      const setting = hostSetting(input.overflow, candidate.hostId);

      if (facts === undefined || !setting.takesOverflow) return [];

      if (!needs.every((need) => satisfiesNeed(need, facts, setting.tags))) {
        return [];
      }

      const free = input.freeSlots(candidate.hostId);

      const affinity =
        !explicit || facts.os !== originFacts?.os
          ? 0
          : facts.arch === originFacts.arch
            ? 2
            : 1;

      const cpu = input.spareCpu?.(candidate.hostId) ?? 0;

      if (free <= 0) return [];

      const local =
        explicit && input.projectSourceHosts?.has(candidate.hostId) ? 1 : 0;

      return [{ candidate, free, affinity, cpu, local }];
    })
    .sort(
      (left, right) =>
        right.local - left.local ||
        right.affinity - left.affinity ||
        right.free - left.free ||
        right.cpu - left.cpu ||
        left.candidate.name.localeCompare(right.candidate.name) ||
        left.candidate.hostId.localeCompare(right.candidate.hostId),
    );

  return ranked[0]?.candidate ?? null;
}
