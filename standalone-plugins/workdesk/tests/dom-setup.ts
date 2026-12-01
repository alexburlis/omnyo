import React from "react";
import { JSDOM } from "jsdom";

Object.assign(globalThis, { React });

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
});
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "NodeFilter",
  "MutationObserver",
  "CustomEvent",
  "Event",
  "DocumentFragment",
])
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: (dom.window as Record<string, unknown>)[name],
  });
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: dom.window.navigator,
});
Object.defineProperty(globalThis, "getComputedStyle", {
  configurable: true,
  value: dom.window.getComputedStyle,
});
dom.window.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent() {
    return true;
  },
  media: "",
  onchange: null,
});
Object.defineProperty(globalThis, "requestAnimationFrame", {
  configurable: true,
  value: (fn: () => void) => setTimeout(fn, 0),
});
Object.defineProperty(globalThis, "cancelAnimationFrame", {
  configurable: true,
  value: clearTimeout,
});
