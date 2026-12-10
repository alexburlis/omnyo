import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import Animated, {
  FadeInUp,
  FadeOutUp,
  LinearTransition,
  ReduceMotion,
} from "react-native-reanimated";
import { useConnectionBanner, useProfiles } from "@/app-shell";
import type { ConnectionBannerKind } from "@/lib/connection";
import { haptic } from "@/lib/haptics";
import { useTheme } from "@/theme";
import {
  Icon,
  MOBILE_MOTION_MS,
  MOBILE_PRESS_OPACITY,
  MOBILE_SPRING_SMOOTH,
  Spinner,
  Text,
  type IconName,
} from "@/ui";
import { connectEnrollHref } from "./hrefs";

interface BannerCopy {
  icon: IconName;
  message: (label: string) => string;
  destructive: boolean;
}

const COPY: Record<Exclude<ConnectionBannerKind, "hidden">, BannerCopy> = {
  connecting: {
    icon: "Loading",
    message: (label) => `Connecting to ${label}…`,
    destructive: false,
  },
  reconnecting: {
    icon: "ArrowReloadHorizontal",
    message: (label) => `Connection to ${label} lost. Reconnecting…`,
    destructive: false,
  },
  "auth-required": {
    icon: "Lock",
    message: (label) => `${label} needs to be paired again.`,
    destructive: true,
  },
  "auth-error": {
    icon: "AlertTriangle",
    message: (label) => `Could not sign in to ${label}. Retrying…`,
    destructive: false,
  },
};

const CARD_RADIUS = 12;

export function ConnectionBanner() {
  const router = useRouter();
  const kind = useConnectionBanner();
  const { activeProfile } = useProfiles();
  const { tokens } = useTheme();

  const lastAnnouncedRef = useRef<ConnectionBannerKind>("hidden");

  useEffect(() => {
    if (process.env.EXPO_OS !== "ios" && kind === "auth-required") {
      haptic("warning");
    }

    if (kind === "hidden" || !activeProfile) {
      lastAnnouncedRef.current = "hidden";

      return;
    }

    if (lastAnnouncedRef.current !== kind) {
      lastAnnouncedRef.current = kind;
      AccessibilityInfo.announceForAccessibility(
        COPY[kind].message(activeProfile.label),
      );
    }
  }, [activeProfile, kind]);

  if (kind === "hidden" || !activeProfile) return null;
  const copy = COPY[kind];
  const color = copy.destructive ? tokens.destructiveText : tokens.warningText;

  const reauth =
    kind === "auth-required" && activeProfile.mode === "connect"
      ? () => router.push(connectEnrollHref({ profileId: activeProfile.id }))
      : null;

  const message = copy.message(activeProfile.label);

  const cardStyle: ViewStyle = {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: CARD_RADIUS,
    borderCurve: "continuous",
    backgroundColor: copy.destructive
      ? tokens.surfaceDestructive
      : tokens.surfaceAttention,
  };

  const content = (
    <>
      {kind === "connecting" ? (
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
        >
          <Spinner color={color} />
        </View>
      ) : (
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
        >
          <Icon name={copy.icon} size={18} weight="semibold" color={color} />
        </View>
      )}
      <Text
        variant="footnote"
        weight="medium"
        numberOfLines={2}
        className="flex-1"
        style={{ color }}
        testID={`connection-banner-${kind}`}
      >
        {message}
      </Text>
      {reauth ? (
        <View
          style={{
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 8,
            borderCurve: "continuous",
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: tokens.surfaceDestructiveBorder,
          }}
          testID="connection-banner-reauth"
        >
          <Text variant="footnote" weight="semibold" style={{ color }}>
            Sign in again
          </Text>
        </View>
      ) : null}
    </>
  );

  return (
    <Animated.View
      entering={FadeInUp.duration(MOBILE_MOTION_MS.base)}
      exiting={FadeOutUp.duration(MOBILE_MOTION_MS.fast)}
      layout={LinearTransition.springify()
        .mass(MOBILE_SPRING_SMOOTH.mass)
        .stiffness(MOBILE_SPRING_SMOOTH.stiffness)
        .damping(MOBILE_SPRING_SMOOTH.damping)
        .reduceMotion(ReduceMotion.System)}
    >
      {reauth ? (
        <Pressable
          testID="connection-banner"
          accessibilityRole="button"
          accessibilityLabel={`${message} Sign in again`}
          accessibilityHint="Opens the pairing screen"
          accessibilityLiveRegion="assertive"
          onPress={reauth}
          style={({ pressed }) => [
            cardStyle,
            { opacity: pressed ? MOBILE_PRESS_OPACITY : 1 },
          ]}
        >
          {content}
        </Pressable>
      ) : (
        <View
          testID="connection-banner"
          accessible
          accessibilityRole="text"
          accessibilityLabel={message}
          accessibilityLiveRegion={copy.destructive ? "assertive" : "polite"}
          style={cardStyle}
        >
          {content}
        </View>
      )}
    </Animated.View>
  );
}
