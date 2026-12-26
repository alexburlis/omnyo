import type { Host } from "@omnyo/domain";
import type { MachineAccessState } from "@omnyo/server-contract";
import { Switch } from "@omnyo/shared-ui/switch";
import { SettingsWithControl } from "@/components/ui/settings-section";
import { useMachineAccessAction } from "@/hooks/cache-owners/machine-access-cache-owner";

const label = "Allow cross-project commands by default";

const description =
  "Let your visible interactive chats run any command as the machine account in your other projects’ checkouts on current and future persistent machines.";

export function CrossProjectCommands({
  policy,
  hosts,
}: {
  policy: NonNullable<MachineAccessState["crossProject"]>;
  hosts: readonly Host[];
}) {
  const { pending, submit, failed } = useMachineAccessAction("cross-project");
  const machines = hosts.filter((host) => host.type === "persistent");

  const overrides = new Map(
    policy.overrides.map(
      ({ targetHostId, enabled }) =>
        [targetHostId, enabled ? "allow" : "block"] as const,
    ),
  );

  return (
    <div className="space-y-2 py-3 text-sm">
      <SettingsWithControl label={label} description={description}>
        <Switch
          checked={policy.enabled}
          disabled={pending}
          aria-label={label}
          aria-description={description}
          onCheckedChange={(enabled) =>
            submit({ kind: "cross-project", json: { enabled } })
          }
        />
      </SettingsWithControl>
      {machines.length > 0 && (
        <details className="open:space-y-2">
          <summary className="cursor-pointer">
            Machine exceptions ({overrides.size})
          </summary>
          {machines.map((host) => (
            <label
              key={host.id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className="min-w-0 wrap-anywhere">
                <bdi>{host.name}</bdi>{" "}
                <bdi className="text-xs text-subtle-foreground">{host.id}</bdi>
              </span>
              <select
                className="max-w-full rounded-md border border-input bg-background p-1.5 text-sm"
                value={overrides.get(host.id) ?? "inherit"}
                disabled={pending}
                onChange={(event) => {
                  const mode = event.currentTarget.value;

                  if (
                    mode === "inherit" ||
                    mode === "allow" ||
                    mode === "block"
                  )
                    submit({
                      kind: "cross-project",
                      json: { targetHostId: host.id, mode },
                    });
                }}
              >
                <option value="inherit">
                  Default ({policy.enabled ? "allow" : "block"})
                </option>
                <option value="allow">Allow</option>
                <option value="block">Block</option>
              </select>
            </label>
          ))}
        </details>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive-text">
          Couldn’t update cross-project commands. Check the setting and try
          again.
        </p>
      )}
    </div>
  );
}
