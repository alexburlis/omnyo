import { parse, type AnyNode, type Pattern } from "acorn";
import { fullAncestor } from "acorn-walk";
import { createHash } from "node:crypto";
import { z } from "zod";

// INVARIANT: Only the daemon adds this internal RPC tuple. It is not a forwarded HTTP header.
// INVARIANT: Bump the version when the parser, scope rules or edit semantics change.
export const PREVIEW_PLAN_HEADER = "x-omnyo-preview-analysis-v1";

export const PLAYGROUND_PORT = 61019;

export function isPreviewScript(path: string) {
  return !path.includes("?") && /-[\w-]{8,64}\.js$/u.test(path);
}

const operation = z.union([
  z.tuple([
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.enum(["map", "end", "location", "target", "source", "shorthand"]),
  ]),
  z.tuple([
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.literal("module"),
    z.string(),
  ]),
]);

export type PreviewOperation = z.infer<typeof operation>;

const plan = z
  .object({
    digest: z.string().length(64),
    operations: z.array(operation).max(2048),
  })
  .strict();

export function previewDigest(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function prepareJavaScript(source: string) {
  const digest = previewDigest(source);
  const operations = analyzeJavaScript(source);

  if (operations.length > 2048) return null;

  const encoded = Buffer.from(JSON.stringify({ digest, operations })).toString(
    "base64url",
  );

  return encoded.length <= 32768 ? { digest, encoded } : null;
}

export function readJavaScriptPlan(
  bytes: Uint8Array,
  encoded: string,
): PreviewOperation[] | undefined {
  if (encoded.length > 32768 || !/^[\w-]+$/u.test(encoded)) return;

  try {
    const checked = plan.safeParse(
      JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")),
    );

    if (!checked.success || checked.data.digest !== previewDigest(bytes))
      return;

    const length = Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).toString("utf8").length;

    if (
      checked.data.operations.some(
        ([start, end, kind]) =>
          start > end ||
          end > length ||
          (kind === "map" || kind === "end") !== (start === end),
      )
    )
      return;

    return checked.data.operations;
  } catch {
    return;
  }
}

function bindingNames(pattern: Pattern): string[] {
  if (pattern.type === "Identifier") return [pattern.name];

  if (pattern.type === "RestElement") return bindingNames(pattern.argument);

  if (pattern.type === "AssignmentPattern") return bindingNames(pattern.left);

  if (pattern.type === "ArrayPattern")
    return pattern.elements.flatMap((value) =>
      value === null ? [] : bindingNames(value),
    );

  if (pattern.type === "ObjectPattern")
    return pattern.properties.flatMap((value) =>
      bindingNames(value.type === "RestElement" ? value.argument : value.value),
    );

  return [];
}

function scopeNode(node: AnyNode): boolean {
  return [
    "Program",
    "BlockStatement",
    "FunctionDeclaration",
    "FunctionExpression",
    "ArrowFunctionExpression",
    "CatchClause",
  ].includes(node.type);
}

export function analyzeJavaScript(source: string): PreviewOperation[] {
  const ast = parse(source, {
    ecmaVersion: "latest",
    sourceType: "module",
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
  });

  const scopes = new Map<AnyNode, Set<string>>();
  const edits = new Map<string, PreviewOperation>();

  function bind(
    ancestors: AnyNode[],
    names: string[],
    functionOnly = false,
  ): void {
    const scope = [...ancestors]
      .reverse()
      .find(
        (node) =>
          scopeNode(node) &&
          (!functionOnly ||
            (node.type !== "BlockStatement" && node.type !== "CatchClause")),
      );

    if (!scope) return;
    const namesInScope = scopes.get(scope) ?? new Set<string>();
    names.forEach((name) => namesInScope.add(name));
    scopes.set(scope, namesInScope);
  }

  fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type === "VariableDeclarator") {
      const parent = ancestors[ancestors.length - 2];
      bind(
        ancestors.slice(0, -1),
        bindingNames(node.id),
        parent?.type === "VariableDeclaration" && parent.kind === "var",
      );
    }

    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      bind(ancestors, node.params.flatMap(bindingNames));

      if (node.id)
        bind(
          node.type === "FunctionDeclaration"
            ? ancestors.slice(0, -1)
            : ancestors,
          [node.id.name],
        );
    }

    if (node.type === "CatchClause" && node.param)
      bind(ancestors, bindingNames(node.param));

    if (node.type === "ImportDeclaration")
      bind(
        ancestors,
        node.specifiers.map((specifier) => specifier.local.name),
      );

    if (node.type === "ClassDeclaration" && node.id)
      bind(ancestors.slice(0, -1), [node.id.name]);
  });

  function unbound(name: string, ancestors: AnyNode[]): boolean {
    return !ancestors.some((node) => scopes.get(node)?.has(name));
  }

  function edit(
    node: AnyNode,
    kind: "location" | "target" | "source" | "shorthand",
  ): void {
    edits.set(`${node.start}:${node.end}`, [node.start, node.end, kind]);
  }

  fullAncestor(ast, (node, _state, ancestors) => {
    const parent = ancestors[ancestors.length - 2];

    if (node.type === "ImportExpression") {
      const { start, end } = node.source;
      edits.set(`import-prefix:${start}`, [start, start, "map"]);
      edits.set(`import-suffix:${end}`, [end, end, "end"]);
    }

    if (node.type === "MemberExpression") {
      const property = node.computed
        ? node.property.type === "Literal"
          ? node.property.value
          : null
        : node.property.type === "Identifier"
          ? node.property.name
          : null;

      if (property === "location" && node.object.type === "Identifier") {
        const receiver = node.object;
        const global = unbound(receiver.name, ancestors);

        if (
          global &&
          ["window", "self", "globalThis", "document"].includes(receiver.name)
        )
          edit(node, "location");
        else if (receiver.name !== "location" || !global)
          edit(receiver, "target");
      }

      if (
        property === "url" &&
        node.object.type === "MetaProperty" &&
        node.object.meta.name === "import"
      )
        edit(node, "source");
    }

    if (
      node.type === "Identifier" &&
      node.name === "location" &&
      unbound("location", ancestors)
    ) {
      const isKey =
        (parent?.type === "MemberExpression" &&
          parent.property === node &&
          !parent.computed) ||
        (parent?.type === "Property" &&
          parent.key === node &&
          !parent.computed &&
          !parent.shorthand) ||
        (parent?.type === "MethodDefinition" &&
          parent.key === node &&
          !parent.computed);

      const isDeclaration =
        (parent?.type === "VariableDeclarator" && parent.id === node) ||
        parent?.type === "FunctionDeclaration" ||
        parent?.type === "FunctionExpression" ||
        parent?.type === "ArrowFunctionExpression" ||
        parent?.type === "LabeledStatement" ||
        parent?.type === "BreakStatement" ||
        parent?.type === "ContinueStatement";

      if (!isKey && !isDeclaration)
        edit(
          node,
          parent?.type === "Property" && parent.shorthand
            ? "shorthand"
            : "location",
        );
    }

    if (node.type === "Literal" && typeof node.value === "string") {
      const modulePath =
        parent?.type === "ImportDeclaration" ||
        parent?.type === "ExportNamedDeclaration" ||
        parent?.type === "ExportAllDeclaration" ||
        (parent?.type === "ImportExpression" && parent.source === node);

      if (modulePath)
        edits.set(`${node.start}:${node.end}`, [
          node.start,
          node.end,
          "module",
          node.value,
        ]);
    }
  });

  return [...edits.values()];
}
