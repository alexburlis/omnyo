import { Pressable, StyleSheet, Text, View } from "react-native";
import { toast as sonnerToast, Toaster as SonnerToaster } from "sonner-native";
import { withAlpha } from "@/theme/colors";
import { resolveFont } from "@/theme/fonts";
import { useTheme } from "@/theme/ThemeProvider";
import { GlassSurface } from "./GlassSurface";
import { Icon, type IconName } from "./Icon";

export interface ToastOptions {
  description?: string;
  duration?: number;
  action?: { label: string; onClick: () => void };
}

type NativeToastTone = "success" | "error" | "info" | "message";

const TOAST_RADIUS = 18;

const ICON_TILE_SIZE = 30;

const ICON_TILE_RADIUS = 8;

const ICON_SIZE = 18;

const CLOSE_ICON_SIZE = 14;

let nextToastId = 0;

function iconForTone(tone: NativeToastTone): IconName {
  switch (tone) {
    case "success":
      return "CircleCheck";
    case "error":
      return "CircleX";
    case "info":
    case "message":
      return "Info";
  }
}

function NativeToastCard({
  id,
  tone,
  message,
  options,
}: {
  id: string;
  tone: NativeToastTone;
  message: string;
  options?: ToastOptions;
}) {
  const { tokens, mode, radii } = useTheme();
  const isError = tone === "error";
  const isSuccess = tone === "success";

  const toneColor = isError
    ? tokens.destructiveText
    : isSuccess
      ? tokens.success
      : tokens.timelineAccent;

  const tileFill = withAlpha(
    isError ? tokens.destructive : toneColor,
    isError || isSuccess ? 0.15 : 0.12,
  );

  const fallbackFill = withAlpha(tokens.popover, mode === "dark" ? 0.82 : 0.9);

  const rimColor =
    mode === "dark"
      ? withAlpha(tokens.popoverForeground, 0.14)
      : tokens.borderHairline;

  const softActionBg = withAlpha(tokens.popoverForeground, 0.1);
  const dismiss = () => sonnerToast.dismiss(id);

  return (
    <GlassSurface
      glassStyle="regular"
      tintColor={withAlpha(tokens.popover, mode === "dark" ? 0.56 : 0.72)}
      style={[
        styles.surface,
        {
          borderRadius: TOAST_RADIUS,
          borderCurve: "continuous",
          boxShadow: `0 12px 28px ${tokens.shadowColor}`,
        },
      ]}
      fallbackStyle={{
        backgroundColor: fallbackFill,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: rimColor,
      }}
    >
      <View style={styles.row}>
        <View
          style={[
            styles.iconTile,
            {
              backgroundColor: tileFill,
              borderColor: withAlpha(toneColor, 0.14),
            },
          ]}
        >
          <Icon name={iconForTone(tone)} size={ICON_SIZE} color={toneColor} />
        </View>
        <View style={styles.body}>
          <View style={styles.copy}>
            <Text
              style={[
                styles.title,
                resolveFont({ weight: "semibold" }),
                { color: tokens.popoverForeground },
              ]}
            >
              {message}
            </Text>
            {options?.description ? (
              <Text
                style={[
                  styles.description,
                  resolveFont({}),
                  { color: tokens.mutedForeground },
                ]}
              >
                {options.description}
              </Text>
            ) : null}
          </View>
          {options?.action ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                options.action?.onClick();
                dismiss();
              }}
              style={({ pressed }) => [
                styles.action,
                {
                  backgroundColor: pressed
                    ? withAlpha(tokens.popoverForeground, 0.17)
                    : softActionBg,
                  borderColor: withAlpha(tokens.popoverForeground, 0.12),
                  borderRadius: radii.full,
                },
              ]}
            >
              <Text
                style={[
                  styles.actionLabel,
                  resolveFont({ weight: "medium" }),
                  { color: tokens.popoverForeground },
                ]}
              >
                {options.action.label}
              </Text>
            </Pressable>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss notification"
          hitSlop={8}
          onPress={dismiss}
          style={({ pressed }) => [
            styles.close,
            {
              borderRadius: radii.full,
              backgroundColor: pressed
                ? withAlpha(tokens.popoverForeground, 0.1)
                : "transparent",
            },
          ]}
        >
          <Icon
            name="X"
            size={CLOSE_ICON_SIZE}
            color={tokens.mutedForeground}
          />
        </Pressable>
      </View>
    </GlassSurface>
  );
}

function show(
  tone: NativeToastTone,
  message: string,
  options?: ToastOptions,
): string | number {
  const id = `mobile-toast-${(nextToastId += 1)}`;

  return sonnerToast.custom(
    <NativeToastCard id={id} tone={tone} message={message} options={options} />,
    { id, duration: options?.duration },
  );
}

export const toast = {
  message: (message: string, options?: ToastOptions) =>
    show("message", message, options),
  success: (message: string, options?: ToastOptions) =>
    show("success", message, options),
  error: (message: string, options?: ToastOptions) =>
    show("error", message, options),
  info: (message: string, options?: ToastOptions) =>
    show("info", message, options),
};

export function Toaster() {
  const { mode } = useTheme();

  return (
    <SonnerToaster
      theme={mode}
      position="top-center"
      swipeToDismissDirection="up"
      duration={4000}
      gap={8}
      visibleToasts={2}
    />
  );
}

const styles = StyleSheet.create({
  surface: {
    width: "100%",
    maxWidth: 420,
    paddingVertical: 10,
    paddingLeft: 10,
    paddingRight: 6,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  iconTile: {
    width: ICON_TILE_SIZE,
    height: ICON_TILE_SIZE,
    marginTop: 2,
    borderRadius: ICON_TILE_RADIUS,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  body: {
    flex: 1,
    minWidth: 0,
    minHeight: 34,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    rowGap: 6,
  },
  copy: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 14,
    lineHeight: 19,
    letterSpacing: -0.14,
  },
  description: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 16,
  },
  action: {
    minHeight: 28,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  actionLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  close: {
    width: 28,
    height: 28,
    marginTop: 2,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
});
