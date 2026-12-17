# Avatar

Show a person or a plugin.

| | |
| --- | --- |
| Family | Media |
| Modules | `avatar`, `plugin-icon` |
| App import | `import { Avatar, AvatarImage, AvatarFallback } from "@omnyo/shared-ui/avatar";` and `import { PluginBrandIcon, PluginCompactIconMask } from "@omnyo/shared-ui/plugin-icon";` |
| Plugin import | `import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";` and `import { PluginBrandIcon, PluginCompactIconMask } from "@/components/ui/plugin-icon";` Standalone plugins in this repository import `@omnyo/shared-ui/avatar` and `@omnyo/shared-ui/plugin-icon` like the app. A plugin built outside this repository installs [`avatar.json`](../../../packages/plugin-registry/r/avatar.json) (adds the `@radix-ui/react-avatar` dependency) and [`plugin-icon.json`](../../../packages/plugin-registry/r/plugin-icon.json) (pulls in `icon`). |
| Source | [`avatar.tsx`](../../../packages/shared-ui/src/components/ui/avatar.tsx), [`plugin-icon.tsx`](../../../packages/shared-ui/src/components/ui/plugin-icon.tsx) |
| Catalog | Components → Avatar (`components--avatar--overview`), example [`avatar.tsx`](../../../apps/app/.ladle/catalog/examples/avatar.tsx), page [`avatar.stories.tsx`](../../../apps/app/src/components/ui/avatar.stories.tsx) |
| Tests | No test of its own. [`icon-root.test.tsx`](../../../apps/app/src/components/ui/icon-root.test.tsx) checks that `PluginCompactIconMask` carries one `data-icon-root`. Call sites: [`PluginAuthorAvatar.test.tsx`](../../../apps/app/src/components/plugin/management/PluginAuthorAvatar.test.tsx) (Omnyo mark or GitHub picture), [`AccountContextMenu.test.tsx`](../../../apps/app/src/components/layout/AccountContextMenu.test.tsx) (`AccountAvatar` initials, dot and loaded image). |

## Use it for

- A person next to their name: an account, a commenter, an owner, a sharing list.
- A small round mark that falls back to initials, or to an icon for something that is not a person (a bot, an app).
- A plugin's icon, which may be a glyph name, an image, or an image tinted with the text colour: `PluginBrandIcon`.

## Use something else when

| You want | Use |
| --- | --- |
| A glyph from the interface | [Icon](icon.md) |
| A file, or its preview while it uploads | [Attachment chip](attachment-chip.md) |
| A count or a word | [Badge](badge.md) |
| A plugin's full-colour logo with a dark variant | the app's `PluginLogo` in `apps/app/src/components/plugin/management/plugin-ui.tsx` (app only, see [app parts](../app-parts.md)) |
| A plugin's icon looked up by plugin id in the app | the app's `PluginIcon` in `apps/app/src/components/plugin/PluginIcon.tsx`, which reads the plugin's branding and then draws `PluginCompactIconMask` or `Icon` |

## Exports

| Export | Module | Kind | Purpose |
| --- | --- | --- | --- |
| `Avatar` | `avatar` | component, `forwardRef` to `span` | The round frame. Radix `Avatar.Root`. |
| `AvatarImage` | `avatar` | component, `forwardRef` to `img` | The picture. Radix `Avatar.Image`; mounts only once the image has loaded. |
| `AvatarFallback` | `avatar` | component, `forwardRef` to `span` | Initials or an icon, shown until the image loads and when it fails. Radix `Avatar.Fallback`. |
| `PluginBrandIcon` | `plugin-icon` | component | A plugin's icon from its manifest fields, with fallbacks. |
| `PluginCompactIconMask` | `plugin-icon` | component | An image URL drawn as a mask in the text colour. |

## Props

### `Avatar`

