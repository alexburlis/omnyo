import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@omnyo/shared-ui/tabs";

export function TabsExample() {
  return (
    <Tabs defaultValue="activity" className="w-full max-w-md">
      <TabsList aria-label="Work item" className="w-full">
        <TabsTrigger value="activity">Activity</TabsTrigger>
        <TabsTrigger value="chats">Chats</TabsTrigger>
        <TabsTrigger value="checks">Checks</TabsTrigger>
        <TabsTrigger value="deploys" disabled>
          Deploys
        </TabsTrigger>
      </TabsList>
      <TabsContent value="activity" className="text-sm text-muted-foreground">
        Moved to In review 12 minutes ago.
      </TabsContent>
      <TabsContent value="chats" className="text-sm text-muted-foreground">
        Three chats are working on this item.
      </TabsContent>
      <TabsContent value="checks" className="text-sm text-muted-foreground">
        Two checks passed on pull request 182.
      </TabsContent>
    </Tabs>
  );
}
