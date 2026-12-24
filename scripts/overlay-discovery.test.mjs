import assert from "node:assert/strict";
import { test } from "node:test";

import {
  analyzeOverlays,
  layerClaims,
  overlaySites,
} from "./lib/overlay-layers.mjs";

test("tracks fixed layers when the position and z-index come from shared panel styles", () => {
  const sample =
    "function Panel() { return <><div className={cn(MODAL_OVERLAY_CLASS, className)} /><section className={CENTERED_PANEL_CLASS} /><aside className={PANEL_CLASS} /><header className={PANEL_HEADER_CLASS} /></> }";

  assert.deepEqual(overlaySites(sample), [
    "Panel positioned layer",
    "Panel positioned layer",
    "Panel positioned layer",
  ]);
});

test("finds overlay surfaces through shared, Radix and Vaul aliases", () => {
  const source = [
    'import { Popover as Shell, PopoverContent as Body } from "@omnyo/shared-ui";',
    'import * as Menu from "@radix-ui/react-dropdown-menu";',
    'import { Root as Hint, Content as HintBody } from "@radix-ui/react-tooltip";',
    'import { Drawer as Sheet } from "vaul";',
    "const { SubContent: Submenu } = Menu;",
    "const LocalContent = Sheet.Content;",
    "function Picker() {",
    "  return <Shell><PopoverTrigger /><Body /><Body /></Shell>;",
    "}",
    "function Actions() {",
    "  return <Menu.Root><Menu.Trigger /><Menu.Content><Submenu /></Menu.Content></Menu.Root>;",
    "}",
    "function Helpers() {",
    "  return <><Hint><HintBody /></Hint><Sheet.Root><LocalContent /></Sheet.Root></>;",
    "}",
    "function Detached() {",
    "  return <Popover><PopoverTrigger /></Popover>;",
    "}",
  ].join("\n");

  assert.deepEqual(overlaySites(source), [
    "Picker PopoverContent",
    "Picker PopoverContent",
    "Actions DropdownMenuContent",
    "Actions DropdownMenuSubContent",
    "Helpers TooltipContent",
    "Helpers DrawerContent",
    "Detached Popover",
  ]);
});

test("resolves portals and reports the nodes contributing each retained site", () => {
  const source = [
    'import { createPortal as mount } from "react-dom";',
    'import * as Tip from "@radix-ui/react-tooltip";',
    'import * as Host from "@radix-ui/react-portal";',
    "function Picker() {",
    "  return mount(<Tip.Root><Host.Root><Tip.Content /></Host.Root></Tip.Root>, document.body);",
    "}",
  ].join("\n");

  const nodes = [];

  const analysis = analyzeOverlays(source, "picker.tsx", (site, node) => {
    nodes.push([site, node.getText()]);
  });

  assert.deepEqual(analysis.sites, [
    "Picker createPortal",
    "Picker Portal",
    "Picker TooltipContent",
  ]);
  assert.equal(analysis.layers, layerClaims(source, "picker.tsx"));
  assert.equal(
    analysis.layers,
    "Picker createPortal@document.body, Picker Host.Root@body",
  );
  assert.deepEqual(nodes, [
    [
      "Picker createPortal",
      "mount(<Tip.Root><Host.Root><Tip.Content /></Host.Root></Tip.Root>, document.body)",
    ],
    ["Picker Portal", "<Host.Root>"],
    ["Picker TooltipContent", "<Tip.Content />"],
  ]);
});

