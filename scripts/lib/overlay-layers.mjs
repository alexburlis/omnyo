import ts from "typescript";

const candidates =
  /Portal\b|@radix-ui\/react-portal|BrowserWindow|BaseWindow|BrowserView|WebContentsView|alwaysOnTop|showPopover|togglePopover|showModal|\b(?:popover(?:target)?|commandfor)\b|zIndex|z-index|\bz-\[?\d/iu;

const constructors = new Set([
  "BrowserWindow",
  "BaseWindow",
  "BrowserView",
  "WebContentsView",
]);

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

export function layerClaims(source, file = "fixture.tsx") {
  if (!candidates.test(source)) return "";
  const values = [];

  if (/\.(?:s?css|html?|astro|svelte|vue)$/u.test(file)) {
    textClaims(
      source.replace(/\/\*[\s\S]*?\*\//gu, ""),
      (claim) => values.push(claim),
      /\.s?css$/u.test(file),
    );

    return values.join(", ");
  }

  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const aliases = new Map();

  function symbol(node) {
    if (ts.isIdentifier(node)) return aliases.get(node.text) ?? node.text;

    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === "Root" && symbol(node.expression) === "Portal")
        return "Portal";

      return node.name.text;
    }

    return "";
  }

  function visit(node) {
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
        [
          "setAlwaysOnTop",
          "showPopover",
          "togglePopover",
          "showModal",
        ].includes(name)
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

      if (Number(value) < 50 || value === "auto") return;
      record("z=" + value);
    }

    ts.forEachChild(node, visit);
  }

  visit(tree);

  return values.join(", ");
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
