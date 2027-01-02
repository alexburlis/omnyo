import { AntigravitySignIn } from "@/components/pickers/AntigravitySignIn";
import { AntigravityAccountDialog } from "@/components/settings/AntigravityAccountDialog";
import {
  usePluginSlots,
  type PluginSettingsSectionSlot,
} from "@/lib/plugin-slots";
import { PluginPageLoad } from "./PluginPageLoad";
import { PluginSlotMount } from "./PluginSlotMount";

/**
 * `embedded` renders the sections inside a surface that already introduces
 * them, such as an onboarding step: it omits each section's title and
 * description and the loading skeleton's page inset.
 */
export function PluginSettingsSections({
  pluginId,
  embedded = false,
}: {
  pluginId: string;
  embedded?: boolean;
}) {
  const { settingsSections } = usePluginSlots();

  const sections = settingsSections.filter(
    (section) =>
      section.pluginId === pluginId && section.experimental_page === undefined,
  );

  if (sections.length === 0) return null;

  return <PluginSettingsSectionList sections={sections} embedded={embedded} />;
}

export function PluginMobileSettingsSections({
  pluginId,
}: {
  pluginId: string | null;
}) {
  const { settingsSections } = usePluginSlots();

  const sections = settingsSections.filter(
    (section) =>
      section.experimental_page === "mobile" && section.pluginId === pluginId,
  );

  if (sections.length === 0) return null;

  return <PluginSettingsSectionList sections={sections} />;
}

export function PluginOnboardingSettingsSections({
  pluginId,
  sectionId,
}: {
  pluginId: string;
  sectionId?: string;
}) {
  const { settingsSections } = usePluginSlots();

  const onboardingSections = settingsSections.filter(
    (section) =>
      section.pluginId === pluginId &&
      section.experimental_page === "onboarding" &&
      (sectionId === undefined || section.id === sectionId),
  );

  const sections =
    onboardingSections.length > 0
      ? onboardingSections
      : settingsSections.filter(
          (section) =>
            section.pluginId === pluginId &&
            section.experimental_page === undefined &&
            (sectionId === undefined || section.id === sectionId),
        );

  if (sections.length === 0) return null;

  return <PluginSettingsSectionList sections={sections} embedded />;
}

function PluginSettingsSectionList({
  sections,
  embedded = false,
}: {
  sections: readonly PluginSettingsSectionSlot[];
  embedded?: boolean;
}) {
  const generationKey = JSON.stringify(
    sections.map(({ pluginId, id, generation }) => [pluginId, id, generation]),
  );

  const pluginIds = [...new Set(sections.map((section) => section.pluginId))];

  return (
    <PluginPageLoad key={generationKey} inline={embedded} pluginIds={pluginIds}>
      <div className="space-y-6" data-testid="plugin-settings-sections">
        {sections.map((section) => {
          const key = `${section.pluginId}/${section.id}/${section.generation}`;

          return (
            <div key={key} className="space-y-3">
              {embedded || section.title === undefined ? null : (
                <h3 className="text-xs font-medium text-foreground">
                  {section.title}
                </h3>
              )}
              {embedded || section.description === undefined ? null : (
                <p className="text-xs leading-snug text-subtle-foreground">
                  {section.description}
                </p>
              )}
              <PluginSlotMount
                pluginId={section.pluginId}
                slotKind="settingsSection"
                slotId={section.id}
              >
                {section.pluginId === "account-pool" &&
                section.id === "accounts" ? (
                  <section.component
                    experimental_AntigravitySignIn={AntigravitySignIn}
                    experimental_AntigravityAccountDialog={
                      AntigravityAccountDialog
                    }
                  />
                ) : (
                  <section.component />
                )}
              </PluginSlotMount>
            </div>
          );
        })}
      </div>
    </PluginPageLoad>
  );
}
