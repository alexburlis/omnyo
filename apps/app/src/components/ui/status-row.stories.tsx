import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { MetaChip } from "@omnyo/shared-ui/meta-chip";
import {
  StatusBadge,
  StatusDot,
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import {
  CatalogPage,
  Example,
  Facts,
  Force,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { StatusRowExample } from "../../../.ladle/catalog/examples/status-row";
import statusRowSource from "../../../.ladle/catalog/examples/status-row.tsx?raw";

export default {
  title: "components/Status row",
};

const TONES: readonly {
  tone: StatusTone;
  label: string;
  use: string;
}[] = [
  {
    tone: "active",
    label: "Running",
    use: "Something is working right now",
  },
  { tone: "success", label: "Done", use: "It finished and nothing is left" },
  {
    tone: "result",
    label: "Live",
    use: "A result worth seeing, such as a deploy going live. The only green one",
  },
  {
    tone: "pending",
    label: "Starting",
    use: "It has not begun, or is waiting for something else",
  },
  {
    tone: "warning",
    label: "Needs you",
    use: "It waits for a person, or works but someone should look",
  },
  { tone: "error", label: "Didn’t start", use: "It failed" },
  {
    tone: "neutral",
    label: "Stopped",
    use: "Idle on purpose, or a schedule",
  },
];

const MACHINES: readonly {
  name: string;
  tone: StatusTone;
  status: string;
}[] = [
  { name: "Mac Pro", tone: "neutral", status: "Online" },
  { name: "MacBook Pro", tone: "neutral", status: "Online" },
  { name: "Fedora tower", tone: "neutral", status: "Online" },
  { name: "Windows desktop", tone: "neutral", status: "Offline" },
  { name: "Cloud sandbox 1", tone: "pending", status: "Starting" },
  { name: "Cloud sandbox 2", tone: "neutral", status: "Offline" },
  { name: "Cloud sandbox 3", tone: "neutral", status: "Offline" },
  { name: "Cloud sandbox 4", tone: "neutral", status: "Offline" },
];

function OpenButton() {
  return (
    <Button size="xs" variant="soft">
      <Icon name="ExternalLink" aria-hidden="true" />
      Open
    </Button>
  );
}

export function Overview() {
  return (
    <CatalogPage id="status-row">
      <Guide
        use={[
          "A short list of things that each have a state, such as dev servers, waits, permissions or trusted devices.",
          "One line that says what it is, how it is doing and what you can do about it.",
          "A small icon with a count inside a denser row: use the meta chip on this page.",
        ]}
        avoid={[
          "Browsing, searching or filtering a long collection: use Resource list.",
          "A word on a row that is not a state, such as fork or Official: use Badge and pill.",
          "A message about a problem on the page: use Notice.",
        ]}
      />
      <Example source={statusRowSource}>
        <StatusRowExample />
      </Example>
      <Section
        title="Tones"
        note="The tone picks the mark's shape and the colour of the mark and the status word. Each shape also reads without colour. A row's mark is hidden from screen readers, so always give the row a status word."
      >
        <Stage className="flex flex-col gap-3">
          {TONES.map(({ tone, label, use }) => (
            <div key={tone} className="flex items-center gap-3">
              <div className="flex w-32 shrink-0 items-center gap-2">
                <StatusDot tone={tone} />
                <StatusBadge tone={tone}>{label}</StatusBadge>
              </div>
              <span className="min-w-0 text-xs text-muted-foreground">
                {tone}: {use}
              </span>
            </div>
          ))}
        </Stage>
      </Section>
      <Section
        title="What a row holds"
        note="Every part is optional except the tone and the title."
      >
        <Stage>
          <StatusList label="Example row">
            <StatusRow
              tone="warning"
              title="localhost:3000"
              status="Port in use"
              meta={["Mac Pro", "started 4 min ago"]}
              detail="Another process is already listening on this port."
              error="The preview command exited with code 1."
              actions={<OpenButton />}
            />
          </StatusList>
        </Stage>
        <Facts
          columns={["Prop", "What it shows"]}
          rows={[
            ["title", "The name, on one line. Cut with an ellipsis."],
            ["status", "A short word in a colored label after the title."],
            [
              "meta",
              "Small facts after the status, separated by dots. Each is cut when too long, and the group wraps.",
            ],
            ["detail", "A sentence below, for what the status means."],
            ["error", "A red sentence with an alert icon, below the detail."],
            ["actions", "Buttons on the right, usually size xs."],
            ["leading", "Replaces the dot, for example with a spinner."],
            [
              "contextMenuItems",
              "The same actions on right-click, or on long press on a phone.",
            ],
          ]}
        />
      </Section>
      <Section
        title="States"
        note="A row has no hover or focus of its own. Its buttons do, so see Button."
      >
        <Stage>
          <SpecimenGrid minWidth="16rem">
            <Specimen label="Rest">
              <StatusList label="Rest" className="w-full">
                <StatusRow
                  tone="active"
                  title="localhost:61424"
                  status="Running"
                  meta={["Mac Pro"]}
                  actions={<OpenButton />}
                />
              </StatusList>
            </Specimen>
            <Specimen label="Error">
              <StatusList label="Error" className="w-full">
                <StatusRow
                  tone="error"
                  title="localhost:61423"
                  status="Didn’t start"
                  meta={["Mac Pro"]}
                  error="The preview command exited with code 1."
                />
              </StatusList>
            </Specimen>
            <Specimen label="Busy">
              <StatusList label="Busy" className="w-full">
                <StatusRow
                  tone="pending"
                  title="localhost:5173"
                  status="Restarting"
                  meta={["Fedora tower"]}
                  leading={
                    <Icon
                      name="Spinner"
                      aria-hidden="true"
                      className="size-3.5 animate-spin text-muted-foreground"
                    />
                  }
                  actions={
                    <Button size="xs" variant="soft" disabled aria-busy="true">
                      Restart
                    </Button>
                  }
                />
              </StatusList>
            </Specimen>
            <Specimen label="Action disabled">
              <StatusList label="Action disabled" className="w-full">
                <StatusRow
                  tone="neutral"
                  title="localhost:4000"
                  status="Stopped"
                  meta={["Mac Pro"]}
                  actions={
                    <Button size="xs" variant="soft" disabled>
                      Open
                    </Button>
                  }
                />
              </StatusList>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Plain list"
        note="Use variant plain when the list sits inside a surface that already has a border, such as a settings section."
      >
        <Stage>
          <div className="rounded-2xl border border-border bg-card shadow-card">
            <StatusList label="Trusted devices" variant="plain">
              <StatusRow
                tone="active"
                title="Studio MacBook Pro"
                status="This device"
                detail="Administrator · Expires in 29 days"
                actions={
                  <Button size="xs" variant="soft">
                    Revoke access
                  </Button>
                }
              />
              <StatusRow
                tone="active"
                title="iPhone"
                detail="Review only · Expires in 12 days"
                actions={
                  <Button size="xs" variant="soft">
                    Revoke access
                  </Button>
                }
              />
            </StatusList>
          </div>
        </Stage>
      </Section>
      <Section
        title="Meta chip"
        note="A small icon, with a count if it needs one, for facts in a dense row. Hover or focus a chip to read what it means. The description is also its accessible name, because the icon and count are hidden from screen readers."
      >
        <Stage>
          <SpecimenGrid minWidth="8rem">
            <Specimen label="neutral">
              <MetaChip
                icon="CornerDownLeft"
                label="1"
                description="1 reply is waiting for you"
              />
            </Specimen>
            <Specimen label="attention">
              <MetaChip
                icon="Clock"
                label="2"
                description="2 waits will bring this chat back"
                tone="attention"
              />
            </Specimen>
            <Specimen label="success, icon only">
              <MetaChip
                icon="Check"
                description="Ready to archive"
                tone="success"
              />
            </Specimen>
            <Specimen label="error">
              <MetaChip
                icon="AlertCircle"
                label="3"
                description="3 commands failed"
                tone="error"
              />
            </Specimen>
            <Specimen label="Focus">
              <Force state="focus">
                <MetaChip
                  icon="Clock"
                  label="2"
                  description="2 waits will bring this chat back"
                  tone="attention"
                />
              </Force>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section title="Sizes">
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            ["Action button, size xs", "20 px high", "36 px high"],
            ["Meta chip, drawn", "20 px high", "20 px high"],
            ["Meta chip, area that takes a tap", "28 px high", "36 px high"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="A long title is cut on one line. Meta wraps to the next line, and so does an error, breaking a long path where it must. If a title may need two lines, pass it in a span with whitespace-normal, as the list of waits in a chat does."
      >
        <Stage className="flex flex-col gap-4">
          <StatusList label="Long content">
            <StatusRow
              tone="neutral"
              title="Run nightly CI check, then summarize any new failures in the release thread"
              status="Repeats"
              meta={[
                "every 30 min",
                "next at 14:30",
                "Mac Pro in the studio, on the second floor",
              ]}
              actions={
                <Button size="xs" variant="soft">
                  Cancel wait
                </Button>
              }
            />
            <StatusRow
              tone="error"
              title="feat/design-system-library-and-catalog"
              status="Didn’t start"
              error="The preview command exited with code 1 after 40 seconds, because ~/worktrees/omnyo/design-system/apps/app could not be read."
            />
          </StatusList>
          <StatusList label="Machines">
            {MACHINES.map(({ name, tone, status }) => (
              <StatusRow
                key={name}
                tone={tone}
                title={name}
                status={status}
                leading={
                  status === "Online" ? (
                    <span className="size-2 rounded-full bg-success" />
                  ) : undefined
                }
              />
            ))}
          </StatusList>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            [
              "Tab",
              "Moves to each action button and each meta chip, in order. A row is not a stop of its own.",
            ],
            ["Return or Space", "Presses the focused button."],
            [
              "Esc",
              "Closes the tooltip of a focused meta chip. Focus stays on the chip.",
            ],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}
