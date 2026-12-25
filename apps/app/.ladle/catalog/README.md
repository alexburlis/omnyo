# The component catalog

The catalog shows every shared component, the tokens they use and a few finished
patterns. Open it with `pnpm --filter @omnyo/app storybook` and start at **Start
here**.

## Try a design change

Open **Start here → Playground** or run `pnpm design:play` for the
[standalone playground](http://127.0.0.1:61019/). The [playground guide](../../../../docs/design-system/README.md#design-playground)
covers the glass finish, notification toasts, icon navigation, phone previews,
shareable links and agent handoff. The
**Sandbox** story is the preview frame. It keeps portaled menus, application
tokens and viewport queries inside the sample.

## Find something

1. Search **Start here** for what you want to do, not for a component name.
2. Open the page. Copy its example, and switch **Imports** to Plugin if you are
   writing one.
3. If a pattern already does most of the job, copy the pattern instead.

Older code does not use the library everywhere yet.
[The migration guide](../../../../docs/design-system/migration/README.md) lists
each family, the component to use, a recipe and every place left. Every
component and token also has a reference page in
[`docs/design-system`](../../../../docs/design-system/README.md).

## Add or change a page

`manifest.ts` is the index. A shared component needs an entry in `CATALOG`, or a
reason in `CATALOG_EXCLUSIONS`. `catalog-manifest.test.ts` fails when it has neither, or
when an entry names a story that does not exist.

Each page is the `Overview` export of one story file:

- Components: `apps/app/src/components/ui/<name>.stories.tsx`, named after the
  main module, so Navigation strip is `nav-strip.stories.tsx`
- Patterns: `apps/app/.ladle/catalog/<id>.stories.tsx`
- Foundations: one export each in `apps/app/src/components/ui/theme.stories.tsx`

The copyable example is its own file, `examples/<id>.tsx`. The page imports it
twice, once to run it and once as `?raw` to print it, so the printed code is the
code that ran. Keep an example to one exported component, about 60 lines at most (130 for a
pattern, which combines several parts and their loading and error states), with
only `@omnyo/shared-ui` and `react` imports. No fixtures, no catalog helpers and
no type casts in it: a reader pastes it as it is.

`button.stories.tsx` is the model for a control and `popover.stories.tsx` for an
overlay. Use these parts, in this order, and leave out any that would be empty:

| Part         | Holds                                                              |
| ------------ | ------------------------------------------------------------------ |
| `Guide`      | When to use it, and what to use instead, by page title             |
| `Example`    | The example and its code                                           |
| Variants     | Each one with the situation it is for                              |
| States       | Rest, hover, pressed, focus, selected, disabled, busy, error, open |
| Sizes        | Mouse and touch sizes, when they differ                            |
| Long content | A long label and an overflowing list                               |
| Keyboard     | Every key that does something                                      |

`Stage` draws its children in light and dark, on the device chosen at the top of
the page. `Force` holds a child in hover, pressed or focus by reusing the
component's own CSS, so never restyle a specimen to fake a state. It reaches its
direct child; give it a `target` selector when the control sits deeper. Show anything
that opens in a portal with `Frames`, which loads another story in its own
window: export that story from the same file and wrap it in `FrameBody`.

Use believable content: file names, branches, chats, machines. Nothing on a page
may call a server.

Restart the catalog after you add a story file or a new export. Edits to a story
that is already listed appear at once.
