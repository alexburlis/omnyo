import React from "react";
import { JSDOM } from "jsdom";

const { window } = new JSDOM("<!DOCTYPE html><body></body>", {
  pretendToBeVisual: true,
  url: "http://localhost/",
});

for (const name of [
  "window",
  "document",
  "Element",
  "DOMRect",
  "HTMLElement",
  "HTMLInputElement",
  "Node",
  "NodeFilter",
  "MutationObserver",
  "DocumentFragment",
  "CustomEvent",
  "Event",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const) {
  Object.defineProperty(globalThis, name, { value: window[name], configurable: true });
}

Object.assign(globalThis, { React });
