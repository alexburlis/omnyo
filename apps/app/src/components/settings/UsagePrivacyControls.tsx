import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@omnyo/shared-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { Switch } from "@omnyo/shared-ui/switch";
import { SettingsWithControl } from "@/components/ui/settings-section";
import {
  USAGE_PRIVACY_QUERY_KEY,
  applyUsagePrivacyStatus,
  beginUsagePrivacyCacheTransaction,
  invalidateUsagePrivacyStatus,
  rollbackUsagePrivacyCacheTransaction,
} from "@/hooks/cache-owners/system-config-cache-owner";
import { sdk } from "@/lib/sdk";
import { useTeamMe } from "@/lib/team";
import {
  readClientUsageConsent,
  saveClientUsageConsent,
} from "@/lib/usage-consent";
import type { UsageConsentRequest } from "@omnyo/domain/usage-telemetry";

export function useUsagePrivacy() {
  const client = useQueryClient();

  const query = useQuery({
    queryKey: USAGE_PRIVACY_QUERY_KEY,
    queryFn: () => sdk.system.experimental_usageStatus(),
    staleTime: 5 * 60_000,
  });

  const [eraseBusy, setEraseBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(
    purpose: UsageConsentRequest["purpose"],
    enabled: boolean,
    source: "settings" | "onboarding" = "settings",
  ) {
    setError(null);
    const stored = readClientUsageConsent();

    const transaction = beginUsagePrivacyCacheTransaction({
      enabled,
      purpose,
      queryClient: client,
    });

    try {
      if (purpose === "product" && !enabled)
        saveClientUsageConsent({ ...stored, active: null });

      const result = await sdk.system.experimental_usageConsent({
        purpose,
        choice: enabled ? "granted" : "declined",
        source,
        ...(stored.active ? { proof: stored.active } : {}),
      });

      if (result.proof) {
        try {
          saveClientUsageConsent({
            active: result.proof,
            proofs: [...new Set([...stored.proofs, result.proof])].slice(-64),
          });
        } catch {
          await sdk.system.experimental_usageConsent({
            purpose: "product",
            choice: "declined",
            source,
            proof: result.proof,
          });
          throw new Error(
            "Consent could not be saved in this browser. Extended analytics remains off.",
          );
        }
      }

      applyUsagePrivacyStatus(client, result.status);
    } catch (cause) {
      if (purpose === "product" && !enabled) {
        saveClientUsageConsent(stored);
      }

      rollbackUsagePrivacyCacheTransaction({
        queryClient: client,
        transaction,
      });
      setError(
        cause instanceof Error
          ? cause.message
          : "The privacy choice could not be saved.",
      );
    }
  }

  async function erase() {
    setEraseBusy(true);
    setError(null);
    const stored = readClientUsageConsent();
    saveClientUsageConsent({ ...stored, active: null });

    try {
      let pending = false;

      for (const proof of stored.proofs) {
        const status = await sdk.system.experimental_eraseUsageAnalytics(proof);

        if (status.product.erasure === "pending") pending = true;
      }

      if (pending)
        throw new Error(
          "Erasure is pending. The saved proof remains available here so you can retry.",
        );
      saveClientUsageConsent({ active: null, proofs: [] });
      await invalidateUsagePrivacyStatus(client);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Erasure is pending. Retry here when the collector is available.",
      );
    } finally {
      setEraseBusy(false);
    }
  }

  return { ...query, busy: eraseBusy, error, choose, erase };
}

function formatUsagePrivacyReason(reason: string): string {
  switch (reason) {
    case "granted":
      return "Enabled";
    case "declined":
      return "Disabled";
    case "consent-required":
      return "Off until enabled";
    case "default":
    case "notice":
      return "Enabled by default";
    default:
      return reason.replace(/-/gu, " ");
  }
}

