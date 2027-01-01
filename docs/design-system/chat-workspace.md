# Chat workspace scenarios

In **Prototype**, open [New chat](http://127.0.0.1:61019/?composer=inbox&case=new-chat) with the message field focused, [the chatbox and progress summaries](http://127.0.0.1:61019/?composer=inbox&case=pilot) or [the 280 px sidebar](http://127.0.0.1:61019/?composer=inbox&case=narrow). These three Chats examples are near the top of **Glass → Workspace state**.

The compact footer shows both weekly percentages. Open the usage details to check which values are estimated. **Current app** and **Prototype** use the same compact usage component.

Select **Inbox** and open the Omnyo Sentry question to exercise the other route through the same workspace. Sample actions live in memory. Selecting a different **Workspace state** resets the sample account. Clicking between **Current app** and **Prototype** keeps the two views mounted.

## Shared app surfaces

Both views use `SampleApp` and `AppRoutes`. Fixtures populate the query cache for the actual timeline, scrubber, secondary panel, navigation history and project chooser. The app supplies the menu rows, shortcuts, icons, account card and responsive drawers. The prototype supplies a local chat list, sample action handlers, the archive glyph and a compact reply area using the app toolbar. The New Chat popover and the simulation controls are design variations. The Studies tab keeps isolated examples separate from this route.

To check a change to an existing menu, open it in both views with defaults selected. The browser check in `workspace-parity.mjs` opens the app picker, project switcher, account card, theme options, chat header and row menu. It compares common item order, icon sizes, padding, radius, gaps and text metrics. The app account and project actions that require a server have no live connection here.

## How to explore

- Press **N** in the preview or choose **New chat**. Type before choosing a destination. Escape returns to the previous context. Reopen to finish the draft.
- Expand the icon on **Offline map tiles** for a related conversation and history. Search for **legend** to keep just the matching child with its parent. Right-click a conversation for read, shelf and archive actions.
- **Knock Twice pilot** shows the recording preview, review details, a goal and a checklist. The toolbar adapts to the pane. Choose **Working + queue** to try adding replies, finishing one task or stopping with text in the editor.
- **Inbox** separates action requests from read status. Answer a question and switch to another conversation while the eight-second sample runs. Return to clear the unread result. Use **Ask again**, **Wait**, **Fail** and **Finish** to exercise transitions immediately.
- **Bots** contains automation and plugin runs across projects. Bot questions and failures enter **Needs you** only. Non-actionable runs remain in the Inbox **Bots** group unless shelved or archived.
- **Current app** uses the web routes and local shell fixtures. The focused component samples remain available under Studies. They exercise individual controls independently of the combined workspace.

## When a run needs an answer

[Open Inbox](http://127.0.0.1:61019/?composer=inbox) and select the Sentry question. A blocking question sits above the reply field with two choices. In the prototype, type a different answer in the field or choose a button to keep your draft for later. On interruption, queued follow-ups stay separate from the draft. The production view keeps structured answers and approvals in the request itself so a pending draft cannot grant permission. The pending question appears once and joins the conversation history when you respond. The same interaction works in ordinary chats and Bots.

The amber question mark indicates a decision even after the chat is read. A failed run has a red Retry action instead. Waiting for an external event and optional prompts keep their smaller controls.

[Open the extended Inbox](http://127.0.0.1:61019/?composer=inbox&case=file). Choose **Workspace state** to jump to a request or simulate a delivery problem. The original, smaller Inbox is still available from the Sentry link. Switch rows to keep your selections and drafts. The links below reset the fixtures and select a specific conversation.

| Sample | What to try |
|---|---|
| [Mobile screenshots](http://127.0.0.1:61019/?composer=inbox&case=optional) | Include or skip a screenshot while work continues. |
| [Caption export tests](http://127.0.0.1:61019/?composer=inbox&case=permission) | Ask about a command. Only **Allow once** grants simulated permission. The sample never executes a command. |
| [Settings navigation](http://127.0.0.1:61019/?composer=inbox&case=choices) | Compare three layouts, pick shortcuts and go back to revise a choice. |
| [Resume interrupted uploads](http://127.0.0.1:61019/?composer=inbox&case=plan) | Review the steps, minimize the plan and reopen it. Small screens show expandable step summaries. |
| [CI failure triage](http://127.0.0.1:61019/?composer=inbox&case=retry) | Review the error in the timeline and retry. |

Use the down arrow or press Escape inside a blocking request to minimize it. **Review** restores the pending decision. In a short window, focusing the answer field folds the request so that the full toolbar and recent messages stay visible.

### What determines the size

- Questions, plan reviews, approvals and proposals pause a run. Show the decision and the evidence it needs. Keep actions in view while long content scrolls. A file edit includes its diff. A tool call shows its target. A watch includes its schedule and checks.
- Shorter rows cover an optional question, a suggested reply in Results, confirmation of a manual step, a dependency on another chat and errors. A failed operation can offer Retry only when the sample says it is safe.
- Approval requires an explicit action. Asking about a permission or a required choice leaves it pending. Unknown delivery disables a second send until a status check confirms the first answer. A revised request requires another review.
- The sample uses the app’s Inbox projection and shared controls. A compile-time mapping checks the five decision types, four non-plan approval subjects and five actionable proposals. Archive remains a chat action, as in the app’s proposal selector. The plugin examples cover a required field, an external step and an unsupported client. Other plugins can supply their own presentation. Account access, scheduling, message delivery and file changes are all simulated.

## Coverage changes

The earlier sidebar grouped pinned and dated rows. **S11** now checks that starting a chat places it first in a single ordinary list. **S01–S07** and **S12–S16** use the same parent and history in this list. **S08** uses an empty sample project. **S17** checks the details control with less available width. **S23** uses the fixed Archived toggle. **I06**, **I07** and **I10** check ordering after read, shelf and archive changes. The model tests additionally check restoration of an independently archived child.

The Playwright entry point is `apps/app/.ladle/tests/playground.mjs`. With the managed Playground running on port 61019, run the file through the repository build queue with `OMNYO_FRONTEND_PLAYWRIGHT_MODULE` set to the absolute path of the installed `@playwright/test` package and no URL argument. It checks the sandboxed preview, the workspace below, the shell comparison and the focused component samples. Optional `OMNYO_PLAYGROUND_CAPTURES` saves local viewport images. Keep them outside version control. The tests use Chromium with sample data, simulated input composition and small viewports. No actual uploads, bot messages or system keyboard actions occur.

## Interaction inventory

The final column marks the 27 cases that required a design correction during the original review. Each named case maps to the browser exercise with the same ID. The dimensions are initial CSS pixels.

| ID | Scenario | Window | Expected behavior | Regression |
|---|---|---|---|---|
| N01 | New chat opens ready to type | 1354 × 910 | The caret starts in the message. Search is hidden and Start is disabled. |  |
| N02 | First keystroke | 1024 × 768 | Typing immediately writes the first word and enables Start. |  |
| N03 | Whitespace and Enter | 900 × 700 | Spaces alone never create a chat. |  |
| N04 | Two lines and an attachment | 1280 × 800 | Shift+Enter adds a line. Attaching keeps the text and caret. |  |
| N05 | Long paste on a small phone | 320 × 568 | The draft scrolls inside the editor. The send button stays reachable. |  |
| N06 | Close and reopen with a selection | 1110 × 750 | A leading blank line, cursor position and attachment survive Escape and N. | Yes |
| N07 | Select a word | 1100 × 720 | Ctrl+Shift+Left selects text without moving the project. | Yes |
| N08 | Composing text | 390 × 844 | Enter during IME composition leaves the message intact. |  |
| N09 | New chat keyboard loop | 1230 × 800 | Tab and Shift+Tab stay inside the popover and Escape returns to its opener. |  |
| N10 | Change model with a draft | 1100 × 680 | The menu opens above the picker. Selecting a model returns to the message. |  |
| N11 | Options in a short window | 740 × 340 | The complete menu can scroll and its last action is reachable. |  |
| N12 | Sample transcript at cursor | 390 × 844 | The transcript inserts between words without replacing the draft. | Yes |
| N13 | Remove an attachment | 860 × 610 | Removing the file leaves the message and active field alone. |  |
| N14 | Return to the underlying reply | 1200 × 720 | A new message and a follow-up keep separate drafts and focus. |  |
| N15 | Long project and machine names | 604 × 605 | Long labels truncate inside the picker without pushing out selection marks. |  |
| D01 | All projects | 1180 × 740 | Browse every project and No project without hiding the message. |  |
| D02 | Search projects and machines | 1280 × 840 | A shared search shows the type for each matching row. |  |
| D03 | No matches | 390 × 844 | An empty search result is explicit. Enter cannot send the draft. |  |
| D04 | Clear and cancel search | 1060 × 700 | Clearing resets the list. Escape closes only search and restores writing. |  |
| D05 | Last project by keyboard | 970 × 690 | Arrow Up wraps to the last result and Enter selects No project. Workspace disappears. |  |
| D06 | Change both destinations | 1220 × 780 | The selected project and machine remain checked and typing resumes. |  |
| D07 | Machine that needs setup | 1050 × 690 | Setup guidance leaves the previous machine selected. |  |
| D08 | Two layers of Escape | 390 × 740 | Dismiss machine setup then search, keeping the draft and machine. |  |
| D09 | Workspace per project and host | 1300 × 780 | Switching away and back restores the selected workspace. |  |
| D10 | Workspace menu on a phone | 375 × 620 | On a phone the machine tab exposes workspace and its menu fits. |  |
| D11 | Compact list navigation | 390 × 680 | Arrow Right moves from a project to the selected machine. |  |
| D12 | Send with a custom setup | 1380 × 900 | The new chat inherits model, Fast mode, machine and branch. | Yes |
| D13 | No project submission | 1240 × 750 | Sending unscoped work creates a chat without a branch picker. | Yes |
| D14 | All destination shortcuts | 940 × 675 | Opening from More and finding a machine works with the keyboard. |  |
| D15 | Landscape with a tall draft | 568 × 320 | A short window keeps the selected machine reachable even with a long draft. |  |
| D16 | Resize across the picker breakpoint | 1290 × 744 | The selected destination survives a switch to tabs and back. |  |
| P01 | Full chat at rest | 1354 × 910 | All three progress summaries fit in one row. The editor stays empty. |  |
| P02 | No progress | 1200 × 730 | An idle chat with no cards leaves no empty progress strip. |  |
| P03 | Only Glance | 1080 × 735 | A conversation without a goal shows one status when it starts working. |  |
| P04 | Review details | 1360 × 860 | Glance exposes the checks and recording preview action. |  |
| P05 | Pause a goal | 1280 × 800 | Both the summary and open panel show the paused goal. |  |
| P06 | Resume a goal | 1024 × 768 | Resume restores progress without moving the cursor in the reply. |  |
| P07 | Partially complete | 1070 × 710 | One of two tasks is done. Both rows are reachable. |  |
| P08 | Nothing completed | 390 × 844 | Unchecking the first task updates the count and next task. |  |
| P09 | All complete | 1440 × 880 | The checklist and summary agree after the last task is checked. |  |
| P10 | Switch and dismiss a panel | 980 × 690 | Changing panels leaves only one open and Escape returns focus to its button. |  |
| P11 | Narrowest summary | 320 × 568 | At 320px the count and three actions stay legible and separate. |  |
| P12 | Open preview from Glance | 1150 × 800 | View recording scrolls the example into view and closes details. |  |
| P13 | Expanded recording | 1100 × 730 | Pause and expand preserve the recording controls above the conversation. |  |
| P14 | Close recording on a phone | 390 × 740 | Escape dismisses the enlarged preview and restores the recording. |  |
| P15 | Activity details | 1200 × 800 | Expanding the check history shows the measured window sizes. |  |
| P16 | Full-width editor on a large screen | 1920 × 1080 | With the app set to Full width, the composer and summaries fill the same column. |  |
| R01 | Multiline follow-up | 1000 × 660 | A long draft scrolls while the toolbar stays reachable. |  |
| R02 | Expand with a leading newline | 1250 × 830 | A leading blank line and selection survive expanding and changing models. | Yes |
| R03 | Attachment and permissions | 1140 × 760 | Changing permissions keeps the sample file and reply. |  |
| R04 | Insert plan command | 1280 × 810 | Choosing Plan inserts the command at the caret and keeps focus. |  |
| R05 | More on a phone | 320 × 568 | Compact controls remain available through the overflow menu. |  |
| R06 | Model and speed | 1260 × 790 | The selected model and speed survive a trip to another chat. |  |
| R07 | Empty submission | 920 × 660 | Enter with only spaces leaves the idle reply unsent. |  |
| R08 | Reply during composition | 390 × 770 | IME Enter never queues or sends a partially composed reply. |  |
| R09 | Reply settings | 1440 × 880 | The toolbar keeps the chosen machine and branch after switching chats. |  |
| R10 | Context usage | 1210 × 760 | The context popover is attached to a usable trigger. |  |
| R11 | Independent drafts | 1320 × 780 | Different chats keep their own text, attachment and expansion. |  |
| R12 | Long unbroken content | 360 × 720 | The sidebar contains the long title and the editor wraps a pasted token without side scrolling. | Yes |
| R13 | Sample text that looks like markup | 1150 × 740 | Code and quotes display as literal text. |  |
| Q01 | Working | 1280 × 800 | Glance, queue affordance and Stop communicate the active run. |  |
| Q02 | Queue several replies | 1200 × 720 | Queue rows scroll and display the newest addition without moving Send offscreen. | Yes |
| Q03 | Remove a queued item | 1120 × 700 | Removing one queued reply keeps the others in order and returns to typing. |  |
| Q04 | Finish one job | 1210 × 730 | Only the first queued message starts. A pending draft remains in the editor. |  |
| Q05 | Stop with a pending draft | 1150 × 730 | All unsent text returns in order and the caret is ready at the end. | Yes |
| Q06 | Switch to idle preview | 1220 × 740 | Switching to an idle sample cannot leave a queue without a Stop button. | Yes |
| Q07 | Short window under load | 568 × 320 | A queued reply, attachment and expanded draft still leave Finish accessible. | Yes |
| Q08 | Busy chat in background | 1200 × 790 | Switching chats preserves the running state, queue and pending draft. |  |
| Q09 | Finish with an empty queue | 1350 × 840 | Finishing removes Stop, restores Send and keeps progress. |  |
| Q10 | Expand while working on a phone | 360 × 640 | Queue, attachment, long text and Stop coexist in a narrow editor. | Yes |
| S01 | Unread parent with children | 1300 × 820 | The unread dot centers on the main line. Child conversations and the earlier history entry remain distinct. |  |
| S02 | Hover the project icon | 1354 × 910 | The whole icon changes and the text never shifts horizontally. |  |
| S03 | Collapse at minimum width | 1070 × 735 | The title, icon and unread dot stay aligned when children close. |  |
| S04 | Expand using the keyboard | 1200 × 800 | Right Arrow exposes both related rows without selecting the parent. |  |
| S05 | Search by child title | 1240 × 800 | Only the matching child and its parent appear in results. | Yes |
| S06 | Clear a child search | 1100 × 740 | Clearing search restores the original collapsed and expanded groups. | Yes |
| S07 | No matching chats | 1080 × 705 | No results is distinct from an empty project. |  |
| S08 | Filter the last project | 1260 × 750 | The filter includes every project and explains an empty project. | Yes |
| S09 | Back twice | 1290 × 790 | Two Back actions return to the original chat with Forward available. | Yes |
| S10 | Replace forward history | 1180 × 730 | Visiting another chat after going back discards the old forward path. | Yes |
| S11 | Newest conversation | 1300 × 820 | The new ordinary chat leads Chats, with a visible timestamp and no date or pin section. | Yes |
| S12 | Mark a parent read | 1220 × 790 | The dot clears and the context action changes to Mark unread. |  |
| S13 | Archive a child | 1190 × 750 | Only the child disappears. Its parent and sibling stay visible and Undo is available. | Yes |
| S14 | Undo an archive | 1290 × 800 | Undo restores the row and its open draft. |  |
| S15 | Archive list | 1180 × 740 | A chat archived from the context menu appears in the archive with Restore. | Yes |
| S16 | New Chat over an archive notice | 1060 × 680 | No stale notification covers the new message or picker. | Yes |
| S17 | Close narrow details | 1110 × 750 | After narrowing the pane, the title and close button remain reachable. | Yes |
| S18 | Mobile drawer | 390 × 844 | Opening the drawer isolates background focus. The current row stays visible. | Yes |
| S19 | Select the current chat | 390 × 770 | Touch search shows a child with its parent. After closing search, tapping the active row dismisses the drawer. | Yes |
| S20 | Keep reading across chats | 1210 × 670 | Opening another chat and returning restores the saved timeline anchor. | Yes |
| S21 | Keep reading on resize | 1290 × 744 | Resizing a conversation at the top does not jump to the bottom. | Yes |
| S22 | Hidden sidebar | 1120 × 720 | Hide and reopen leave the original thread and draft selected. |  |
| S23 | Archive empty state | 1020 × 680 | The empty archive explains that no chats are stored there. |  |
| S24 | Archive a parent with children | 1120 × 710 | The confirmation shows how many related chats will move. | Yes |
| E01 | Destinations loading | 1080 × 740 | A slow lookup keeps the draft editable and temporarily disables Start. |  |
| E02 | Destinations arrive | 1080 × 740 | Ready destinations replace loading in place with a different selected machine and no lost input. |  |
| E03 | No machines online | 390 × 760 | A clear reason and retry action replace unavailable destinations. Enter is safe. |  |
| E04 | Machine reconnects | 390 × 760 | Retry restores the choices and caret, leaving submission to the user. |  |
| E05 | No projects | 1080 × 750 | A fresh account can still start a chat without a project or workspace. |  |
| E06 | Failed send | 1100 × 720 | A failed attempt keeps the text and file with an explicit retry path. |  |
| E07 | Retry exactly once | 1120 × 735 | Retry creates one conversation with the original message and file. |  |
| E08 | Goal and tasks without Glance | 1170 × 765 | Two summaries divide the available width with one separator. |  |
| E09 | Only tasks | 980 × 705 | A single list uses the row without empty dividers. |  |
| E10 | Long checklist | 390 × 760 | A large count, a wrapped label, and the final task are readable and scrollable. |  |
| E11 | Empty list | 1080 × 740 | No tasks removes the task summary instead of displaying a misleading zero fraction. |  |
| E12 | Loading an existing chat | 1180 × 730 | The existing conversation stays legible while the next selection is pending. |  |
| E13 | Chat ready | 1180 × 730 | The selection, title and messages change together as loading ends. |  |
| E14 | Failed chat switch | 1180 × 730 | A recoverable error leaves the previous chat and its draft intact. |  |
| E15 | First conversation | 1080 × 710 | An empty sidebar offers a direct route into New chat. |  |
| E16 | Long message and a short phone keyboard area | 390 × 380 | A narrowed viewport still permits editing, opening a destination and sending. |  |
| E17 | Start from an empty account | 1100 × 740 | Starting the first conversation creates one row and focuses the reply. |  |
| E18 | Project with no prior chats | 1160 × 740 | Starting from a filtered empty view preselects that project. |  |
| E19 | Retry a failed chat switch | 1100 × 740 | Retry opens the requested thread and returning restores the old reply. |  |
| E20 | Cancel a family archive | 1180 × 740 | Dismiss the confirmation without hiding the parent or either child. |  |
| E21 | Restore a family | 1180 × 750 | Restoring a parent restores the same related threads, except for independently archived children. |  |
| E22 | Follow the end on resize | 390 × 700 | A reader already at the bottom still sees the newest answer after narrowing. |  |
| E23 | Edit a scrolled checklist | 390 × 760 | The close button and final item remain visible after a toggle. |  |
| E24 | Click outside a short-window panel | 568 × 320 | The first outside click dismisses details without stopping the run. |  |

## Inbox and combined flows

| ID | Additional check |
|---|---|
| I01 | Initial group order, folded sections, counts and unique rows |
| I02 | Approval preserves the draft and the same mounted conversation |
| I03 | Ask again, then decline without starting more work |
| I04 | Automatic finish on screen and off screen while drafting |
| I05 | Wait, resume, fail and retry |
| I06 | Shelf and unread changes preserve chronology |
| I07 | Cross-project bot history and restore |
| I08 | Project switch while editing |
| I09 | Ordinary reply, manual failure, retry and result |
| I10 | Undo while preserving selection and order |
| I11 | Blocking question and both choices fit a 320 px phone |
| I12 | A second blocking question fits above the keyboard after a touch response |
| I13 | Keyboard approval preserves a matching draft through failure and retry availability |
| I14 | Archive and restore move the pending question between the transcript and reply area |
| I15 | Optional input while work continues. A small row offers dark mode screenshots. The chat still accepts queued messages. |
| I16 | Ask about a command. The exact command stays above the editor until the user explicitly allows or denies it. |
| I17 | Compare described choices. Three layouts share a row on desktop. The recommendation leaves the choice to the user. |
| I18 | Return to a multi-select answer. Switching chats and going back one question preserves both selections and the draft. |
| I19 | Review the recovery plan. Desktop shows the full three-step plan with the latest exchange still visible. |
| I20 | Minimize a request. Escape moves focus to Review. Reopening retains the draft and the same conversation. |
| I21 | Send two answers together. The two answers join the original conversation. An independent draft remains in the editor. |
| I22 | Choose a layout on a phone. The three options stack. Returning from the second question keeps the first choice. |
| I23 | Inspect a step on a small phone. Tapping a step reveals the details inside the plan while keeping approval actions visible. |
| I24 | Ask a question with the keyboard open. The command fits above the answer field. Focusing the field restores the toolbar and minimizes the request. |
| I25 | Answer in landscape. Touch controls remain reachable with a short viewport and the conversation still visible. |
| I26 | Retry a failed run. Retry resumes the same chat. A repeat failure brings back the compact error and Retry action. |

## Additional requests and recovery

The first image records the pending state. Each browser case then exercises its controls and checks the resulting state. The chat must keep a visible message and at least a quarter of the viewport. The permission case also checks the entire scope fits at 320 px.

| ID | Open example | Viewport | Interaction |
|---|---|---|---|
| I27 | [File change](http://127.0.0.1:61019/?composer=inbox&case=file) | 1270 × 810 | Review the path and both lines of the diff. Allow just this edit. |
| I28 | [Folders and network](http://127.0.0.1:61019/?composer=inbox&case=scope) | 320 × 568 | Inspect read, write and network access on a phone. Deny without starting work. |
| I29 | [Tool call](http://127.0.0.1:61019/?composer=inbox&case=tool) | 940 × 690 | Read the issue target and title. Allow the tool for this session. |
| I30 | [Scheduled checks](http://127.0.0.1:61019/?composer=inbox&case=proposal) | 1270 × 810 | Review the interval, limit and checks. Approve to start waiting. |
| I31 | [Manual confirmation](http://127.0.0.1:61019/?composer=inbox&case=manual) | 390 × 760 | Report that the event happened and resume the chat. |
| I32 | [Result arrived](http://127.0.0.1:61019/?composer=inbox&case=returned) | 320 × 568 | Defer the decision and verify the reminder in history. |
| I33 | [Blocked by another chat](http://127.0.0.1:61019/?composer=inbox&case=blocked) | 1270 × 810 | Open the child request, answer it and check the parent resumes. |
| I34 | [Retry unavailable](http://127.0.0.1:61019/?composer=inbox&case=failure) | 940 × 690 | Preserve queued messages when dismissing a failed build. |
| I35 | [Reply requested](http://127.0.0.1:61019/?composer=inbox&case=prose) | 390 × 760 | Focus the editor from a plain-text request and answer in the same chat. |
| I36 | [Two pending requests](http://127.0.0.1:61019/?composer=inbox&case=queued) | 1270 × 810 | Resolve the first question without resuming until the second is answered. |
| I37 | [Plugin form](http://127.0.0.1:61019/?composer=inbox&case=form) | 940 × 690 | Require a team selection. Keep the choice when minimizing and reopening. |
| I38 | [External step](http://127.0.0.1:61019/?composer=inbox&case=external) | 390 × 760 | Simulate sign-in without opening an account or leaving the page. |
| I39 | [Plugin unavailable](http://127.0.0.1:61019/?composer=inbox&case=unsupported) | 320 × 568 | Dismiss an unsupported request without granting access. |
| I40 | [Wait for confirmation](http://127.0.0.1:61019/?composer=inbox&case=report) | 940 × 690 | Approve the wait, then confirm the event when it arrives. |
| I41 | [Wait for an event](http://127.0.0.1:61019/?composer=inbox&case=watch-event) | 390 × 760 | Approve the wait and check the chat can resume. |
| I42 | [Shelf proposal](http://127.0.0.1:61019/?composer=inbox&case=shelve) | 1270 × 810 | Accept the move to Shelf and bring the chat back. |
| I43 | [End a wait](http://127.0.0.1:61019/?composer=inbox&case=stop-waiting) | 940 × 690 | Decline the proposal and keep the original wait. |
| I44 | [Loading request](http://127.0.0.1:61019/?composer=inbox&case=request-loading) | 1270 × 810 | Keep the draft while the command loads. Only allow a reviewed command. |
| I45 | [Submitting](http://127.0.0.1:61019/?composer=inbox&case=sending) | 390 × 760 | Confirm the receipt without sending a second answer. |
| I46 | [Answer not sent](http://127.0.0.1:61019/?composer=inbox&case=unsent) | 940 × 690 | Recover from disconnection and review the command again. |
| I47 | [Answer refused](http://127.0.0.1:61019/?composer=inbox&case=refused) | 390 × 760 | Reload the permission request before granting access. |
| I48 | [Revised request](http://127.0.0.1:61019/?composer=inbox&case=changed) | 1270 × 810 | Check that review shows the revised command and preserves the draft. |
| I49 | [Unknown receipt](http://127.0.0.1:61019/?composer=inbox&case=uncertain) | 320 × 568 | Check for an existing receipt before allowing another answer. |
| I50 | [Answered elsewhere](http://127.0.0.1:61019/?composer=inbox&case=answered) | 940 × 690 | Acknowledge another device’s answer and keep the local draft. |
| I51 | [Interrupted](http://127.0.0.1:61019/?composer=inbox&case=interrupted) | 390 × 760 | Dismiss the closed request without restarting the run. |
| I52 | [Read only](http://127.0.0.1:61019/?composer=inbox&case=readonly) | 1270 × 810 | Preserve the visible draft without enabling a response. |
