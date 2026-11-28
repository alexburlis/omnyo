export interface TiptapAttributeSpec {
  default?: unknown;
  parseHTML?: ((element: HTMLElement) => unknown) | null;
  renderHTML?:
    | ((attributes: Record<string, unknown>) => Record<string, unknown> | null)
    | null;
}

interface TightTaskListConfig {
  addAttributes(this: {
    parent?: () => Record<string, Partial<TiptapAttributeSpec>>;
  }): Record<string, Partial<TiptapAttributeSpec>>;
}

export function createTightTaskList<TResult>(taskList: {
  extend(config: TightTaskListConfig): TResult;
}): TResult {
  return taskList.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        tight: {
          default: true,
          parseHTML: (element) =>
            element.getAttribute("data-tight") === "true" ||
            !element.querySelector("p"),
          renderHTML: (attributes) => ({
            "data-tight": attributes.tight ? "true" : null,
          }),
        },
      };
    },
  });
}

interface TaskInputChain {
  deleteRange(range: { from: number; to: number }): TaskInputChain;
  toggleTaskList(): TaskInputChain;
  updateAttributes(
    typeOrName: string,
    attributes: Record<string, unknown>,
  ): TaskInputChain;
  run(): boolean;
}

export interface MarkdownTaskInputDeps<TExtension, TInputRule> {
  Extension: {
    create(config: {
      name: string;
      priority: number;
      addInputRules(): TInputRule[];
    }): TExtension;
  };
  InputRule: new (config: {
    find: RegExp;
    handler(props: {
      range: { from: number; to: number };
      match: RegExpMatchArray;
      chain(): TaskInputChain;
    }): void;
  }) => TInputRule;
}

export function createMarkdownTaskInput<TExtension, TInputRule>({
  Extension,
  InputRule,
}: MarkdownTaskInputDeps<TExtension, TInputRule>): TExtension {
  return Extension.create({
    name: "markdownTaskInput",
    priority: 200,
    addInputRules() {
      return [
        new InputRule({
          find: /^\s*\[([ xX]?)\]\s$/,
          handler: ({ range, match, chain }) => {
            const commands = chain().deleteRange(range).toggleTaskList();

            if (/[xX]/.test(match[1] ?? ""))
              commands.updateAttributes("taskItem", { checked: true });
            commands.run();
          },
        }),
      ];
    },
  });
}

export interface MarkdownTableNode {
  readonly attrs: Record<string, unknown>;
  readonly childCount: number;
  readonly content: { readonly content: readonly MarkdownTableNode[] };
  readonly firstChild: MarkdownTableNode | null;
  readonly type: { readonly name: string };
  forEach(
    callback: (node: MarkdownTableNode, offset: number, index: number) => void,
  ): void;
}

export interface TableMarkdownState<
  TNode extends MarkdownTableNode = MarkdownTableNode,
> {
  out: string;
  inTable: boolean;
  write(value: string): void;
  ensureNewLine(): void;
  closeBlock(node: TNode): void;
  render(node: TNode, parent: TNode, index: number): void;
  renderInline(node: TNode): void;
}

function tableChildren(node: MarkdownTableNode): readonly MarkdownTableNode[] {
  return node.content.content;
}

function hasMergedCell(node: MarkdownTableNode): boolean {
  const colspan = Number(node.attrs.colspan ?? 1);
  const rowspan = Number(node.attrs.rowspan ?? 1);

  return colspan > 1 || rowspan > 1;
}

function isMarkdownTable(node: MarkdownTableNode): boolean {
  const [header, ...body] = tableChildren(node);

  if (!header) return false;

  if (
    tableChildren(header).some(
      (cell) =>
        cell.type.name !== "tableHeader" ||
        hasMergedCell(cell) ||
        cell.childCount > 1,
    )
  ) {
    return false;
  }

  return !body.some((row) =>
    tableChildren(row).some(
      (cell) =>
        cell.type.name === "tableHeader" ||
        hasMergedCell(cell) ||
        cell.childCount > 1,
    ),
  );
}

function renderTableCell<TNode extends MarkdownTableNode>(
  state: TableMarkdownState<TNode>,
  cell: TNode,
): void {
  const content = cell.firstChild as TNode | null;

  if (!content) return;
  const start = state.out.length;

  if (content.type.name === "image") state.render(content, cell, 0);
  else if (content.childCount > 0) state.renderInline(content);
  state.out =
    state.out.slice(0, start) + state.out.slice(start).replaceAll("|", "\\|");
}

export interface MarkdownTableDeps<TNode extends MarkdownTableNode, TResult> {
  Table: {
    extend(config: {
      addStorage(): {
        markdown: {
          serialize(state: TableMarkdownState<TNode>, node: TNode): void;
          parse: Record<string, never>;
        };
      };
    }): TResult;
  };
  serializeFallbackHtml(node: TNode): string;
}

export function createMarkdownTable<TNode extends MarkdownTableNode, TResult>({
  Table,
  serializeFallbackHtml,
}: MarkdownTableDeps<TNode, TResult>): TResult {
  return Table.extend({
    addStorage() {
      return {
        markdown: {
          serialize(state: TableMarkdownState<TNode>, node: TNode) {
            if (!isMarkdownTable(node)) {
              state.write(serializeFallbackHtml(node));
              state.closeBlock(node);

              return;
            }

            state.inTable = true;
            node.forEach((row, _offset, rowIndex) => {
              state.write("| ");
              row.forEach((cell, _cellOffset, cellIndex) => {
                if (cellIndex > 0) state.write(" | ");
                renderTableCell(state, cell as TNode);
              });
              state.write(" |");
              state.ensureNewLine();

              if (rowIndex === 0) {
                state.write(
                  `| ${Array.from({ length: row.childCount }, () => "---").join(" | ")} |`,
                );
                state.ensureNewLine();
              }
            });
            state.closeBlock(node);
            state.inTable = false;
          },
          parse: {},
        },
      };
    },
  });
}

export function createTiptapMarkdownExtensions<
  TTaskListResult,
  TExtension,
  TInputRule,
  TNode extends MarkdownTableNode,
  TTableResult,
>(
  deps: {
    TaskList: { extend(config: TightTaskListConfig): TTaskListResult };
  } & MarkdownTaskInputDeps<TExtension, TInputRule> &
    MarkdownTableDeps<TNode, TTableResult>,
): {
  TightTaskList: TTaskListResult;
  MarkdownTaskInput: TExtension;
  MarkdownTable: TTableResult;
} {
  return {
    TightTaskList: createTightTaskList(deps.TaskList),
    MarkdownTaskInput: createMarkdownTaskInput(deps),
    MarkdownTable: createMarkdownTable(deps),
  };
}
