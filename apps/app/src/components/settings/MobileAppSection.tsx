import { useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  encodeMobilePairingPayload,
  mobilePairingPayload,
} from "@omnyo/connect-client";
import type { CreateTeamMobileCodeResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { PluginMobileSettingsSections } from "@/components/plugin/PluginSettingsSections";
import {
  SettingsRow,
  SettingsRowList,
  SettingsSection,
} from "@/components/ui/settings-section";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  canOpenNativeScreen,
  nativeShellServerSummary,
  shellOpenNative,
  type NativeShellServerSummary,
} from "@/lib/native-shell";
import { useCreateTeamMobileCode, useTeamMe } from "@/lib/team";
import { MachineAccessSettings } from "./MachineAccessSettings";
import { IosPlatformIcon } from "./IosPlatformIcon";

function ThisPhoneSection({ phone }: { phone: NativeShellServerSummary }) {
  return (
    <SettingsSection title="This phone">
      <div className="space-y-3">
        <p className="text-sm text-subtle-foreground">
          This phone is using{" "}
          <span className="font-medium break-all text-foreground">
            {phone.host}
          </span>{" "}
          through {phone.mode === "connect" ? "Omnyo connect" : "a direct URL"}.
        </p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => shellOpenNative("device-settings")}
        >
          <Icon name="Smartphone" />
          Servers and phone settings
        </Button>
      </div>
    </SettingsSection>
  );
}

function MemberQrCodeImage({ value }: { value: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(value, { margin: 1, width: 320 }).then(
      (url) => {
        if (!cancelled) setDataUrl(url);
      },
      () => {
        if (!cancelled) setDataUrl(null);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [value]);

  if (dataUrl === null) return null;

  return (
    <img
      src={dataUrl}
      alt="QR code to pair the Omnyo mobile app"
      className="size-40 rounded-md border border-border bg-white p-1"
    />
  );
}

function MemberMobilePairingSection() {
  const createMobileCode = useCreateTeamMobileCode();

  const [pairing, setPairing] = useState<CreateTeamMobileCodeResponse | null>(
    null,
  );

  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async () => {
    setError(null);

    try {
      const next = await createMobileCode.mutateAsync();
      setPairing(next);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Couldn't generate mobile pairing code.",
      );
    }
  };

  const qrText =
    pairing === null
      ? null
      : encodeMobilePairingPayload(mobilePairingPayload(pairing));

  return (
    <SettingsSection title="Pair your phone">
      <div className="space-y-3">
        <p className="text-sm text-subtle-foreground">
          Generate a one-time QR code to sign in to this team on the Omnyo
          mobile app and receive push notifications.
        </p>
        {error ? (
          <p className="text-xs text-destructive-text" role="alert">
            {error}
          </p>
        ) : null}
        {pairing && qrText ? (
          <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-recessed/50 p-3 sm:flex-row sm:items-start">
            <MemberQrCodeImage value={qrText} />
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-sm">
                Scan this QR code in the Omnyo mobile app, or enter the code by
                hand.
              </p>
              <div className="flex max-w-xs items-center gap-1 rounded-lg border border-border bg-surface-recessed py-1 pl-3.5 pr-1">
                <span
                  aria-label="Mobile pairing code"
                  className="min-w-0 flex-1 truncate font-mono text-sm font-medium tracking-widest"
                >
                  {pairing.code}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Copy pairing code"
                  onClick={() => void copyToClipboardWithToast(pairing.code)}
                >
                  <Icon name="Copy" aria-hidden />
                </Button>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={createMobileCode.isPending}
                onClick={() => {
                  void handleGenerate();
                }}
              >
                {createMobileCode.isPending
                  ? "Generating…"
                  : "Generate new code"}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={createMobileCode.isPending}
            onClick={() => {
              void handleGenerate();
            }}
          >
            <Icon name="Smartphone" aria-hidden />
            {createMobileCode.isPending ? "Generating…" : "Pair mobile app"}
          </Button>
        )}
      </div>
    </SettingsSection>
  );
}

export function MobileAppSection() {
  const phone = canOpenNativeScreen() ? nativeShellServerSummary() : null;
  const teamMeQuery = useTeamMe();
  const teamMe = teamMeQuery.data;
  const isMember = teamMe !== undefined && teamMe.role !== "owner";
  const isWaitingForRole = teamMe === undefined && teamMeQuery.isLoading;

  return (
    <section aria-label="Mobile" className="space-y-5">
      <div>
        <h2 className="text-base font-semibold">Mobile apps</h2>
        <p className="mt-1 text-sm text-subtle-foreground">
          Use Omnyo from your phone
        </p>
      </div>
      {phone === null ? null : <ThisPhoneSection phone={phone} />}
      {isWaitingForRole ? null : isMember ? (
        <MemberMobilePairingSection />
      ) : (
        <MachineAccessSettings title="Accessing Omnyo from your phone">
          {(pluginId) =>
            phone === null || pluginId === null ? (
              <PluginMobileSettingsSections pluginId={pluginId} />
            ) : (
              <>
                <p className="mt-3 text-xs text-subtle-foreground">
                  Any pairing code below is for another phone.
                </p>
                <PluginMobileSettingsSections pluginId={pluginId} />
              </>
            )
          }
        </MachineAccessSettings>
      )}
      <SettingsSection title="Apps">
        <SettingsRowList>
          <SettingsRow>
            <IosPlatformIcon />
            <span className="text-foreground">iOS</span>
            <span className="ml-auto text-subtle-foreground">
              Invite only, through TestFlight
            </span>
          </SettingsRow>
        </SettingsRowList>
      </SettingsSection>
    </section>
  );
}
