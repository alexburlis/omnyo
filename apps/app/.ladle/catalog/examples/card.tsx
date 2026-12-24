import { useState } from "react";
import { Stack } from "@omnyo/shared-ui/layout";
import { Button } from "@omnyo/shared-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@omnyo/shared-ui/card";

export function CardExample() {
  const [opened, setOpened] = useState(0);

  return (
    <Stack gap="row" className="md:items-start md:grid md:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Preview server</CardTitle>
          <CardDescription>
            Starts when a chat first needs a page to look at.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Runs on Mac Pro, on port 61424.
        </CardContent>
        <CardFooter>
          <Button variant="outline">Restart</Button>
        </CardFooter>
      </Card>
      <Card asChild variant="interactive">
        <button
          type="button"
          className="text-left"
          onClick={() => setOpened((count) => count + 1)}
        >
          <CardHeader>
            <CardTitle>Release review</CardTitle>
            <CardDescription>
              Independent checks before anything ships. Opened: {opened}.
            </CardDescription>
          </CardHeader>
        </button>
      </Card>
    </Stack>
  );
}
