import type {
  AvailableModel,
  ProviderOptionDescriptor,
  ReasoningLevel,
} from "@omnyo/domain";
import type { PickerOption } from "./OptionPicker";

export interface ModelPickerOption extends PickerOption<string> {
  routeProviderId?: string;
  reasoningDiscovery?: AvailableModel["reasoningDiscovery"];
  reasoningOptions: readonly PickerOption<ReasoningLevel>[];
  defaultReasoningLevel: ReasoningLevel;
  serviceTierOptions: readonly ProviderOptionDescriptor[];
}
