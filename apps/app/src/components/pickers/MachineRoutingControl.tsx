import type { MachineChoice } from "@omnyo/server-contract";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";

export interface MachineRouting {
  choice: MachineChoice;
  hostName: string;
  onChange: (choice: MachineChoice) => void;
}

export function MachineRoutingControl({
  choice,
  hostName,
  onChange,
}: MachineRouting) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1">
      <SegmentedControl<MachineChoice>
        ariaLabel="Machine selection"
        size="sm"
        className="max-w-full"
        value={choice}
        onValueChange={onChange}
        options={[
          { value: "default", label: "Automatic" },
          {
            value: "explicit",
            label: (
              <>
                <span className="min-w-0 truncate">{hostName}</span>
                <span>only</span>
              </>
            ),
            ariaLabel: `${hostName} only`,
          },
        ]}
      />
      <span className="max-w-full text-center text-xs wrap-anywhere text-muted-foreground">
        {choice === "default"
          ? `Prefers ${hostName} but may use another machine.`
          : `Queues on ${hostName} if it’s busy.`}
      </span>
    </div>
  );
}
