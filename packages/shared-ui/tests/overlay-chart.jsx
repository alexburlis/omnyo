import { Bar, BarChart } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "../src/components/ui/chart";

export function OverlayChart() {
  return (
    <ChartContainer
      style={{ width: 320, height: 180, overflow: "clip" }}
      config={{ requests: { label: "Requests" } }}
    >
      <BarChart data={[{ requests: 42 }, { requests: 0 }]}>
        <Bar dataKey="requests" isAnimationActive={false} />
        <ChartTooltip content={<ChartTooltipContent hideLabel />} />
      </BarChart>
    </ChartContainer>
  );
}
