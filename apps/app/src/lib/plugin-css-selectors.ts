function splitSelectors(value: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];

    if (char === "\\") {
      index += 1;
      continue;
    }

    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }

    if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) {
      selectors.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }

  selectors.push(value.slice(start).trim());

  return selectors;
}

function functionEnd(value: string): number {
  let depth = 0;
  let quote: string | null = null;

  for (let index = value.indexOf("("); index < value.length; index += 1) {
    const char = value[index];

    if (char === "\\") {
      index += 1;
      continue;
    }

    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }

    if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")" && --depth === 0) return index;
  }

  return -1;
}

function unwrapScopedPair(selector: string, scope: string): string[] {
  if (!selector.startsWith(`:is(${scope} `)) return [selector];
  const end = functionEnd(selector);

  if (end < 0) return [selector];
  const pair = splitSelectors(selector.slice(4, end));
  const [descendant, self] = pair;

  if (
    pair.length !== 2 ||
    descendant === undefined ||
    self === undefined ||
    !descendant.startsWith(`${scope} `) ||
    !self.startsWith(scope) ||
    descendant.includes("::") ||
    self.includes("::") ||
    descendant.slice(scope.length + 1) !== self.slice(scope.length)
  )
    return [selector];

  const suffix = selector.slice(end + 1);

  return [`${descendant}${suffix}`, `${self}${suffix}`];
}

function unwrapScopedWhere(
  selector: string,
  scope: string,
  attributed: string,
  preview: string,
): string[] {
  if (!selector.startsWith(`:where(${scope}`)) return [selector];
  const end = functionEnd(selector);

  if (end < 0) return [selector];
  const inner = selector.slice(7, end);
  const suffix = selector.slice(end + 1);

  if (inner.startsWith(`${scope} `)) {
    const rest = inner.slice(scope.length + 1).trim();

    if (rest.length === 0 || rest.includes(scope)) return [selector];

    return [
      `:where(${attributed}) :where(${rest})${suffix}`,
      `:where(${preview}) :where(${rest})${suffix}`,
    ];
  }

  if (inner.startsWith(scope)) {
    const rest = inner.slice(scope.length);

    if (
      rest.length === 0 ||
      rest.includes(scope) ||
      (!rest.startsWith(".") && !rest.startsWith(":") && !rest.startsWith("["))
    ) {
      return [selector];
    }

    return [
      `:where(${attributed}${rest})${suffix}`,
      `:where(${preview}${rest})${suffix}`,
    ];
  }

  return [selector];
}

function isStyleRule(rule: CSSRule): rule is CSSStyleRule {
  return rule.type === CSSRule.STYLE_RULE;
}

function hasChildRules(
  rule: CSSRule,
): rule is CSSRule & { cssRules: CSSRuleList } {
  return (
    "cssRules" in rule && rule.cssRules !== undefined && rule.cssRules !== null
  );
}

export function normalizePluginStylesheet(
  sheet: CSSStyleSheet,
  pluginId: string,
): number {
  const attributed = `[data-omnyo-plugin="${pluginId}"]`;
  const preview = "[data-omnyo-plugin-root]:not([data-omnyo-plugin])";
  const scope = `:where(${attributed}, ${preview})`;
  let normalized = 0;

  const visit = (rules: CSSRuleList): void => {
    for (const rule of rules) {
      const children = hasChildRules(rule) ? rule.cssRules : null;

      if (children !== null) visit(children);

      if (!isStyleRule(rule) || (children !== null && children.length > 0))
        continue;

      const originalSelectors = splitSelectors(rule.selectorText);

      const selectors = originalSelectors.flatMap((selector) =>
        unwrapScopedWhere(selector, scope, attributed, preview).flatMap(
          (whereArm) =>
            whereArm !== selector
              ? [whereArm]
              : unwrapScopedPair(whereArm, scope).flatMap((arm) =>
                  arm.startsWith(scope) && arm.split(scope).length === 2
                    ? [
                        arm.replace(scope, `:where(${attributed})`),
                        arm.replace(scope, `:where(${preview})`),
                      ]
                    : [arm],
                ),
        ),
      );

      if (selectors.length === originalSelectors.length) continue;
      const next = selectors.join(", ");

      if (next === rule.selectorText) continue;
      rule.selectorText = next;
      normalized += 1;
    }
  };

  visit(sheet.cssRules);

  return normalized;
}

