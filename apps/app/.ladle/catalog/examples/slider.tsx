import { useId, useState } from "react";
import { Slider } from "@omnyo/shared-ui/slider";

export function SliderExample() {
  const id = useId();
  const [width, setWidth] = useState(900);

  return (
    <div className="flex w-full max-w-sm flex-col gap-2">
      <div className="flex items-center justify-between text-sm">
        <span id={id}>Chat width</span>
        <span className="tabular-nums text-muted-foreground">{width} px</span>
      </div>
      <Slider
        aria-labelledby={id}
        aria-valuetext={`${width} pixels`}
        min={600}
        max={1600}
        step={4}
        value={[width]}
        onValueChange={([next]) => setWidth(next ?? width)}
      />
    </div>
  );
}
