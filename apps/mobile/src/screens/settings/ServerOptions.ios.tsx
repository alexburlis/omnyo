import { Button, ContextMenu, Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  buttonStyle,
  disabled,
  frame,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useTheme } from "@/theme";
import { GroupedRow, type ActionSheetAction } from "@/ui";
import type {
  ServerOptionsButtonProps,
  ServerOptionsRowProps,
} from "./server-options.types";

function ServerMenuItems({
  actions,
}: {
  actions: readonly ActionSheetAction[];
}) {
  return actions.map((action) => (
    <Button
      key={action.key}
      label={action.label}
      role={action.destructive ? "destructive" : "default"}
      modifiers={[disabled(action.disabled ?? false)]}
      onPress={action.onPress}
    />
  ));
}

export function ServerOptionsButton({
  label,
  actions,
  testID,
}: ServerOptionsButtonProps) {
  const { tokens, mode } = useTheme();

  return (
    <Host
      matchContents
      colorScheme={mode}
      style={{ width: 44, height: 44, marginVertical: -12, marginRight: -8 }}
    >
      <Menu
        label=""
        systemImage="info.circle"
        testID={testID}
        modifiers={[
          accessibilityLabel(`Options for ${label}`),
          buttonStyle("plain"),
          tint(tokens.primary),
          frame({ width: 44, height: 44 }),
        ]}
      >
        <ServerMenuItems actions={actions} />
      </Menu>
    </Host>
  );
}

export function ServerOptionsRow({ actions, ...props }: ServerOptionsRowProps) {
  const { mode } = useTheme();

  return (
    <Host
      matchContents={{ vertical: true }}
      colorScheme={mode}
      style={{ width: "100%" }}
    >
      <ContextMenu>
        <ContextMenu.Trigger>
          <RNHostView matchContents>
            <GroupedRow {...props} />
          </RNHostView>
        </ContextMenu.Trigger>
        <ContextMenu.Items>
          <ServerMenuItems actions={actions} />
        </ContextMenu.Items>
      </ContextMenu>
    </Host>
  );
}

export function ServerOptionsSheet() {
  return null;
}