type RuleParent = CSSStyleSheet | CSSGroupingRule;

function groupingPrelude(rule: CSSRule): string | null {
  if (rule instanceof CSSMediaRule) return `@media ${rule.media.mediaText}`;

  if (typeof CSSSupportsRule !== "undefined" && rule instanceof CSSSupportsRule)
    return `@supports ${rule.conditionText}`;

  if (
    typeof CSSLayerBlockRule !== "undefined" &&
    rule instanceof CSSLayerBlockRule
  )
    return `@layer ${rule.name}`;

  if (
    typeof CSSContainerRule !== "undefined" &&
    rule instanceof CSSContainerRule
  )
    return `@container ${rule.conditionText}`;

  return null;
}

function isLeafStyleRule(rule: CSSRule): rule is CSSStyleRule {
  return (
    isStyleRule(rule) && (!hasChildRules(rule) || rule.cssRules.length === 0)
  );
}

function visitLeafStyleRules(
  parent: RuleParent,
  chain: string,
  visit: (
    rule: CSSStyleRule,
    chain: string,
    parent: RuleParent,
    index: number,
  ) => void,
): void {
  const rules = parent.cssRules;

  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index];

    if (rule === undefined) continue;

    if (isLeafStyleRule(rule)) {
      visit(rule, chain, parent, index);
      continue;
    }

    if (!(rule instanceof CSSGroupingRule)) continue;
    const prelude = groupingPrelude(rule);

    if (prelude !== null)
      visitLeafStyleRules(rule, `${chain}${prelude}\u0000`, visit);
  }
}

interface HostSheetIndex {
  rules: ReadonlyMap<string, string | null>;
  themeProps: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
}

const hostRuleIndexes = new WeakMap<CSSStyleSheet, HostSheetIndex>();

function isRootThemeSelector(selectorText: string): boolean {
  const parts = splitSelectors(selectorText);

  return (
    parts.length > 0 &&
    parts.every((part) => part === ":root" || part === ":host")
  );
}

function parseCustomProps(
  style: CSSStyleDeclaration,
): Array<[string, string]> | null {
  const props: Array<[string, string]> = [];

  for (let i = 0; i < style.length; i += 1) {
    const name = style.item(i);

    if (!name.startsWith("--")) return null;
    props.push([name, style.getPropertyValue(name).trim()]);
  }

  return props.length > 0 ? props : null;
}

function hostRuleIndex(sheet: CSSStyleSheet): HostSheetIndex {
  const cached = hostRuleIndexes.get(sheet);

  if (cached !== undefined) return cached;
  const rules = new Map<string, string | null>();
  const themeProps = new Map<string, Map<string, string | null>>();

  try {
    visitLeafStyleRules(sheet, "", (rule, chain) => {
      const declarations = rule.style.cssText;

      for (const selector of splitSelectors(rule.selectorText)) {
        const key = `${chain}${selector}`;

        rules.set(
          key,
          rules.has(key) && rules.get(key) !== declarations
            ? null
            : declarations,
        );
      }

      if (
        chain.startsWith("@layer theme\u0000") &&
        isRootThemeSelector(rule.selectorText)
      ) {
        const props = parseCustomProps(rule.style);

        if (props !== null) {
          let map = themeProps.get(chain);

          if (!map) {
            map = new Map();
            themeProps.set(chain, map);
          }

          for (const [name, value] of props) {
            map.set(
              name,
              map.has(name) && map.get(name) !== value ? null : value,
            );
          }
        }
      }
    });
  } catch {
    return { rules, themeProps };
  }

  const index: HostSheetIndex = { rules, themeProps };
  hostRuleIndexes.set(sheet, index);

  return index;
}

