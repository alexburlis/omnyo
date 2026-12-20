import { useAtom } from "jotai";
import {
  ActionMenuCheckboxItem,
  ActionMenuSub,
  ActionMenuSubContent,
  ActionMenuSubTrigger,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import {
  interfaceGroups,
  interfaceOptionAtom,
  optionLabels,
  type InterfaceGroup,
  type InterfaceOption,
} from "@/lib/interface-detail";

function Option({
  id,
  surface,
}: {
  id: InterfaceOption;
  surface?: ActionMenuSurface;
}) {
  const [enabled, setEnabled] = useAtom(interfaceOptionAtom(id));

  return surface ? (
    <ActionMenuCheckboxItem
      surface={surface}
      checked={enabled}
      onCheckedChange={setEnabled}
    >
      {optionLabels[id]}
    </ActionMenuCheckboxItem>
  ) : (
    <label className="flex cursor-pointer items-center gap-2 py-1 text-sm">
      <input
        type="checkbox"
        className="accent-foreground"
        checked={enabled}
        onChange={(event) => setEnabled(event.target.checked)}
      />
      {optionLabels[id]}
    </label>
  );
}

export function InterfaceOptions({
  group,
  surface,
}: {
  group: InterfaceGroup;
  surface?: ActionMenuSurface;
}) {
  const items = (Object.keys(interfaceGroups[group]) as InterfaceOption[]).map(
    (id) => <Option key={id} id={id} surface={surface} />,
  );

  if (surface)
    return (
      <ActionMenuSub surface={surface}>
        <ActionMenuSubTrigger surface={surface} icon="SlidersHorizontal">
          {group} details
        </ActionMenuSubTrigger>
        <ActionMenuSubContent surface={surface} size="default">
          {items}
        </ActionMenuSubContent>
      </ActionMenuSub>
    );

  return (
    <fieldset className="mt-3">
      <legend className="text-sm font-medium">{group}</legend>
      {items}
    </fieldset>
  );
}
