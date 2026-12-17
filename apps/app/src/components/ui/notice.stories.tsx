import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { NoticeExample } from "../../../.ladle/catalog/examples/notice";
import noticeSource from "../../../.ladle/catalog/examples/notice.tsx?raw";

export default { title: "components/Notice" };

const LONG_PATH =
  "/Users/sam/worktrees/omnyo/claude--banner-narrow-widths/apps/app/src/components/promptbox/banner/WaitingToSendCard.tsx";

export function Overview() {
  return (
    <CatalogPage id="notice">
      <Guide
        use={[
          "A problem or result about something that is still on screen.",
          "A message that stays until the person fixes it or dismisses it.",
          "A next step the person can take, as one or two small buttons.",
        ]}
        avoid={[
          "A short result that can go away by itself: use a toast, with appToast from @/components/ui/app-toast in the app.",
          "A list or panel with nothing in it: use Empty state.",
          "Content that failed to load and can be retried: use Load error.",
          "A question that must be answered first: use Dialog.",
        ]}
      />
      <Section
        title="Which one to use"
        note="All four say something about state. They differ in how long they stay and what they are about."
      >
        <Facts
          columns={["Use", "When", "Example"]}
          rows={[
            [
              "Notice",
              "Something is wrong or worth knowing, next to what it affects. It stays.",
              "Codex CLI is not installed",
            ],
            [
              "Empty state",
              "There is nothing to list yet. Say why, and what to do.",
              "No workflow runs yet",
            ],
            [
              "Load error",
              "Content that should be here could not load. Offer a retry.",
              "Couldn’t load chats",
            ],
            [
              "Toast",
              "A result of something the person just did. It goes away by itself.",
              "Saved a disabled copy",
            ],
          ]}
        />
      </Section>
      <Example
        source={noticeSource}
        note="Put the message in the children. Actions float after the text, on its last line when there is room."
      >
        <NoticeExample />
      </Example>
      <Section
        title="Tones"
        note="Pick the tone for how much the person needs to act. Every tone except neutral draws the mark it has in a status row; success draws the green check, because a notice only speaks up for a result worth seeing. Pass an icon to replace the mark."
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="error: something failed, or cannot continue">
            <Notice
              tone="error"
              heading="Child chat failed"
              meta="+2 more"
              className="w-full"
            >
              The provider stopped responding after 3 attempts.
            </Notice>
          </Specimen>
          <Specimen label="warning: something is missing or about to go wrong">
            <Notice
              tone="warning"
              heading="Needs you"
              className="w-full"
              actions={
                <Button variant="soft" size="xs">
                  Reply
                </Button>
              }
            >
              Choose which release channel to publish to.
            </Notice>
          </Specimen>
          <Specimen label="success: a result worth keeping on screen">
            <Notice
              tone="success"
              heading="Ready to archive"
              className="w-full"
              actions={
                <>
                  <Button variant="ghost" size="xs">
                    Not ready
                  </Button>
                  <Button variant="ghost" size="xs">
                    <Icon name="Archive" aria-hidden="true" />
                    Archive
                  </Button>
                </>
              }
            />
          </Specimen>
          <Specimen label="active: something is running now">
            <Notice
              tone="active"
              heading="Moving the server"
              className="w-full"
            >
              Chats stay open. This machine takes over in about a minute.
            </Notice>
          </Specimen>
          <Specimen label="pending: something is waiting to start">
            <Notice
              tone="pending"
              heading="Waiting for Studio Mac"
              className="w-full"
            >
              The update installs when the machine is back online.
            </Notice>
          </Specimen>
          <Specimen label="neutral: plain information">
            <Notice tone="neutral" heading="Saved to" className="w-full">
              <code className="font-mono">~/.omnyo/exports/chat-1042.md</code>
            </Notice>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Parts"
        note={
          <>
            Every part is optional. Pass{" "}
            <code className="font-mono">role=&quot;alert&quot;</code> when the
            notice appears because of something the person just did, so a screen
            reader reads it out.
          </>
        }
      >
        <Stage className="flex flex-col gap-4">
          <Specimen label="Heading and message">
            <Notice
              tone="warning"
              heading="Codex CLI is not installed"
              className="w-full"
            >
              Install it on this machine to start chats with Codex.
            </Notice>
          </Specimen>
          <Specimen label="Message only">
            <Notice tone="warning" className="w-full">
              Switched to a fallback model because the selected one is
              unavailable.
            </Notice>
          </Specimen>
          <Specimen label="Heading only">
            <Notice
              tone="success"
              heading="Saved a disabled copy"
              className="w-full"
            />
          </Specimen>
          <Specimen label="Your own icon">
            <Notice
              tone="error"
              icon="Unavailable"
              heading="Blocked"
              className="w-full"
            >
              Follow up in this chat when the dependency is ready.
            </Notice>
          </Specimen>
          <Specimen label="No icon">
            <Notice tone="neutral" icon={null} heading="Tip" className="w-full">
              Archived chats stay in search.
            </Notice>
          </Specimen>
          <Specimen label="Footer: a second line under everything">
            <Notice
              tone="error"
              heading="Retry failed"
              className="w-full"
              actions={
                <Button variant="soft" size="xs">
                  Retry
                </Button>
              }
              footer={
                <p className="pl-5.5 text-destructive-text">
                  Could not retry the run. Try again.
                </p>
              }
            >
              The provider stopped responding.
            </Notice>
          </Specimen>
        </Stage>
      </Section>
      <Section
        title="Bare"
        note="Use bare inside a surface that already has a border, such as a card or a diff. It drops the frame and keeps the rest."
      >
        <Stage>
          <div className="rounded-xl border border-border bg-card">
            <Notice
              tone="error"
              variant="bare"
              heading="Diff unavailable"
              className="px-3 py-1.5"
              actions={
                <Button variant="ghost" size="xs">
                  Retry
                </Button>
              }
            >
              The file is too large to show inline.
            </Notice>
          </div>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="Action buttons shrink to fit the text line. Choose Tablet or Phone above to see the touch sizes."
      >
        <Facts
          columns={["Part", "Mouse", "Touch"]}
          rows={[
            ["Action button, drawn", "20 px high", "28 px high"],
            ["Action button, hit area", "20 px high", "36 px high"],
          ]}
        />
      </Section>
      <Section
        title="Long content"
        note="Text breaks anywhere, so a long path never pushes the notice wider than its pane. Actions drop to their own line when the text leaves no room."
      >
        <Stage className="flex flex-col gap-4">
          <Notice tone="neutral" heading="Saved to" className="w-full">
            <code className="font-mono">{LONG_PATH}</code>
          </Notice>
          <Specimen label="240 px pane">
            <div className="w-60 max-w-full">
              <NarrowNotice />
            </div>
          </Specimen>
          <Specimen label="320 px pane">
            <div className="w-80 max-w-full">
              <NarrowNotice />
            </div>
          </Specimen>
        </Stage>
      </Section>
      <Section title="Keyboard">
        <Facts
          columns={["Key", "What it does"]}
          rows={[
            ["Tab", "Moves through the actions. The notice itself is skipped."],
            ["Return or Space", "Presses the focused action."],
          ]}
        />
      </Section>
    </CatalogPage>
  );
}

function NarrowNotice() {
  return (
    <Notice
      tone="error"
      heading="Child chat failed"
      className="w-full"
      actions={
        <>
          <Button variant="ghost" size="xs">
            <Icon name="ArrowUpRight" aria-hidden="true" />
            Open chat
          </Button>
          <Button variant="soft" size="xs">
            Retry
          </Button>
        </>
      }
    >
      The provider stopped responding after 3 attempts.
    </Notice>
  );
}
