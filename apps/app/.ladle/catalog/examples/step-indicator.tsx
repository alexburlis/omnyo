import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Card } from "@omnyo/shared-ui/card";
import { StepIndicator } from "@omnyo/shared-ui/step-indicator";
import {
  StepTransition,
  type StepDirection,
} from "@omnyo/shared-ui/step-transition";

const STEPS = [
  { id: "import", label: "Import", body: "Choose a workflow to set up." },
  { id: "brief", label: "Brief", body: "Describe the product and audience." },
  { id: "preview", label: "Preview", body: "Check the first week's drafts." },
  { id: "run", label: "Run", body: "Turn on the weekly schedule." },
] as const;

export function StepIndicatorExample() {
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<StepDirection>("forward");
  const step = STEPS[index];

  const go = (next: number) => {
    setDirection(next > index ? "forward" : "back");
    setIndex(next);
  };

  return (
    <div className="flex w-full max-w-lg flex-col gap-4">
      <StepIndicator steps={STEPS} currentIndex={index} />
      <Card className="overflow-hidden p-4">
        <StepTransition stepKey={step?.id ?? "done"} direction={direction}>
          <p className="text-sm text-foreground">
            {step === undefined ? "Every step is complete." : step.body}
          </p>
        </StepTransition>
      </Card>
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          disabled={index === 0}
          onClick={() => go(index - 1)}
        >
          Back
        </Button>
        <Button onClick={() => go(step === undefined ? 0 : index + 1)}>
          {step === undefined
            ? "Start again"
            : index === STEPS.length - 1
              ? "Finish"
              : "Continue"}
        </Button>
      </div>
    </div>
  );
}
