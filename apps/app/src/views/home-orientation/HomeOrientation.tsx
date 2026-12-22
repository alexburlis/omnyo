import { cn } from "@omnyo/shared-ui/lib/utils";
import { homeGreetingText } from "./home-orientation";
import { useCurrentHour, useHomeOwnerFirstName } from "./useHomeOrientation";

export type HomeGreetingLayout = "stage" | "compact";

export function HomeGreeting({ layout }: { layout: HomeGreetingLayout }) {
  const hour = useCurrentHour();
  const { firstName, isSettled } = useHomeOwnerFirstName();

  return (
    <div
      data-testid="home-greeting"
      className={cn("text-center", layout === "stage" ? "mb-6" : "mb-5")}
    >
      <h1
        className={cn(
          "font-semibold tracking-tight text-foreground",
          layout === "stage" ? "text-display" : "text-xl",
          !isSettled && "invisible",
        )}
      >
        {homeGreetingText(hour, firstName)}
      </h1>
    </div>
  );
}
