import ts from "typescript";

const candidates =
  /Portal\b|@radix-ui\/react-portal|BrowserWindow|BaseWindow|BrowserView|WebContentsView|alwaysOnTop|showPopover|togglePopover|showModal|\b(?:popover(?:target)?|commandfor)\b|zIndex|z-index|\bz-\[?\d/iu;

const constructors = new Set([
  "BrowserWindow",
  "BaseWindow",
  "BrowserView",
  "WebContentsView",
]);

const overlayFamilies = new Map([
  ["alert-dialog", "AlertDialog"],
  ["context-menu", "ContextMenu"],
  ["dialog", "Dialog"],
  ["dropdown-menu", "DropdownMenu"],
  ["drawer", "Drawer"],
  ["hover-card", "HoverCard"],
  ["menu", "Menu"],
  ["menubar", "Menubar"],
  ["navigation-menu", "NavigationMenu"],
  ["popover", "Popover"],
  ["popper", "Popper"],
  ["select", "Select"],
  ["sheet", "Sheet"],
  ["tooltip", "Tooltip"],
]);

const overlayRoots = new Set(overlayFamilies.values());

const overlayParts = new Set(
  [...overlayRoots].flatMap((root) =>
    ["Content", "SubContent", "Portal"].map((part) => root + part),
  ),
);

const overlayComponents = new Set([
  "BlockingOverlay",
  "BottomSheetModal",
  "CommandDialog",
  "ComposerPopupHost",
  "DragOverlay",
  "HtmlContextMenuContent",
  "HtmlContextMenuSubContent",
  "Modal",
  "NativeContextMenuContent",
  "PersistentResponsiveDrawerShell",
  "PluginAppOverlays",
  "PluginComposerPopup",
  "PluginResponsiveDrawerShell",
  "ResponsiveDrawerShell",
  "Toaster",
]);

const overlayMarkers = new Set([
  "data-omnyo-portaled-overlay",
  "data-omnyo-native-occlusion",
  "data-overlay",
]);

const topLayerMethods = new Set(["showModal", "showPopover", "togglePopover"]);

const overlaySurface =
  /\b(?:backdrop|dialog|drawer|lightbox|modal|overlay|popover|scrim|toast|tooltip)\b/u;

const markupFile = /\.(?:html?|astro|svelte|vue)$/u;

const cssFile = /\.s?css$/u;

const compact = (node) => node.getText().replace(/\s+/gu, "");

function owner(node) {
  const names = [];

  for (let current = node; current; current = current.parent) {
    if (
      (ts.isFunctionLike(current) || ts.isVariableDeclaration(current)) &&
      current.name &&
      ts.isIdentifier(current.name) &&
      names[0] !== current.name.text
    )
      names.unshift(current.name.text);
  }

  return names.join(".") || "module";
}

function textClaims(source, record, css = false) {
  for (const match of source.matchAll(
    /\bz-\[?(\d+)\b|\bz-index\s*:\s*["']?(\d+)\b/gu,
  )) {
    const value = Number(match[1] ?? match[2]);

    if (value < 50) continue;

    if (css) {
      const prefix = source.slice(0, source.lastIndexOf("{", match.index));

      const selector = prefix.slice(
        Math.max(prefix.lastIndexOf("}"), prefix.lastIndexOf("{")) + 1,
      );

      record(selector.trim().replace(/\s+/gu, " ") + " z=" + value);
    } else record("z=" + value);
  }

  if (css) return;

  for (const [tag] of source.matchAll(/<[a-z][^>]*>/giu)) {
    for (const match of tag.matchAll(
      /\s(popover(?:target)?|commandfor)(?=[\s=/>])/giu,
    ))
      record(match[1].toLowerCase());
  }

  for (const match of source.matchAll(
    /\.(showModal|showPopover|togglePopover)\s*\(/gu,
  ))
    record(match[1]);
}

function isLayer(value) {
  return Number(value) >= 50 || /\bAPP_OVERLAY_LAYER\b/u.test(value ?? "");
}

function markupKind(tag, attributes) {
  if (tag === "dialog") return "dialog";

  if (attributes.has("popover")) return "popover";

  const modal = attributes.get("aria-modal");

  if (
    attributes.has("aria-modal") &&
    modal !== "false" &&
    modal !== "undefined"
  )
    return "aria-modal";

  const role = attributes.get("role");

  if (role === "dialog" || role === "alertdialog" || role === "tooltip")
    return "role=" + role;

  if (role === "menu" || role === "listbox") {
    const classes =
      attributes.get("class") ?? attributes.get("classname") ?? "";

    const style = attributes.get("style") ?? "";

    if (
      /\b(?:absolute|fixed)\b/u.test(classes) ||
      /\bposition\s*:\s*["']?(?:absolute|fixed)\b/u.test(style)
    )
      return "role=" + role;
  }

  for (const marker of overlayMarkers) {
    if (attributes.has(marker)) return marker;
  }

  return "";
}

function surfaceKind(tag, attributes) {
  return (
    markupKind(tag, attributes) ||
    (positionedLayer(
      attributes.get("classname") ?? attributes.get("class"),
      attributes.get("style"),
    )
      ? "positioned layer"
      : "")
  );
}

function componentOverlay(name) {
  return (
    overlayRoots.has(name) ||
    overlayParts.has(name) ||
    overlayComponents.has(name) ||
    name?.endsWith("Portal")
  );
}

function positionedLayer(className = "", style = "", hint = className) {
  if (
    /\b(?:MODAL_OVERLAY_CLASS|CENTERED_PANEL_CLASS|PANEL_CLASS)\b/u.test(
      className,
    )
  )
    return true;

  const high = [...className.matchAll(/\bz-\[?(\d+)\b/gu)].some((match) =>
    isLayer(match[1]),
  );

  const layer = style.match(/\bz-?[Ii]ndex\s*:\s*["']?([\w.]+)/u)?.[1];

  if (!high && !isLayer(layer)) return false;

  const position = style.match(/\bposition\s*:\s*["']?(\w+)/u)?.[1];

  if (
    position === "fixed" ||
    /(?:^|[\s:'"\x60])fixed(?=[\s'"\x60]|$)/u.test(className)
  )
    return true;

  const absolute =
    position === "absolute" ||
    /(?:^|[\s:'"\x60])absolute(?=[\s'"\x60]|$)/u.test(className);

  return (
    absolute &&
    overlaySurface.test(hint.replace(/\b(?:bg|text|border)-\S+/gu, ""))
  );
}

function mask(match) {
  return " ".repeat(match.length);
}

function isRawTagBoundary(ch) {
  return (
    ch === undefined ||
    ch === ">" ||
    ch === "/" ||
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "\f"
  );
}

function findOpeningTagEnd(source, startIndex) {
  let quote = "";

  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i];

    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }

    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i;
  }

  return -1;
}

/**
 * Replaces raw-text `<script>` / `<style>` elements (including malformed closing tags
 * with arbitrary attributes like `</script\t\n bar>`) using a linear scanner rather
 * than a regex so CodeQL `js/bad-tag-filter` cannot fire.
 */
function maskRawTextElements(source, tagNames, masker) {
  const lower = source.replace(/[A-Z]+/gu, (word) => word.toLowerCase());
  let result = "";
  let cursor = 0;

  while (cursor < source.length) {
    let nextStart = -1;
    let matchedTag = "";

    for (const tag of tagNames) {
      let searchFrom = cursor;

      while (searchFrom < lower.length) {
        const idx = lower.indexOf(`<${tag}`, searchFrom);

        if (idx === -1) break;

        if (isRawTagBoundary(lower[idx + 1 + tag.length])) {
          if (nextStart === -1 || idx < nextStart) {
            nextStart = idx;
            matchedTag = tag;
          }

          break;
        }

        searchFrom = idx + 1;
      }
    }

    if (nextStart === -1) {
      result += source.slice(cursor);
      break;
    }

    const openEnd = findOpeningTagEnd(
      source,
      nextStart + 1 + matchedTag.length,
    );

    if (openEnd === -1) {
      result += source.slice(cursor);
      break;
    }

    let spanEnd = source.length;

    if (source[openEnd - 1] === "/") {
      spanEnd = openEnd + 1;
    } else {
      const closeNeedle = `</${matchedTag}`;
      let closeSearch = openEnd + 1;

      while (closeSearch < lower.length) {
        const closeIdx = lower.indexOf(closeNeedle, closeSearch);

        if (closeIdx === -1) break;

        if (isRawTagBoundary(lower[closeIdx + closeNeedle.length])) {
          const closeGt = lower.indexOf(">", closeIdx + closeNeedle.length);
          spanEnd = closeGt === -1 ? source.length : closeGt + 1;
          break;
        }

        closeSearch = closeIdx + 1;
      }
    }

    result +=
      source.slice(cursor, nextStart) +
      masker(source.slice(nextStart, spanEnd));
    cursor = spanEnd;
  }

  return result;
}

function textSites(source, file, onSite) {
  const sites = [];

  if (cssFile.test(file)) {
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      const [, selector, body] = match;

      if (
        overlaySurface.test(selector) &&
        positionedLayer("", body, selector)
      ) {
        const site =
          selector.trim().replace(/\s+/gu, " ") + " positioned layer";

        sites.push(site);
        onSite?.(site, { asset: "css", at: match.index + match[0].length - 1 });
      }
    }

    return sites;
  }

  const markup = maskRawTextElements(
    source.replace(/<!--[\s\S]*?-->/gu, mask),
    ["script", "style"],
    mask,
  );

  for (const match of markup.matchAll(
    /<([a-z][\w.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/giu,
  )) {
    const [, name, props] = match;

    const attributes = new Map(
      Array.from(
        props.matchAll(
          /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu,
        ),
        ([, name, double, single, unquoted]) => [
          name.toLowerCase(),
          double ?? single ?? unquoted ?? "",
        ],
      ),
    );

    const kind = surfaceKind(name.toLowerCase(), attributes);

    if (kind) {
      const site = "module " + kind;
      sites.push(site);
      onSite?.(site, { asset: "markup", at: match.index + name.length + 1 });
    }
  }

  return sites;
}

export function layerClaims(source, file = "fixture.tsx") {
  return candidates.test(source) ? analyzeOverlays(source, file).layers : "";
}

export function overlaySites(source, file = "fixture.tsx") {
  return analyzeOverlays(source, file).sites;
}

export function analyzeOverlays(source, file = "fixture.tsx", onSite) {
  const values = [];

  if (cssFile.test(file) || markupFile.test(file)) {
    const text = source.replace(/\/\*[\s\S]*?\*\//gu, "");
    textClaims(text, (claim) => values.push(claim), cssFile.test(file));

    return {
      layers: values.join(", "),
      sites: textSites(
        source.replace(/\/\*[\s\S]*?\*\//gu, mask),
        file,
        onSite,
      ),
    };
  }

  if (
    !candidates.test(source) &&
    !/experimental_appOverlay|experimental_popups|setAttribute|createElement/u.test(
      source,
    ) &&
    (!/\.(?:[cm]?jsx?|[cm]?tsx)$/u.test(file) || !source.includes("<"))
  ) {
    return { layers: "", sites: [] };
  }

  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let aliases = new Map();
  let overlayAliases = new Map();
  const roots = new Map();
  const sites = [];

  for (const declaration of tree.statements) {
    if (!ts.isImportDeclaration(declaration)) continue;

    const clause = declaration.importClause;

    if (!clause || clause.isTypeOnly) continue;

    const bindings = clause.namedBindings;
    const module = declaration.moduleSpecifier.text;

    const family = overlayFamilies.get(
      module?.replace(/^@radix-ui\/react-/u, ""),
    );

    const isPortal = module === "@radix-ui/react-portal";

    if (clause.name && (family || isPortal))
      overlayAliases.set(clause.name.text, family ?? "Portal");

    if (!bindings) continue;

    if (ts.isNamespaceImport(bindings)) {
      if (family || isPortal)
        overlayAliases.set(bindings.name.text, family ?? "Portal");
      continue;
    }

    for (const binding of bindings.elements) {
      if (binding.isTypeOnly) continue;
      const name = (binding.propertyName ?? binding.name).text;
      overlayAliases.set(
        binding.name.text,
        memberKind(family ?? (isPortal ? "Portal" : ""), name),
      );
    }
  }

  function memberKind(base, name) {
    if (overlayRoots.has(base)) {
      if (name === "Root") return base;

      if (name === "Content" || name === "SubContent" || name === "Portal")
        return base + name;
    }

    if (base === "Portal" && name === "Root") return "Portal";

    return name;
  }

  function overlaySymbol(node) {
    if (ts.isIdentifier(node))
      return overlayAliases.get(node.text) ?? node.text;

    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    )
      return memberKind(
        overlaySymbol(node.expression),
        node.name?.text ?? node.argumentExpression?.text,
      );

    return "";
  }

  function recordSite(node, kind) {
    const site = { id: owner(node) + " " + kind, node, covered: false };
    sites.push(site);

    if (overlayRoots.has(kind) && ts.isJsxOpeningElement(node))
      roots.set(node.parent, { kind, site });

    if (!overlayParts.has(kind)) return;

    for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
      const root = roots.get(ancestor);

      if (root && kind === root.kind + "Content") {
        root.site.covered = true;
        break;
      }
    }
  }

  function discover(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = overlaySymbol(node.initializer);

      if (ts.isIdentifier(node.name) && name)
        overlayAliases.set(node.name.text, name);

      if (ts.isObjectBindingPattern(node.name)) {
        for (const binding of node.name.elements) {
          if (ts.isIdentifier(binding.name) && !binding.dotDotDotToken)
            overlayAliases.set(
              binding.name.text,
              memberKind(name, (binding.propertyName ?? binding.name).text),
            );
        }
      }
    }

    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const name = overlaySymbol(node.tagName);

      if (componentOverlay(name)) {
        recordSite(node, name);

        return;
      }

      const attributes = new Map(
        node.attributes.properties.filter(ts.isJsxAttribute).map((attr) => {
          const value = attr.initializer?.expression ?? attr.initializer;

          return [
            attr.name.getText().toLowerCase(),
            value?.text ?? value?.getText() ?? "",
          ];
        }),
      );

      const slot = attributes.get("slotkind");

      const kind =
        (name === "PluginSlotMount" && slotKind(slot)) ||
        surfaceKind(name, attributes);

      if (kind) recordSite(node, kind);

      return;
    }

    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = overlaySymbol(node.expression);

      if (name === "createElement" && node.arguments?.length) {
        const component = node.arguments[0];
        const kind = overlaySymbol(component);

        if (componentOverlay(kind)) recordSite(node, kind);
        else if (ts.isStringLiteralLike(component)) {
          const props = node.arguments[1];
          const attributes = new Map();

          if (props && ts.isObjectLiteralExpression(props)) {
            for (const prop of props.properties)
              if (ts.isPropertyAssignment(prop) && prop.name.text)
                attributes.set(
                  prop.name.text.toLowerCase(),
                  prop.initializer.text ?? prop.initializer.getText(),
                );
          }

          const markup = surfaceKind(component.text.toLowerCase(), attributes);

          if (markup) recordSite(node, markup);
        }
      } else if (name === "experimental_appOverlay")
        recordSite(node, "AppOverlaySlot");
      else if (
        name === "createPortal" ||
        name === "setAlwaysOnTop" ||
        topLayerMethods.has(name) ||
        (ts.isNewExpression(node) && constructors.has(name))
      ) {
        recordSite(node, name);
      } else if (name === "setAttribute") {
        const [attr, value] = node.arguments ?? [];

        if (attr && ts.isStringLiteralLike(attr)) {
          const kind = markupKind(
            "",
            new Map([[attr.text.toLowerCase(), value?.text]]),
          );

          if (kind) recordSite(node, kind);
        }
      }

      return;
    }

    if (
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      node.name.text === "experimental_popups"
    ) {
      if (!node.initializer || !ts.isArrayLiteralExpression(node.initializer)) {
        recordSite(node, "ComposerPopupSlot");
      } else {
        for (const entry of node.initializer.elements) {
          if (!ts.isOmittedExpression(entry))
            recordSite(entry, "ComposerPopupSlot");
        }
      }
    }

    if (
      ts.isObjectLiteralExpression(node) &&
      ts.isCallExpression(node.parent) &&
      node.parent.expression.name?.text === "assign" &&
      node.parent.arguments[0]?.name?.text === "style" &&
      positionedLayer("", node.getText())
    ) {
      recordSite(node, "positioned layer");
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.left.name?.text === "cssText" &&
      ts.isStringLiteralLike(node.right) &&
      positionedLayer("", node.right.text)
    ) {
      recordSite(node, "positioned layer");
    }
  }

  function slotKind(kind) {
    if (kind === "appOverlay") return "AppOverlaySlot";

    if (kind === "composerPopup") return "ComposerPopupSlot";

    return "";
  }

  function symbol(node) {
    if (ts.isIdentifier(node)) return aliases.get(node.text) ?? node.text;

    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === "Root" && symbol(node.expression) === "Portal")
        return "Portal";

      return node.name.text;
    }

    return "";
  }

  function shadow(binding) {
    if (ts.isIdentifier(binding)) {
      aliases.delete(binding.text);
      overlayAliases.delete(binding.text);
    } else if (
      ts.isObjectBindingPattern(binding) ||
      ts.isArrayBindingPattern(binding)
    ) {
      for (const element of binding.elements) {
        if (ts.isBindingElement(element)) shadow(element.name);
      }
    }
  }

  function visit(node) {
    const outer = aliases;
    const outerOverlays = overlayAliases;

    if (
      ts.isFunctionLike(node) ||
      ts.isBlock(node) ||
      ts.isCatchClause(node) ||
      ts.isCaseBlock(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node)
    ) {
      aliases = new Map(outer);
      overlayAliases = new Map(outerOverlays);
    }

    if (ts.isVariableDeclaration(node) || ts.isParameter(node))
      shadow(node.name);

    discover(node);
    const record = (claim) => values.push(owner(node) + " " + claim);

    if (ts.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings;
      const isPortal = node.moduleSpecifier.text === "@radix-ui/react-portal";

      if (bindings && ts.isNamedImports(bindings)) {
        for (const binding of bindings.elements) {
          const name = (binding.propertyName ?? binding.name).text;
          aliases.set(
            binding.name.text,
            isPortal && name === "Root" ? "Portal" : name,
          );
        }
      } else if (isPortal && bindings)
        aliases.set(bindings.name.text, "Portal");
    }

    if (
      ts.isBindingElement(node) &&
      ts.isIdentifier(node.name) &&
      node.propertyName &&
      ts.isIdentifier(node.propertyName)
    )
      aliases.set(node.name.text, node.propertyName.text);

    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isIdentifier(node.name)
    ) {
      const name = symbol(node.initializer);

      if (name.endsWith("Portal") || constructors.has(name))
        aliases.set(node.name.text, name);
    }

    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      if (symbol(node.tagName).endsWith("Portal")) {
        const container = node.attributes.properties.find(
          (attr) => attr.name?.text === "container",
        )?.initializer;

        const target = container?.expression ?? container;
        record(
          compact(node.tagName) + "@" + (target ? compact(target) : "body"),
        );
      }
    }

    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = symbol(node.expression);

      if (name === "createPortal")
        record(
          name + "@" + (node.arguments?.[1] ? compact(node.arguments[1]) : "?"),
        );
      else if (
        constructors.has(name) ||
        name === "setAlwaysOnTop" ||
        topLayerMethods.has(name)
      )
        record(name);
    }

    if (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) {
      const name = node.name.text?.toLowerCase();

      if (name === "alwaysontop" && node.initializer)
        record("alwaysOnTop=" + compact(node.initializer));

      if (
        name === "popovertarget" ||
        name === "commandfor" ||
        (name === "popover" &&
          (ts.isJsxAttribute(node) ||
            ["", "auto", "manual", "hint"].includes(node.initializer.text)))
      )
        record(name);
    }

    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      textClaims(node.text, record);

    const layer = layerAssignment(node);

    if (layer) {
      const value = ts.isStringLiteralLike(layer) ? layer.text : compact(layer);

      if (!(Number(value) < 50 || value === "auto")) record("z=" + value);
    }

    ts.forEachChild(node, visit);
    aliases = outer;
    overlayAliases = outerOverlays;
  }

  visit(tree);

  const uncoveredSites = sites.filter((site) => !site.covered);

  if (onSite) {
    for (const { id, node } of uncoveredSites) onSite(id, node);
  }

  return {
    layers: values.join(", "),
    sites: uncoveredSites.map((site) => site.id),
  };
}

function layerAssignment(node) {
  if (ts.isShorthandPropertyAssignment(node) && node.name.text === "zIndex")
    return node.name;

  if (
    ts.isPropertyAssignment(node) &&
    ["zIndex", "z-index"].includes(node.name.text)
  )
    return node.initializer;

  if (ts.isJsxAttribute(node) && node.name.text === "zIndex")
    return node.initializer?.expression ?? node.initializer;

  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    const key = node.left.name?.text ?? node.left.argumentExpression?.text;

    if (key === "zIndex" || key === "z-index") return node.right;
  }

  if (
    ts.isCallExpression(node) &&
    node.expression.name?.text === "setProperty" &&
    node.arguments[0]?.text === "z-index"
  )
    return node.arguments[1];
}
