import type {
  EnvironmentActionRequest,
  EditMessageRequest,
  SendMessageRequest,
} from "@omnyo/server-contract";
import type { ComposerSendSlot } from "@/lib/composer-send-queue";
import type { ExpectedPluginWait } from "@/lib/expected-plugin-wait";
import type { OptimisticVoiceMeta } from "@/lib/voice-transcription-store";
import type { PromptInput } from "@omnyo/domain";

export type RequestEnvironmentActionMutationRequest = {
  id: string;
} & EnvironmentActionRequest;

export interface SendThreadMessageMutationRequest extends SendMessageRequest {
  id: string;
  sendReservation?: ComposerSendSlot;
  prepareInput?: () => Promise<PromptInput[]>;
  pendingVoice?: OptimisticVoiceMeta;
  expectedPluginWait?: ExpectedPluginWait;
}

export interface EditMessageMutationRequest extends EditMessageRequest {
  id: string;
}
