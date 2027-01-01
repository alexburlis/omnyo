import type {
  JsonObject,
  PromptInput,
  StartedOnBehalfOf,
  ThreadCreateOrigin,
  ThreadOriginKind,
  ThreadVisibility,
} from "@omnyo/domain";
import type {
  CreateThreadEnvironmentArgs,
  CreateThreadRequest,
  EnvironmentArgs,
  MachineChoice,
  ProviderEnvironmentArgs,
} from "@omnyo/server-contract";
import type { InboxActor } from "../inbox/actor.js";

export interface ThreadCreateServiceRequestInput {
  actor?: InboxActor;
  ownerUserId?: string;
  environment: CreateThreadEnvironmentArgs;
  executionInputSources?: CreateThreadRequest["executionInputSources"];

  sendAt?: CreateThreadRequest["sendAt"];
  idle?: CreateThreadRequest["idle"];
  pluginHome?: CreateThreadRequest["pluginHome"];
  quiet?: CreateThreadRequest["quiet"];
  callerPluginId?: string | null;
  input: PromptInput[];
  pluginMetadata?: CreateThreadRequest["pluginMetadata"];
  pluginSubmission?: CreateThreadRequest["pluginSubmission"];
  sectionId?: CreateThreadRequest["sectionId"];
  pinned?: CreateThreadRequest["pinned"];
  model?: CreateThreadRequest["model"];
  origin: ThreadCreateOrigin | null;
  originPluginId?: CreateThreadRequest["originPluginId"];
  originKind?: ThreadOriginKind | null;
  parentThreadId?: string;
  lifecycleOwnerThreadId?: string;
  launchedByThreadId?: string;
  permissionMode?: CreateThreadRequest["permissionMode"];
  projectId: string;
  providerId?: CreateThreadRequest["providerId"];
  claudeProfile?: CreateThreadRequest["claudeProfile"];
  claudeProfileBinding?: import("@omnyo/domain").ClaudeProfileBinding | null;
  reasoningLevel?: CreateThreadRequest["reasoningLevel"];
  serviceTier?: CreateThreadRequest["serviceTier"];
  sessionOptions?: CreateThreadRequest["sessionOptions"];
  sourceSeqEnd?: CreateThreadRequest["sourceSeqEnd"];
  sourceThreadId?: string;
  startedOnBehalfOf: StartedOnBehalfOf | null;
  title?: string;
  visibility?: ThreadVisibility;
}

export interface ThreadCreateServiceRequest extends Omit<
  ThreadCreateServiceRequestInput,
  "environment" | "pluginMetadata" | "providerId"
> {
  environment: EnvironmentArgs | ProviderEnvironmentArgs;
  machinePinned: boolean;
  pluginMetadata: { pluginId: string; metadata: JsonObject } | null;
  providerId: string;
  titleFallback: string | null;
  visibility: ThreadVisibility;
}

export function requestedMachineChoice(
  environment: CreateThreadEnvironmentArgs,
): MachineChoice | "fixed" {
  switch (environment.type) {
    case "project-default":
      return "default";
    case "reuse":
      return "fixed";
    case "host":
      if (environment.hostId === undefined) return "default";
      break;
    case "provider":
      if (
        environment.machine === undefined ||
        environment.machineChoice === "default"
      )
        return "default";

      if (environment.machine.type === "new") return "fixed";
      break;
  }

  return environment.machineChoice ?? "fixed";
}
