import { useAtom } from "jotai";
import {
  CHAT_WIDTH_OPTIONS,
  chatWidthPreferenceAtom,
  getChatWidthOption,
} from "@/lib/chat-width-preference";
import { ChoiceDropdownSetting } from "./ChoiceDropdownSetting";

export function ChatWidthSetting() {
  const [width, setWidth] = useAtom(chatWidthPreferenceAtom);

  return (
    <ChoiceDropdownSetting
      label="Chat width"
      description="Set how wide conversations can be on this device."
      triggerAriaLabel="Chat width"
      options={CHAT_WIDTH_OPTIONS}
      selected={getChatWidthOption(width)}
      onSelect={(key) => setWidth(getChatWidthOption(key).key)}
    />
  );
}
