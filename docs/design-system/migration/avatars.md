# Avatars

Local avatar components (a round `img` with an initials `span` beside it, its own `onError`, a `Bot` glyph for apps) move onto the shared avatar. Target: [Avatar](../components/avatar.md).

`Avatar` (Radix) shows the picture once it has loaded and the fallback before that, without one, or after it fails. It is round, 40 px by default, and takes a `size-*` class. Nine places already use it: `AccountAvatar`, `RailAccountButton`, `PluginAuthorAvatar`, `SharePopover`, `ThreadCommentsPanel`, Canvas `PersonAvatar`, and the Tasks slip, group header and detail owner.

Neighbouring families own the rest:

- A glyph on a tinted tile that is not a person or group: [Icon tiles](icon-tiles.md).
- A provider or plugin mark that is not an author: `ProviderIcon`, `PluginBrandIcon` ([Avatar](../components/avatar.md) documents `PluginBrandIcon`), not this family.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| Image or initial | `if (!avatarUrl \|\| failed) return <span …>{initial}</span>; return <img … className="size-10 rounded-full" onError={…} />` | [`plugins/omnyo-account/app.tsx:166`](../../../plugins/omnyo-account/app.tsx) (`Avatar`, 40 px, shadows the shared name), [`TeamSettingsPage.tsx:112`](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) (`MemberAvatar`, 24 px) |
| Initial only | A round `span` with one capital letter | [`plugins/tasks/views/activity/task-activity.tsx:128`](../../../plugins/tasks/views/activity/task-activity.tsx) (`UserAvatar`, 22 px on `bg-attention`) |
| Not a person | A round `span` with a `Bot` glyph or a provider mark, in the same slot as a person's avatar | [`plugins/tasks/views/activity/provider-logo.tsx:14`](../../../plugins/tasks/views/activity/provider-logo.tsx) (`CommentProviderAvatar`, 22 px), the bot branch of [`standalone-plugins/workspace-github/components/glyphs.tsx:161`](../../../standalone-plugins/workspace-github/components/glyphs.tsx) |
| Remote picture | An `img` built from a GitHub login | [`glyphs.tsx:161`](../../../standalone-plugins/workspace-github/components/glyphs.tsx) (`Avatar`, 16 px, `?size=40`; used in `inspector.tsx` and `workbench.tsx`) |
| Square tinted | `rounded-md`/`rounded-lg` frames with a colour per person from `avatarTintStyle` | [`plugins/team-chat/app/ChannelTimeline.tsx:89`](../../../plugins/team-chat/app/ChannelTimeline.tsx) (`ProfileAvatar`, 20 or 32 px), the channel member stack in [`plugins/team-chat/app.tsx:593`](../../../plugins/team-chat/app.tsx), the group DM emblem in [`ChatSidebar.tsx:770`](../../../plugins/team-chat/app/ChatSidebar.tsx) |

```tsx
// Image or initial — apps/app/src/components/settings/TeamSettingsPage.tsx:112
function MemberAvatar({ member }: { member: TeamMemberSummary }) {
  if (member.avatarUrl) {
    return <img src={member.avatarUrl} alt="" className="size-6 shrink-0 rounded-full border border-border object-cover" />;
  }
  const initial = (member.displayName || member.handle || "?").trim().slice(0, 1).toUpperCase();
  return (
    <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-recessed text-xs font-medium text-foreground">
      {initial}
    </span>
  );
}
```

