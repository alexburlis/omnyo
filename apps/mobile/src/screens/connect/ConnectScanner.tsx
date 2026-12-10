import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Linking, View } from "react-native";
import {
  parseConnectPairingPayload,
  type ConnectPairingInput,
} from "@/data/connect";
import { Button, GROUPED_CARD_RADIUS, Icon, Text } from "@/ui";

interface ConnectScannerProps {
  onScanned: (input: ConnectPairingInput) => void;
  active: boolean;
}

const CARD_STYLE = {
  borderRadius: GROUPED_CARD_RADIUS,
  borderCurve: "continuous" as const,
};

export function ConnectScanner({ onScanned, active }: ConnectScannerProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [lastIgnored, setLastIgnored] = useState<string | null>(null);
  const handledRef = useRef(false);
  useEffect(() => {
    if (active) handledRef.current = false;
  }, [active]);

  useEffect(() => {
    if (lastIgnored) {
      AccessibilityInfo.announceForAccessibility(
        `Not an Omnyo pairing code: ${lastIgnored}`,
      );
    }
  }, [lastIgnored]);

  if (!permission) return null;

  if (!permission.granted) {
    return (
      <View
        className="items-center gap-4 border border-border bg-surface-grouped-cell px-6 py-6"
        style={CARD_STYLE}
        testID="connect-scanner-permission"
      >
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
        >
          <Icon name="Camera" size={32} />
        </View>
        <Text variant="bodyLarge" className="text-center">
          Omnyo needs the camera to scan the pairing QR code.
        </Text>
        {permission.canAskAgain ? (
          <Button onPress={() => void requestPermission()}>Allow camera</Button>
        ) : (
          <Button
            variant="outline"
            onPress={() => void Linking.openSettings()}
            icon="Settings"
          >
            Open Settings
          </Button>
        )}
      </View>
    );
  }

  return (
    <View className="gap-2">
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel="QR code camera viewfinder"
        accessibilityHint="Point the back camera at the Omnyo pairing QR code"
        className="overflow-hidden bg-surface-grouped-cell"
        style={[CARD_STYLE, { height: 240 }]}
        testID="connect-scanner"
      >
        <CameraView
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={
            active
              ? ({ data }) => {
                  if (handledRef.current) return;
                  const parsed = parseConnectPairingPayload(data);

                  if (!parsed) {
                    setLastIgnored(data.slice(0, 40));

                    return;
                  }

                  handledRef.current = true;
                  setLastIgnored(null);
                  onScanned(parsed);
                }
              : undefined
          }
        />
      </View>
      <Text
        accessibilityLiveRegion="polite"
        variant="footnote"
        tone="muted"
        className="px-4"
      >
        {lastIgnored
          ? `Not an Omnyo pairing code: ${lastIgnored}`
          : "Point the camera at the QR code from Omnyo Settings → Mobile → Add mobile device."}
      </Text>
    </View>
  );
}
