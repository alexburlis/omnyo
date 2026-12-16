/**
 * Shows a component in a state the reader is not causing. The catalog copies
 * the app's own rules for `:hover`, `:active`, `:focus-visible` and touch, and
 * points each copy at `data-force` instead, so a specimen can never drift from
 * what the app draws. `data-force` sits on a wrapper and holds its child;
 * `data-force-self` sits on the control itself.
 */

export type ForcedState = "hover" | "active" | "focus";

/** `touch` is any coarse pointer. `phone` adds the rules for narrow screens. */
export type ForcedInput = "touch" | "phone";

const STYLE_ID = "catalog-force-state";

const PSEUDO_STATES: readonly [RegExp, ForcedState][] = [
  [/(?<!\\):hover\b/g, "hover"],
  [/(?<!\\):active\b/g, "active"],
  [/(?<!\\):focus-visible\b/g, "focus"],
];

const COARSE_POINTER = /\(pointer: coarse\)|\(hover: none\)/;

const NARROW_VIEWPORT =
  /\(width < 48rem\)|\(max-width: 767px\)|not \(min-width: 48rem\)/;

type Copy = (rule: CSSRule, nested: boolean) => string;

export function installForcedStates(target: Document = document): void {
  const style = target.createElement("style");
  style.id = STYLE_ID;

  style.textContent = Array.from(target.styleSheets)
    .filter(
      (sheet) =>
        !(sheet.ownerNode instanceof Element) ||
        sheet.ownerNode.id !== STYLE_ID,
    )
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .flatMap((rule) => [copyPseudoState(rule), copyTouch(rule, false)])
    .filter((css) => css !== "")
    .join("\n");

  target.getElementById(STYLE_ID)?.remove();
  target.head.append(style);
}

function copyPseudoState(rule: CSSRule): string {
  if (!(rule instanceof CSSStyleRule)) return copyGroup(rule, copyPseudoState);

  const selectors = splitSelectorList(rule.selectorText).filter((selector) =>
    PSEUDO_STATES.some(([pattern]) => selector.search(pattern) >= 0),
  );

  if (selectors.length === 0) {
    const nested = copyChildren(rule, copyPseudoState);

    return nested === "" ? "" : `${rule.selectorText} { ${nested} }`;
  }

  return `${selectors.map(forceSelector).join(", ")} { ${bodyOf(rule)} }`;
}

function forceSelector(selector: string): string {
  return PSEUDO_STATES.reduce(
    (result, [pattern, state]) =>
      result.replace(
        pattern,
        `:is([data-force-self~="${state}"], [data-force~="${state}"] > *)`,
      ),
    selector,
  );
}

const copyTouch: Copy = (rule, nested) => {
  if (rule instanceof CSSStyleRule) {
    const inner = copyChildren(rule, (child) => copyTouch(child, true));

    return inner === "" ? "" : `${rule.selectorText} { ${inner} }`;
  }

  if (!(rule instanceof CSSMediaRule)) {
    return copyGroup(rule, (child) => copyTouch(child, nested));
  }

  const isNarrow = NARROW_VIEWPORT.test(rule.conditionText);

  if (!isNarrow && !COARSE_POINTER.test(rule.conditionText)) {
    return copyGroup(rule, (child) => copyTouch(child, nested));
  }

  const scope = `[data-force~="${isNarrow ? "phone" : "touch"}"]`;
  const body = withoutTouchConditions(rule);

  return nested
    ? `&:is(${scope} *) { ${body} }`
    : `${scope} { ${body.replace(/:root\b/g, "&")} }`;
};

/** A phone matches both conditions, so one inside the other always holds. */
function withoutTouchConditions(rule: CSSMediaRule): string {
  return Array.from(rule.cssRules)
    .map((child) =>
      child instanceof CSSMediaRule &&
      (COARSE_POINTER.test(child.conditionText) ||
        NARROW_VIEWPORT.test(child.conditionText))
        ? withoutTouchConditions(child)
        : child.cssText,
    )
    .join(" ");
}

function copyGroup(rule: CSSRule, copy: (rule: CSSRule) => string): string {
  if (!(rule instanceof CSSGroupingRule)) return "";
  const inner = copyChildren(rule, copy);

  if (inner === "") return "";

  return `${rule.cssText.slice(0, rule.cssText.indexOf("{"))} { ${inner} }`;
}

function copyChildren(
  rule: CSSGroupingRule | CSSStyleRule,
  copy: (rule: CSSRule) => string,
): string {
  return Array.from(rule.cssRules)
    .map(copy)
    .filter((css) => css !== "")
    .join(" ");
}

function bodyOf(rule: CSSStyleRule): string {
  return rule.cssText.slice(
    rule.cssText.indexOf("{", rule.selectorText.length) + 1,
    rule.cssText.lastIndexOf("}"),
  );
}

function splitSelectorList(list: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;

  for (let index = 0; index < list.length; index += 1) {
    const character = list[index];

    if (character === "\\") index += 1;
    else if (character === "(" || character === "[") depth += 1;
    else if (character === ")" || character === "]") depth -= 1;
    else if (character === "," && depth === 0) {
      selectors.push(list.slice(start, index).trim());
      start = index + 1;
    }
  }

  selectors.push(list.slice(start).trim());

  return selectors;
}