Radix `@radix-ui/react-avatar` 1.2 `Root`. Every `span` attribute passes through, plus Radix `asChild`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `className` | `string` | none | Merged after `relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full`. Pass `size-*` to resize; it replaces `h-10 w-10`. |
| `asChild` | `boolean` | `false` | Radix: render the child element instead of a `span`. |
| `role`, `aria-label`, `aria-hidden` | native | none | Name or hide the whole avatar (see [Keyboard and screen readers](#keyboard-and-screen-readers)). |
| `ref` | `Ref<HTMLSpanElement>` | none | Forwarded. |

### `AvatarImage`

Radix `Image`. Every `img` attribute passes through (`src`, `alt`, `loading`, `referrerPolicy`, `crossOrigin`, …); `referrerPolicy` and `crossOrigin` also apply to the load check.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `src` | `string \| undefined` | none | The picture. With no `src` the fallback shows. |
| `alt` | `string` | none | `""` when the name is beside the avatar. |
| `onLoadingStatusChange` | `(status: "idle" \| "loading" \| "loaded" \| "error") => void` | none | Radix: reports the load. |
| `className` | `string` | none | Merged after `aspect-square h-full w-full`. |

### `AvatarFallback`

Radix `Fallback`. Every `span` attribute passes through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `delayMs` | `number` | none | Radix: wait this long before showing the fallback, so a fast image does not flash initials first. |
| `className` | `string` | none | Merged after `flex h-full w-full items-center justify-center rounded-full bg-muted`. Set the text size and colour here. |
| `children` | `ReactNode` | none | Initials (one or two letters) or an `Icon`. |

### `PluginBrandIcon`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `icon` | `string \| null` | required | A glyph name for `Icon`. `null` draws `Zap`. |
| `iconUrl` | `string \| null` | required | An image URL. |
| `iconTinted` | `boolean` | required | `true` draws `iconUrl` as a mask in the text colour. |
| `className` | `string` | none | Size and colour. Always pass a size: the three paths have different natural sizes. |

What it draws ([`plugin-icon.tsx`](../../../packages/shared-ui/src/components/ui/plugin-icon.tsx) lines 38–67):

| Input | Draws | Natural size |
| --- | --- | --- |
| `iconUrl` and `iconTinted` | `PluginCompactIconMask` | 16 px |
| No `iconUrl`, or the image failed to load | `<Icon name={icon ?? "Zap"} aria-hidden />` | 24 px |
| `iconUrl`, not tinted | `<img alt="" class="rounded-sm object-contain">`; on error it switches to the `Icon` | the image's own |

### `PluginCompactIconMask`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `url` | `string` | required | The image used as the mask. |
| `className` | `string` | none | Merged after `inline-block size-4 shrink-0`. |
| `style` | `CSSProperties` | none | Spread before the mask properties, so it cannot override them. |

It renders `span[aria-hidden="true"][data-icon-root][data-plugin-icon-asset={url}]` with `background-color: currentColor` and the URL as `mask-image` (`contain`, centred, no repeat). Because it carries `data-icon-root`, `Button` and other `[&_[data-icon-root]]` rules size it like an `Icon`.

## Variants and sizes

The avatar does not change on touch. The default is 40 px; pass a `size-*` class to fit the row, and a text size on the fallback.

| Size | px | Fallback text | Where (catalog and call sites) |
| --- | --- | --- | --- |
| `size-4` | 16 | `text-2xs` | The owner on a Tasks slip and an owner group header (`plugins/tasks/views/work/slip.tsx`, `group-header.tsx`) |
| `size-5` | 20 | `text-2xs` (10 px; 11 px on a phone) | A thread of comments (`ThreadCommentsPanel`, catalog), a plugin author byline (`PluginAuthorAvatar size="detail"`), the owner in Tasks detail (`plugins/tasks/views/work/detail.tsx`) |
| `size-6` | 24 | `text-2xs` | A list of people (catalog, `SharePopover`). `AccountAvatar` at its default `size="corner"` is also 24 px, with `text-[9.5px]` |
| `size-[26px]` | 26 | `text-[9.5px]` | The account button in the sidebar footer and header (`RailAccountButton`, from `SidebarFooterBar` and `SidebarHeaderActions`), a literal with no step |
| `size-7` | 28 | `text-xs` | A person in the Canvas share panel (`standalone-plugins/canvas/components/share.tsx`, `PersonAvatar`) |
| `size-8` | 32 | `text-[9.5px]` | The account avatar in the Settings header (`AccountAvatar size="header"`, `SettingsAccountHeader`) |
| default `h-10 w-10` | 40 | `text-xs` (12 px; 14 px on a phone) | A page (catalog), a plugin author page (`PluginAuthorAvatar size="page"`) |

| Part | Value |
| --- | --- |
| Shape | `rounded-full`, frame and fallback |
| Fallback fill | `bg-muted`. The account avatars (`AccountAvatar`, `RailAccountButton`) replace it with `bg-state-active text-foreground` |
| Fallback text | not set by the component; the catalog uses `font-medium text-muted-foreground`, `PluginAuthorAvatar` `font-semibold text-subtle-foreground` |
| Image | `aspect-square`, fills the frame; the frame clips it (`overflow-hidden`) |
| Edge | none. Call sites that sit on a busy fill add `border border-border` (`PluginAuthorAvatar`). |

Variants shown in the catalog: an image; no image, initials; an image that fails, initials; an `Icon` in the fallback for something that is not a person (`Icon name="Bot" className="size-5 text-muted-foreground"` in a 40 px avatar).

## States

| State | Looks like | Driven by |
| --- | --- | --- |
| No `AvatarImage` child | Fallback | Radix load status stays `idle` |
| No `src` | Fallback | Radix load status `error` |
| Loading | Fallback (after `delayMs` when given); the image is not mounted yet | Radix status `loading` |
| Loaded | Image in the same circle; the layout does not move | status `loaded` |
| Failed | Fallback | status `error` |
| Hover, pressed, focus, selected, disabled | None of its own. A clickable avatar sits inside a button that draws those states (`RailAccountButton`: a 36 px round `button` with `hover:bg-state-hover` and `FOCUS_RING_CLASS`) | the parent |
| Forced colours | The fill is repainted; initials keep the system text colour | — |

`PluginBrandIcon` remembers the URL that failed and draws the glyph until `iconUrl` changes.

## Keyboard and screen readers

Neither component is focusable or has keys. A screen reader reads the image `alt`, or the fallback text when there is no image. Name the whole avatar so it says the same either way.

| The avatar is | Do this |
| --- | --- |
| Next to the person's name | `aria-hidden="true"` on `Avatar` and `alt=""` on `AvatarImage`, so the name is read once. |
| On its own | `role="img"` and `aria-label` with the name on `Avatar`; `alt=""` on the image and `aria-hidden` on the fallback (as `PluginAuthorAvatar` does). |
| A plugin icon | `PluginBrandIcon` and `PluginCompactIconMask` are always hidden from screen readers. Put the plugin's name in text beside them. |

## Touch and phones

No change in size. Only the fallback's text tokens grow on a phone (`text-2xs` 10 → 11 px, `text-xs` 12 → 14 px).

## Rules

- Do always give an `AvatarFallback`. It shows while the image loads, and when there is none or it fails.
- Do put at most one `AvatarImage` in an `Avatar`. Radix shares one load status per root and warns when it counts more than one image.
- Do put initials (one or two letters) or an `Icon` in the fallback; nothing longer.
- Do pass `size-*` on `Avatar`, and a token text size on the fallback (`text-2xs` up to 24 px, `text-xs` at 40 px).
- Do always pass a size class to `PluginBrandIcon`.
- Don't build a round `img` with an initials `span` beside it. That is this component.
- Don't put a status dot inside the frame: it clips (`overflow-hidden`). Wrap the avatar in a `relative` span and place the dot beside it, as `AccountAvatar` does.
- `className` may set size, an edge (`border border-border`), and a filter for a state (`grayscale`, as `AccountAvatar` does while disconnected). It may not change the shape.

## Tokens it uses

| Token | Utility | Use |
| --- | --- | --- |
| `--muted` | `bg-muted` | Fallback fill |
| `--muted-foreground` | `text-muted-foreground` | Initials and icon (set by you) |
| `--text-2xs`, `--text-xs` | `text-2xs`, `text-xs` | Initials (set by you) |
| `--radius-sm` | `rounded-sm` | `PluginBrandIcon` image corners (4 px) |
| `--state-active`, `--foreground` | `bg-state-active`, `text-foreground` | Fallback of the account avatars (set by the call site) |
| `--border` | `border border-border` | Edge on a busy fill (set by the call site, `PluginAuthorAvatar`) |

## Hand-written versions to replace

Family: `avatars` (new slug). Playbook: [migration/avatars.md](../migration/avatars.md).

How to recognise one: an `img` with `rounded-full` (or `rounded-md`) and a fixed `size-*`, next to a `span` that shows `.slice(0, 1).toUpperCase()` of a name, often with an `onError` state.

| Site | Symbol | Note |
| --- | --- | --- |
| `plugins/omnyo-account/app.tsx:166` | `Avatar` (local) | 40 px image or initial with its own `onError`. Same name as the shared export. |
| `apps/app/src/components/settings/TeamSettingsPage.tsx:112` | `MemberAvatar` | 24 px image or initial with `border-border`. |
| `plugins/tasks/views/activity/task-activity.tsx:128` | `UserAvatar` | 22 px initial on `bg-attention` with an outline. |
| `standalone-plugins/workspace-github/components/glyphs.tsx:161` | `Avatar` (local) | 16 px GitHub picture, or a `Bot` icon for apps and bots. |
| `plugins/team-chat/app/ChannelTimeline.tsx:89` | `ProfileAvatar` | Square (`rounded-md`, `rounded-lg`), tinted initials from `avatarTintStyle`. Used by `ThreadsView`, `ChatSidebar`, `SearchModal`. |
| `plugins/team-chat/app.tsx:596` | channel member stack | 16 px squares, image or tinted initial, `-space-x-1` stack. |

Already on `Avatar` but reading the name twice: `SharePopover.tsx:730` and `:890` and `ThreadCommentsPanel.tsx:320` (all in `apps/app/src/components/sharing/`) pass `alt={display.name}` with the name printed beside it. Change them to `alt=""` and add `aria-hidden="true"` on `Avatar`. The owner avatar in `plugins/tasks/views/work/detail.tsx:243` passes no `alt`; give it `alt=""` (its button already has an `aria-label`).

Leave alone: `UpdatesSettingsSection` `ProviderAvatar` (a button that shows a provider glyph, not a person), the account-usage `UsageAvatarRing` (a meter drawn around the avatar), the chat-topics coworker glyph with a presence dot (an `Icon`), and `AccountAvatar` and `RailAccountButton`, which already use `Avatar` (their fallback text is `text-[9.5px] font-[650]` and the rail frame `size-[26px]`, literals with no token; see [Type](../foundations/type.md)).

## Example

```tsx
import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";

export function Commenter({ name, avatarUrl }: { name: string; avatarUrl?: string }) {
  return (
    <div className="flex items-center gap-2">
      <Avatar className="size-6" aria-hidden="true">
        <AvatarImage src={avatarUrl} alt="" />
        <AvatarFallback className="text-2xs font-medium text-muted-foreground">
          {name.slice(0, 1).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <span className="text-sm">{name}</span>
    </div>
  );
}
```

## Open questions

- **Owner:** Team Chat draws square avatars with a tint per person (`avatarTintStyle`, `plugins/team-chat/app/depth.ts:31`), while `Avatar` is always round with no tint (`avatar.tsx`). Add a square tinted variant, or move Team Chat to round? **Until decided:** leave `ProfileAvatar`, the channel member stack and the group DM emblem as they are, as [migration/avatars.md](../migration/avatars.md) says.
- There are two initials helpers, `authorInitials` (`apps/app/src/lib/initials.ts:1`) and `personInitials` (`plugins/tasks/views/work/people.ts:4`), both up to two letters, and no shared one next to `Avatar`; the catalog example takes the first letter only. **Until decided:** keep the initials code the file already uses when you move it onto `Avatar`; in new code use `authorInitials` in the app and the catalog's `name.slice(0, 1).toUpperCase()` in a plugin.
- The non-tinted `PluginBrandIcon` path draws a bare `img` with no `data-icon-root` (`plugin-icon.tsx:59-65`), so Button's `[&_[data-icon-root]]:size-4` (`button.tsx:10`) does not reach it, while the mask and glyph paths are sized. **Until decided:** always pass a `size-*` class to `PluginBrandIcon`, also inside a `Button`.