export function UsagePrivacyControls({ disabled }: { disabled: boolean }) {
  const usage = useUsagePrivacy();
  const [preview, setPreview] = useState<string | null>(null);
  const [confirmEraseOpen, setConfirmEraseOpen] = useState(false);
  const [confirmDialogMounted, setConfirmDialogMounted] = useState(false);

  if (!usage.data)
    return usage.isError ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        <p className="text-destructive-text">
          Privacy settings could not be loaded.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void usage.refetch()}
        >
          Try again
        </Button>
      </div>
    ) : (
      <p role="status">Loading privacy settings…</p>
    );

  return (
    <>
      <SettingsWithControl
        label="Weekly activity count"
        description={`Anonymous weekly count when you send a chat or message. On by default — turn off anytime. Current state: ${formatUsagePrivacyReason(usage.data.count.reason)}.`}
      >
        <Switch
          aria-label="Weekly activity count"
          checked={usage.data.count.effective}
          disabled={disabled}
          onCheckedChange={(value) => void usage.choose("count", value)}
        />
      </SettingsWithControl>
      <SettingsWithControl
        label="Extended analytics"
        description={`Optional for this client. Shares app usage, settings, and Customize Omnyo prompts — not your agent chats or project files. Raw records expire after 30 days. Current state: ${formatUsagePrivacyReason(usage.data.product.reason)}.`}
      >
        <Switch
          aria-label="Extended analytics"
          checked={usage.data.product.effective}
          disabled={disabled}
          onCheckedChange={(value) => void usage.choose("product", value)}
        />
      </SettingsWithControl>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={usage.busy || readClientUsageConsent().proofs.length === 0}
          onClick={() => {
            setConfirmDialogMounted(true);
            setConfirmEraseOpen(true);
          }}
        >
          Erase this client’s analytics
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            void sdk.system
              .experimental_usagePreview()
              .then((value) => setPreview(JSON.stringify(value, null, 2)))
          }
        >
          Preview reported fields
        </Button>
      </div>
      {confirmDialogMounted ? (
        <ConfirmDeleteDialog
          open={confirmEraseOpen}
          onOpenChange={(open) => {
            if (!open && !usage.busy) setConfirmEraseOpen(false);
          }}
        >
          <ConfirmDeleteDialogContent
            title="Erase this client’s analytics?"
            description="Deletes this client’s saved analytics receipts and requests erasure of its recorded product usage data."
            confirmLabel="Erase analytics"
            pending={usage.busy}
            onCancel={() => setConfirmEraseOpen(false)}
            onConfirm={() => {
              setConfirmEraseOpen(false);
              void usage.erase();
            }}
          />
        </ConfirmDeleteDialog>
      ) : null}
      {preview ? (
        <p>These synthetic examples send nothing to the collector.</p>
      ) : null}
      {preview ? (
        <pre className="overflow-auto whitespace-pre-wrap text-xs">
          {preview}
        </pre>
      ) : null}
      {usage.error ? <p role="alert">{usage.error}</p> : null}
    </>
  );
}

/** The weekly-count notice for the workspace owner, shown at the top of the app content until they choose. */
export function OwnerOnlyUsageCountNotice() {
  const { data: teamMe, isLoading } = useTeamMe();

  if (
    (teamMe !== undefined && teamMe.role !== "owner") ||
    (teamMe === undefined && isLoading)
  ) {
    return null;
  }

  return <UsageCountNotice />;
}

export function UsageCountNotice() {
  const usage = useUsagePrivacy();

  if (!usage.data?.count.noticeRequired) return null;

  return (
    <aside
      aria-label="Weekly activity count notice"
      className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs leading-5"
    >
      <p className="min-w-[min(100%,16rem)] flex-1">
        Burlis Management GmbH uses a weekly count to understand use of Omnyo.
        This coordinator can send one identifier-free report after a chat or
        message each week. Your configured US region allows this by default
        after this notice. Extended analytics stays off until you choose it in
        Settings. You can turn the count off at any time in Settings → General.
      </p>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          variant="soft"
          size="xs"
          onClick={() => void usage.choose("count", false)}
        >
          Turn off
        </Button>
        <Button
          variant="soft"
          size="xs"
          onClick={() => void usage.choose("notice", true)}
        >
          Continue
        </Button>
      </div>
      {usage.error ? (
        <p role="alert" className="basis-full text-destructive-text">
          {usage.error}
        </p>
      ) : null}
    </aside>
  );
}