function unscopedArm(
  arm: string,
  scopes: readonly string[],
  rawRoots: readonly string[],
): string | null {
  const scope = scopes.find((candidate) => arm.startsWith(candidate));

  if (scope !== undefined) {
    const rest = arm.slice(scope.length);
    const base = rest.startsWith(" ") ? rest.slice(1) : rest;

    return base.length === 0 ? null : base;
  }

  if (arm.startsWith(":where(")) {
    const end = functionEnd(arm);

    if (end > 7 && end === arm.length - 1) {
      const inner = arm.slice(7, end);
      const rawRoot = rawRoots.find((candidate) => inner.startsWith(candidate));

      if (rawRoot !== undefined) {
        const rest = inner.slice(rawRoot.length);

        if (
          rest.length > 0 &&
          (rest.startsWith(".") || rest.startsWith(":") || rest.startsWith("["))
        ) {
          return `:where(${rest})`;
        }
      }
    }
  }

  return null;
}

function isDuplicateLayerPropertyOrThemeRule(
  leaf: PluginLeafRule,
  indexes: readonly HostSheetIndex[],
): boolean {
  if (leaf.chain.startsWith("@layer properties\u0000")) {
    const declarations = leaf.rule.style.cssText;
    const selectors = splitSelectors(leaf.rule.selectorText);

    return (
      selectors.length > 0 &&
      selectors.every((selector) =>
        indexes.some(
          (host) => host.rules.get(`${leaf.chain}${selector}`) === declarations,
        ),
      )
    );
  }

  if (
    leaf.chain.startsWith("@layer theme\u0000") &&
    isRootThemeSelector(leaf.rule.selectorText)
  ) {
    const props = parseCustomProps(leaf.rule.style);

    if (props === null) return false;

    return props.every(([name, value]) =>
      indexes.some(
        (host) => host.themeProps.get(leaf.chain)?.get(name) === value,
      ),
    );
  }

  return false;
}

interface PluginLeafRule {
  rule: CSSStyleRule;
  chain: string;
  parent: RuleParent;
  index: number;
}

export function dropHostDuplicatePluginRules(
  sheet: CSSStyleSheet,
  pluginId: string,
  hostSheets: Iterable<CSSStyleSheet>,
): number {
  const indexes = [...hostSheets].map(hostRuleIndex);
  const attributed = `[data-omnyo-plugin="${pluginId}"]`;
  const preview = "[data-omnyo-plugin-root]:not([data-omnyo-plugin])";
  const rawRoots = [attributed, preview];
  const scopes = [`:where(${attributed})`, `:where(${preview})`];

  const leaves: PluginLeafRule[] = [];

  visitLeafStyleRules(sheet, "", (rule, chain, parent, index) => {
    leaves.push({ rule, chain, parent, index });
  });

  const keptBases = new Set<string>();
  const drops: PluginLeafRule[] = [];
  let droppedCount = 0;

  for (const leaf of leaves.reverse()) {
    if (isDuplicateLayerPropertyOrThemeRule(leaf, indexes)) {
      drops.push(leaf);
      droppedCount += 1;
      continue;
    }

    const arms = splitSelectors(leaf.rule.selectorText);
    const declarations = leaf.rule.style.cssText;

    const keptArms: string[] = [];
    const newBases: string[] = [];

    for (const arm of arms) {
      const base = unscopedArm(arm, scopes, rawRoots);

      if (
        base !== null &&
        !keptBases.has(base) &&
        indexes.some(
          (host) => host.rules.get(`${leaf.chain}${base}`) === declarations,
        )
      ) {
        continue;
      }

      keptArms.push(arm);
      newBases.push(base ?? arm);
    }

    if (keptArms.length === 0) {
      drops.push(leaf);
      droppedCount += 1;
      continue;
    }

    if (keptArms.length < arms.length) {
      leaf.rule.selectorText = keptArms.join(", ");
      droppedCount += arms.length - keptArms.length;
    }

    for (const base of newBases) keptBases.add(base);
  }

  for (const { parent, index } of drops.reverse()) parent.deleteRule(index);

  return droppedCount;
}