test("finds browser top-layer, custom surfaces, native layers and plugin overlay slots", () => {
  const source = [
    'import { BrowserWindow as Window } from "electron";',
    "function launch() { new Window({ alwaysOnTop: true }); }",
    "function open() { el.showModal(); el.showPopover(); el.togglePopover(); }",
    "function Plugin() {",
    '  app.slots.experimental_appOverlay({ id: "panel", component: Panel });',
    "  app.composer.customize({ experimental_popups: [first, second] });",
    '  return <PluginSlotMount slotKind="composerPopup" />;',
    "}",
    "function Panel() {",
    '  el.setAttribute("data-omnyo-portaled-overlay", "");',
    "  return <>",
    '    <dialog /><div popover="auto" /><div role="dialog" />',
    '    <section aria-modal={active} /><div data-omnyo-native-occlusion="passive" />',
    "    <ResponsiveDrawerShell /><BlockingOverlay /><ComposerPopupHost />",
    "  </>;",
    "}",
  ].join("\n");

  assert.deepEqual(overlaySites(source), [
    "launch BrowserWindow",
    "open showModal",
    "open showPopover",
    "open togglePopover",
    "Plugin AppOverlaySlot",
    "Plugin ComposerPopupSlot",
    "Plugin ComposerPopupSlot",
    "Plugin ComposerPopupSlot",
    "Panel data-omnyo-portaled-overlay",
    "Panel dialog",
    "Panel popover",
    "Panel role=dialog",
    "Panel aria-modal",
    "Panel data-omnyo-native-occlusion",
    "Panel ResponsiveDrawerShell",
    "Panel BlockingOverlay",
    "Panel ComposerPopupHost",
  ]);
});

test("finds fixed overlay layers without treating ordinary stacking or triggers as sites", () => {
  const source = [
    'import { DialogContent, PopoverTrigger } from "@omnyo/shared-ui";',
    'const styles = { zIndex: APP_OVERLAY_LAYER.toast, popover: "#fff" };',
    "function Panel() {",
    '  Object.assign(pane.style, { position: "fixed", zIndex: 80 });',
    "  return <>",
    '    <PopoverTrigger /><button popoverTarget="info" commandFor="dialog" />',
    '    <label htmlFor="dialog">Dialog</label><div aria-modal={false} />',
    '    <header className="sticky z-90 bg-popover" />',
    '    <span className="absolute z-50 bg-popover" />',
    '    <div role="menu" /><div role="listbox" className="flex" />',
    '    <div role="tooltip" /><div role="listbox" className="absolute" />',
    '    <div role="menu" style={{position:"fixed"}} />',
    '    <section className="fixed inset-0 z-[70]" />',
    '    <aside style={{ position: "fixed", zIndex: APP_OVERLAY_LAYER.toast }} />',
    "  </>;",
    "}",
  ].join("\n");

  assert.deepEqual(overlaySites(source), [
    "Panel positioned layer",
    "Panel role=tooltip",
    "Panel role=listbox",
    "Panel role=menu",
    "Panel positioned layer",
    "Panel positioned layer",
  ]);
  assert.deepEqual(overlaySites("const text = '<div role=\"dialog\" />';"), []);
});

test("finds typed overlay markup and explicitly positioned CSS surfaces", () => {
  assert.deepEqual(
    overlaySites(
      "<!-- <dialog /> --><dialog><h2>Title</h2></dialog><div popover></div>" +
        '<button popovertarget="info">Open</button><main aria-modal="false"></main>' +
        "<span data-omnyo-portaled-overlay></span>",
      "index.html",
    ),
    ["module dialog", "module popover", "module data-omnyo-portaled-overlay"],
  );
  assert.deepEqual(
    overlaySites(
      ".popup-overlay { position: fixed; z-index: 99 }" +
        ".nav { position: sticky; z-index: 50 }" +
        ":root { --popover: white; --overlay-z-index: 75 }",
      "app.css",
    ),
    [".popup-overlay positioned layer"],
  );
});

test("masks script and style blocks including malformed end tags with attributes or whitespace", () => {
  assert.deepEqual(
    overlaySites(
      `<script type="text/html"><div class="fixed inset-0 z-50" popover=""></div></script\t\n bar>` +
        `<style>.panel { z-index: 99; }</style foo>` +
        `<div id="outer" popover=""></div>`,
      "page.html",
    ),
    ["module popover"],
  );
});

test("finds createElement consumers, DOM setters and bracket calls in non-JSX modules", () => {
  assert.deepEqual(
    overlaySites(
      `
    import {createElement as render} from "react";
    import {DialogContent as Panel} from "@omnyo/shared-ui/dialog";
    function launch(){render(Panel); render("section",{role:"dialog"}); document.createElement("dialog"); element["showModal"]()}
  `,
      "example.ts",
    ),
    [
      "launch DialogContent",
      "launch role=dialog",
      "launch dialog",
      "launch showModal",
    ],
  );
});
