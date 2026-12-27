import { Switch } from "@omnyo/shared-ui/switch";
import { useAtom } from "jotai";
import { SettingsWithControl } from "@/components/ui/settings-section";
import { reducedTransparencyAtom } from "@/lib/reduced-transparency";

export const REDUCED_TRANSPARENCY_SETTING_LABEL = "Reduce transparency";

export function ReducedTransparencySetting() {
  const [reducedTransparency, setReducedTransparency] = useAtom(
    reducedTransparencyAtom,
  );

  return (
    <SettingsWithControl
      label={REDUCED_TRANSPARENCY_SETTING_LABEL}
      description="Use solid surfaces and disable blur effects to lower GPU usage."
    >
      <Switch
        checked={reducedTransparency}
        onCheckedChange={setReducedTransparency}
        aria-label={REDUCED_TRANSPARENCY_SETTING_LABEL}
      />
    </SettingsWithControl>
  );
}