## Recipe

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*`, `standalone-plugins/*` | `import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";` (as Canvas `share.tsx` does) |
| `plugins/*` (bundled) | `import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";` (as Tasks `slip.tsx` does) |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/avatar.json` (pulls in `@radix-ui/react-avatar`), then import from `@/components/ui/avatar` |

### Map the parts

| Hand-written | `Avatar` |
| --- | --- |
| `size-10` (or none) | Nothing; 40 px is the default |
| `size-4`, `size-5`, `size-6`, `size-7`, `size-8` | The same class on `Avatar` |
| `size-[22px]` (Tasks activity) | `size-[22px]` on `Avatar` until the timeline rail is resized; see Open questions |
| `rounded-full` | Nothing |
| `<img src alt="" onError={() => setFailed(true)}>` and the `failed` state | `<AvatarImage src={url ?? undefined} alt="" />`. Delete the state; Radix switches to the fallback on error. |
| The initials `span` | `<AvatarFallback className="text-2xs font-medium text-muted-foreground">` (24 px and below) or `text-xs` (40 px). The Omnyo account picture uses `text-sm font-semibold` at 40 px today; moving it to `text-xs` shrinks the letter, so say so in review. |
| `bg-surface-recessed` on the fallback | Nothing (`bg-muted`); keep the colour only where the site's fill must match a neighbour, and say so in review |
| `border border-border` on the frame | Keep on `Avatar` (allowed: an edge) |
| `outline outline-2 outline-background` (timeline rail cut-out) | Keep on `Avatar` |
| A `Bot` glyph or a `ProviderIcon` | Inside `AvatarFallback`, with no `AvatarImage` |
| `aria-hidden` on the span, `alt=""` on the image | `aria-hidden="true"` on `Avatar`, `alt=""` on `AvatarImage` when the name is printed beside it |
| `alt={login}` or `title={login}` with no visible name | `role="img"` and `aria-label={login}` on `Avatar`, `alt=""` on the image |

### Image or initial

```tsx
// After — apps/app/src/components/settings/TeamSettingsPage.tsx
function MemberAvatar({ member }: { member: TeamMemberSummary }) {
  const initial = (member.displayName || member.handle || "?").trim().slice(0, 1).toUpperCase();
  return (
    <Avatar className="size-6 border border-border" aria-hidden="true">
      <AvatarImage src={member.avatarUrl ?? undefined} alt="" className="object-cover" />
      <AvatarFallback className="text-2xs font-medium text-muted-foreground">{initial}</AvatarFallback>
    </Avatar>
  );
}
```

In `plugins/omnyo-account/app.tsx` and `standalone-plugins/workspace-github/components/glyphs.tsx` the local function is called `Avatar`. Rename it (`AccountPicture`, `GitHubAvatar`) and its callers (`inspector.tsx`, `workbench.tsx` import the GitHub one) before importing the shared one. Delete the Omnyo account `failed` state.

### Not a person

```tsx
// After — standalone-plugins/workspace-github/components/glyphs.tsx:161, bot branch
<Avatar className={cn("size-4", className)} role="img" aria-label={login.replace(/^app\//, "") || "GitHub app"}>
  <AvatarFallback className="bg-state-active text-muted-foreground" aria-hidden="true">
    <Icon name="Bot" aria-hidden="true" className="size-3" />
  </AvatarFallback>
</Avatar>

// After — plugins/tasks/views/activity/provider-logo.tsx:14
// Icon and ProviderIcon stay imported from "@omnyo/plugin-sdk/app" (experimental_Icon, experimental_ProviderIcon).
export function CommentProviderAvatar({ provider }: { provider: CommentProvider | null }) {
  const hasArtwork = provider?.logoUrl != null || provider?.icon != null;
  return (
    <Avatar
      role="img"
      aria-label={provider?.name ?? "Agent"}
      className={cn("z-[1] mt-px size-[22px]", hasArtwork ? "border border-border" : "outline outline-2 outline-background")}
    >
      <AvatarFallback aria-hidden="true" className={hasArtwork ? "bg-secondary text-foreground" : "bg-primary text-primary-foreground"}>
        {provider === null ? (
          <Icon name="Bot" className="size-3.5" aria-hidden="true" />
        ) : (
          <ProviderIcon providerKind="agent" provider={provider} fallback="Bot" className={hasArtwork ? "size-4" : "size-3.5"} />
        )}
      </AvatarFallback>
    </Avatar>
  );
}
```

The provider avatar has two looks today: an edged `bg-secondary` disc when the provider has a logo or glyph (`PROVIDER_AVATAR_CLASS`), and a filled `bg-primary` disc with a rail cut-out when it does not (`FALLBACK_AVATAR_CLASS`). Keep both. Delete `AVATAR_LAYOUT_CLASS`'s `flex shrink-0 items-center justify-center`, which `Avatar` and `AvatarFallback` already set. `cn` comes from `@/lib/utils`, as in `task-activity.tsx`.

The GitHub avatar sets both `alt={login}` and `title={login}` (`glyphs.tsx:181`), so where the login is printed beside it a screen reader hears the name twice. Let the renamed `GitHubAvatar` pass other props on to `Avatar`, and set them at each call site:

| Call sites | Name beside it? | Props |
| --- | --- | --- |
| `inspector.tsx` 670, 1028, 1337, 1416, 1437; `workbench.tsx:386` (search suggestion, label at 523) | Yes | `aria-hidden="true"` on `Avatar`, no `title` |
| `inspector.tsx` 860, 947, 1480; `workbench.tsx:1019` | No | `role="img"` and `aria-label={login}` on `Avatar`; keep `title={login}` for the hover name |

`Avatar` passes `title` to its `span`. The person branch becomes `<AvatarImage src={`https://github.com/${encodeURIComponent(login)}.png?size=40`} alt="" loading="lazy" />` with an empty `AvatarFallback` (the `bg-muted` disc it shows while loading today).

### Square tinted (Team Chat)

`Avatar` is round, and its rules forbid changing the shape through `className`. It has no tint per person. `ProfileAvatar` passes `alt={profile.displayName}` (`ChannelTimeline.tsx:105`) although the timeline prints the name beside it; when it moves, it takes `alt=""` and `aria-hidden="true"` on `Avatar` like every avatar beside a printed name. Do not move `ProfileAvatar`, the channel member stack or the group DM emblem until the open question below is answered. If the answer is a square variant: add `shape` (`"round" | "square"`) and a `tint` seed to `Avatar`, with its catalog specimens, first; then `ProfileAvatar` becomes a thin wrapper that passes `shape="square"` and `tint={profile.userId}`. If the answer is round: drop `avatarTintStyle` and use the recipe above.

### When `Avatar` is not enough

- A stack of avatars (`-space-x-1` with a `ring-1 ring-background` cut-out): keep the stack wrapper and put one `Avatar` per person in it, each with the ring class.
- A presence or status dot: wrap the avatar in a `relative` span and place the dot beside it (`AccountAvatar` does this); never inside the frame.
- A single initials helper: none exists next to `Avatar`. Keep the site's own first-letter code; see Open questions.

## Leave alone

| Site | Why |
| --- | --- |
| `UpdatesSettingsSection.tsx` · `ProviderAvatar` | Keep the 24 px round buttons stacked with `-ml-1.5` and a `ring-2 ring-card` gap. Each has a `ProviderIcon`, an activity ring, a failure dot and a `Tooltip`. The `provider-avatar-button` rule tracks this exception because [Icon buttons](icon-buttons.md) would lose the circular shape. |
| `plugins/account-usage/components/usage-avatar-ring.tsx` `UsageAvatarRing` | A meter drawn around an avatar. Excluded. |
| `AccountAvatar`, `RailAccountButton`, `PluginAuthorAvatar`, `PluginCardAuthorAvatar`, Canvas `PersonAvatar` (`share.tsx:112`), Tasks `slip.tsx`, `group-header.tsx`, `detail.tsx` | Already on `Avatar`. Excluded or not matched. `RailAccountButton`'s own `button` (`RailAccountButton.tsx:74`) is the `PopoverTrigger` around that `Avatar`: a 36 px round footer control (`h-9 min-w-9 rounded-full`) with a status-dot mask, whose name shows only in a wide footer. `Button` has no round or avatar size, so it stays (listed by hand). |
| Chat Topics `.ct-coworker-avatar` (`app.css:2307`, used at `components/project-items.tsx:389`) | A 26 px tinted tile with a coworker glyph (an `Icon`) and a `.ct-presence-dot`, not a picture of a person. Rule `not-a-person-css`. |
| Sentry `.sentry-project-icon` (`style.css:249`, used at `view.tsx:478` and `:493`) | A 23 px tile with a project's first letter or a ◫ glyph: project letters, not people. Rule `not-a-person-css`. |
| `plugins/team-chat/server/slack/*` names with `Avatar` | Server code that caches pictures. Not matched (`.ts` only, no component). |

## Check your work

- Run the tests near what you changed through the build queue:
  - `node scripts/build-queue.mjs --label avatars -- pnpm --filter @omnyo/app exec vitest run src/components/settings/TeamSettingsPage.test.tsx`
  - `node scripts/build-queue.mjs --label avatars -- pnpm --filter omnyo-plugin-omnyo-account exec vitest run app.test.tsx`
  - `node scripts/build-queue.mjs --label avatars -- pnpm --filter omnyo-plugin-tasks exec vitest run views/activity/provider-logo.test.tsx views/activity/task-activity.test.tsx`
  - `omnyo-plugin-workspace-github` and, once Team Chat moves, `omnyo-plugin-team-chat` (`test/app.test.tsx`, `test/redesign-ui.test.tsx`) the same way.
- Radix mounts `AvatarImage` only after the image loads, and jsdom never loads images. A test that found `img` with the avatar URL now sees the fallback; assert on the fallback text, or on the `src` passed through a mocked load.
- Catalog: Components → Avatar (`components--avatar--overview`). Compare image, initials, failed image and icon fallback at your size.
- Light and dark: the fallback fill changes from `bg-surface-recessed` to `bg-muted` in most moves; check initials keep contrast.
- Coarse pointer and phone width: the frame does not grow; `text-2xs` initials grow from 10 to 11 px and `text-xs` from 12 to 14 px.
- Forced colours: the fill is repainted and initials take the system text colour; the `border border-border` edge stays.
- Screen readers: an avatar beside a printed name is silent; a lone avatar reads its name once.

## Inventory

```inventory
{
  "rules": [
    {"id": "provider-avatar-button", "tag": "button", "pattern": "data-provider-avatar=", "paths": ["apps/app/src/components/settings/UpdatesSettingsSection.tsx"], "leave": true, "note": "Keep the overlapping 24 px circles in `ProviderAvatar` with their provider glyph, spinner ring and failure dot. `Avatar` represents a person. The rounded corners on `Button` would break the circular stack and spinner."},
    {"id": "portrait-image", "tag": "img", "pattern": "avatarUrl|github\\.com/\\$\\{encodeURIComponent\\(login\\)", "paths": ["apps/app/src/components/settings/TeamSettingsPage.tsx", "plugins/omnyo-account/app.tsx", "standalone-plugins/workspace-github/components/glyphs.tsx"], "note": "Move the image with its local wrapper using the matching recipe above. Keep the fallback and accessible name."},
    {"id": "team-portrait", "tag": "img", "pattern": "avatarUrl", "paths": ["plugins/team-chat/app.tsx", "plugins/team-chat/app/ChannelTimeline.tsx"], "note": "Team Chat's square tinted pictures wait for the shape decision below."},
    {"id": "content-preview", "tag": "img", "pattern": "fast\\?\\.|src=\\{(?:src\\}|screenshot\\}|previewUrl\\}|state\\.previewSrc|resizeSnapshotUrl|fastPreview\\?|\\s*imageItem\\.|sources\\.preview|lastVisibleImageSrc|activePlaceholder|displaySrc|attachmentDownloadUrl|teamChatImageThumbUrl|node\\.src|thumbUrl|attachment\\.downloadUrl|assetSrc|preview\\?\\.|state\\.autoCapture|item\\.previewUrl|state\\.lightboxImage|shot\\.url)|base64,\\$\\{(?:frame|frozen\\.image)\\.data\\}", "exclude": ["packages/shared-ui/", "packages/plugin-registry/", "re:/testing/"], "leave": true, "note": "Content, attachments and captured frames. Preserve alt text, image sources, loading, previews and zoom. The composer image tile is owned by [Attachments](attachments.md)."},
    {"id": "asset-image", "tag": "img", "pattern": "icon-192|src=\\{(?:logoUrl|source\\.icon|dataUrl|omnyo(?:Dark)?LogoUrl|icon\\.dataUrl|iconSrc|permission\\.app\\.iconDataUrl|computerUseIcon|customEmojiObj\\.imageUrl|ce\\.imageUrl|custom\\.imageUrl)|data-rail-tile-icon", "exclude": ["packages/shared-ui/", "packages/plugin-registry/", "re:/testing/"], "leave": true, "note": "These are application and project marks, pairing QR codes and custom emoji. Preserve the artwork and its text alternative."},
    {"id": "image-transfer", "pattern": "createElement\\(\"img\"\\)|<img\\b", "paths": ["apps/app/src/lib/message-clipboard.ts", "apps/app/src/lib/clipboard.ts", "standalone-plugins/report-bug/src/redacted-screenshot.ts"], "leave": true, "note": "Clipboard payloads, image decoding and screenshot clones need image bytes outside the app renderer."},
    {
      "id": "local-avatar",
      "pattern": "^\\s*(?:export\\s+)?(?:const\\s+\\w*Avatar\\s*=\\s*memo\\(function|function)\\s+\\w*Avatar\\s*[(<]",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/layout/AccountAvatar.tsx",
        "apps/app/src/components/plugin/management/PluginAuthorAvatar.tsx",
        "apps/app/src/components/plugin/management/PluginCard.tsx",
        "apps/app/src/components/settings/UpdatesSettingsSection.tsx",
        "plugins/account-usage/components/usage-avatar-ring.tsx",
        "standalone-plugins/canvas/components/share.tsx"
      ],
      "note": "A local component named `*Avatar` that draws its own picture or initial. `Avatar`, `AvatarImage`, `AvatarFallback`."
    },
    {
      "id": "not-a-person-css",
      "leave": true,
      "pattern": "^\\s*(?::where\\(\\.sentry-panel\\)\\s+)?\\.(?:ct-coworker-avatar|sentry-project-icon)\\s*\\{",
      "paths": ["standalone-plugins/chat-topics/app.css", "standalone-plugins/sentry/src/ui/style.css"],
      "fileTypes": ["css"],
      "note": "Leave: plugin tiles in an avatar's place that are not a person: Chat Topics' coworker glyph with a presence dot, and Sentry's project letter tile."
    }
  ],
  "sites": [
    { "file": "plugins/team-chat/app.tsx", "symbol": "channel member stack (593)", "note": "Three 16 px square tinted avatars in a `-space-x-1` stack. Waits on the square tinted question." },
    { "file": "plugins/team-chat/app/ChatSidebar.tsx", "symbol": "renderDmEmblem group branch (770)", "note": "A 20 px square with a `Users` glyph where single DMs show `ProfileAvatar`. An `Avatar` with an icon fallback, after the square tinted question." },
    { "file": "apps/app/src/components/sidebar/RailAccountButton.tsx", "symbol": "rail account trigger (74)", "leave": true, "note": "Leave: the round 36 px PopoverTrigger around an Avatar that is already shared, with a status-dot mask; Button has no round or avatar size.", "lines": [74] }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**11 matching lines in 7 files** (app 2 · plugins 7 · standalone plugins 2), plus 2 listed by hand.

### `portrait-image` — 3 elements in 3 files

Move the image with its local wrapper using the matching recipe above. Keep the fallback and accessible name.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | 115 |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | 185 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 179 |

### `team-portrait` — 2 elements in 2 files

Team Chat's square tinted pictures wait for the shape decision below.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 597 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 103 |

### `local-avatar` — 6 lines in 6 files

A local component named `*Avatar` that draws its own picture or initial. `Avatar`, `AvatarImage`, `AvatarFallback`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | 112 |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | 166 |
| [plugins/tasks/views/activity/provider-logo.tsx](../../../plugins/tasks/views/activity/provider-logo.tsx) | 14 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 128 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 89 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 161 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `channel member stack (593)` | Three 16 px square tinted avatars in a `-space-x-1` stack. Waits on the square tinted question. |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | `renderDmEmblem group branch (770)` | A 20 px square with a `Users` glyph where single DMs show `ProfileAvatar`. An `Avatar` with an icon fallback, after the square tinted question. |

## Left alone on purpose

53 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `provider-avatar-button` — 1 elements in 1 files

Keep the overlapping 24 px circles in `ProviderAvatar` with their provider glyph, spinner ring and failure dot. `Avatar` represents a person. The rounded corners on `Button` would break the circular stack and spinner.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 1216 |

### `content-preview` — 31 elements in 24 files

Content, attachments and captured frames. Preserve alt text, image sources, loading, previews and zoom. The composer image tile is owned by [Attachments](attachments.md).

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/GitDiffCardBody.tsx](../../../apps/app/src/components/git-diff/GitDiffCardBody.tsx) | 807 |
| [apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx](../../../apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx) | 243 |
| [apps/app/src/components/plugin/PluginImagePreview.tsx](../../../apps/app/src/components/plugin/PluginImagePreview.tsx) | 35 |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 158 |
| [apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx](../../../apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx) | 225, 272 |
| [apps/app/src/components/secondary-panel/BrowserTabContent.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) | 1105 |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | 1306 |
| [apps/app/src/components/sidebar/ProjectFace.tsx](../../../apps/app/src/components/sidebar/ProjectFace.tsx) | 170, 210 |
| [apps/app/src/components/thread/timeline/ConversationAttachments.tsx](../../../apps/app/src/components/thread/timeline/ConversationAttachments.tsx) | 258 |
| [apps/app/src/components/thread/timeline/TimelineRowDetails.tsx](../../../apps/app/src/components/thread/timeline/TimelineRowDetails.tsx) | 138 |
| [apps/app/src/components/ui/image-lightbox.tsx](../../../apps/app/src/components/ui/image-lightbox.tsx) | 247 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1466 |
| [apps/app/src/components/ui/zoomable-image.tsx](../../../apps/app/src/components/ui/zoomable-image.tsx) | 256, 274 |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | 226 |
| [plugins/browser-automation/visual-controls.tsx](../../../plugins/browser-automation/visual-controls.tsx) | 289 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 199 |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | 154, 330 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 655 |
| [plugins/team-chat/app/ChatMarkdown.tsx](../../../plugins/team-chat/app/ChatMarkdown.tsx) | 379 |
| [plugins/team-chat/app/LightboxImage.tsx](../../../plugins/team-chat/app/LightboxImage.tsx) | 35, 42 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 638 |
| [standalone-plugins/canvas/components/media.tsx](../../../standalone-plugins/canvas/components/media.tsx) | 168 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 856, 938, 1103 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 493 |

### `asset-image` — 16 elements in 11 files

These are application and project marks, pairing QR codes and custom emoji. Preserve the artwork and its text alternative.

| File | Lines |
| --- | --- |
| [apps/app/src/components/permissions/MacosAppDragTile.tsx](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx) | 84 |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | 181 |
| [apps/app/src/components/settings/BrowserSourceIcon.tsx](../../../apps/app/src/components/settings/BrowserSourceIcon.tsx) | 14 |
| [apps/app/src/components/settings/MobileAppSection.tsx](../../../apps/app/src/components/settings/MobileAppSection.tsx) | 73 |
| [apps/app/src/components/sidebar/ProjectFace.tsx](../../../apps/app/src/components/sidebar/ProjectFace.tsx) | 170, 210 |
| [apps/app/src/components/ui/omnyo-logo.tsx](../../../apps/app/src/components/ui/omnyo-logo.tsx) | 8, 14 |
| [apps/app/src/components/workspace-open-target/WorkspaceOpenTargetIcon.tsx](../../../apps/app/src/components/workspace-open-target/WorkspaceOpenTargetIcon.tsx) | 90, 104 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 320 |
| [plugins/provider-codex/app.tsx](../../../plugins/provider-codex/app.tsx) | 109, 119 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 754, 981 |
| [plugins/team-chat/app/ChatMarkdown.tsx](../../../plugins/team-chat/app/ChatMarkdown.tsx) | 424 |

### `image-transfer` — 3 lines in 3 files

Clipboard payloads, image decoding and screenshot clones need image bytes outside the app renderer.

| File | Lines |
| --- | --- |
| [apps/app/src/lib/clipboard.ts](../../../apps/app/src/lib/clipboard.ts) | 22 |
| [apps/app/src/lib/message-clipboard.ts](../../../apps/app/src/lib/message-clipboard.ts) | 19 |
| [standalone-plugins/report-bug/src/redacted-screenshot.ts](../../../standalone-plugins/report-bug/src/redacted-screenshot.ts) | 396 |

### `not-a-person-css` — 2 lines in 2 files

Leave: plugin tiles in an avatar's place that are not a person: Chat Topics' coworker glyph with a presence dot, and Sentry's project letter tile.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2307 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 249 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/sidebar/RailAccountButton.tsx](../../../apps/app/src/components/sidebar/RailAccountButton.tsx) | `rail account trigger (74)`, lines 74 | Leave: the round 36 px PopoverTrigger around an Avatar that is already shared, with a status-dot mask; Button has no round or avatar size. |

<!-- inventory:end -->

## Open questions

- **Owner:** Team Chat draws square avatars with a tint per person (`avatarTintStyle`, `plugins/team-chat/app/depth.ts:31`; `ProfileAvatar`, `ChannelTimeline.tsx:89`), but `Avatar` is round (`packages/shared-ui/src/components/ui/avatar.tsx:13`), has no tint, and its rules forbid a shape change through `className`. Add a square tinted variant, or move Team Chat to round? **Until decided:** leave `ProfileAvatar`, the channel member stack and the group DM emblem as they are.
- Two initials helpers exist (`authorInitials`, `apps/app/src/lib/initials.ts:1`; `personInitials`, `plugins/tasks/views/work/people.ts:4`), and no shared one sits next to `Avatar`. **Until decided:** keep each site's own initial code (every local avatar here takes the first letter only) and pass its result to `AvatarFallback`.
- The Tasks activity rail sizes both of its avatars at 22 px (`task-activity.tsx:134`, `provider-logo.tsx:8`), between the 20 and 24 px steps [Avatar](../components/avatar.md) lists. **Until decided:** put `size-[22px]` on `Avatar`, so the rail does not move.
