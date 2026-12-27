import type { ReactNode } from "react";
import { NotificationDeviceSettingsView } from "./device-settings.js";

export default {
  title: "plugins/Push notifications",
};

function SettingsCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      <div className="rounded-lg border border-border bg-card px-4 py-3.5">
        {children}
      </div>
    </section>
  );
}

const controls = {
  busy: false,
  message: null,
  onAllow: () => {},
  onTest: () => {},
};

export function DeviceSettings() {
  return (
    <div className="mx-auto max-w-3xl space-y-10 p-6">
      <SettingsCard title="Not asked yet">
        <NotificationDeviceSettingsView
          channel="web"
          permission="default"
          enabled
          {...controls}
        />
      </SettingsCard>
      <SettingsCard title="Allowed, test sent">
        <NotificationDeviceSettingsView
          channel="desktop"
          permission="granted"
          enabled
          {...controls}
          message={{
            tone: "success",
            text: "Test queued for desktop apps.",
          }}
        />
      </SettingsCard>
      <SettingsCard title="Blocked, channel off">
        <NotificationDeviceSettingsView
          channel="web"
          permission="denied"
          enabled={false}
          {...controls}
        />
      </SettingsCard>
    </div>
  );
}
