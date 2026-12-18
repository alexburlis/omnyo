import { Extension, getHTMLFromFragment, InputRule } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import { Table } from "@tiptap/extension-table";
import TaskList from "@tiptap/extension-task-list";
import {
  Fragment,
  type Mark as ProseMirrorMark,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import { createTiptapMarkdownExtensions } from "@/lib/tiptap-markdown-extensions";

export const { MarkdownTable, MarkdownTaskInput, TightTaskList } =
  createTiptapMarkdownExtensions({
    Extension,
    InputRule,
    Table,
    TaskList,
    serializeFallbackHtml: (node: ProseMirrorNode) =>
      getHTMLFromFragment(Fragment.from(node), node.type.schema),
  });

interface LinkMarkdownState {
  inAutolink?: boolean;
}

function isPlainUrl(
  mark: ProseMirrorMark,
  parent: ProseMirrorNode,
  index: number,
): boolean {
  if (mark.attrs.title || !/^\w+:/.test(mark.attrs.href)) return false;
  const content = parent.child(index);

  if (
    !content.isText ||
    content.text !== mark.attrs.href ||
    content.marks[content.marks.length - 1] !== mark
  ) {
    return false;
  }

  return (
    index === parent.childCount - 1 ||
    !mark.isInSet(parent.child(index + 1).marks)
  );
}

export const MarkdownLink = Link.extend({
  addStorage() {
    return {
      ...this.parent?.(),
      markdown: {
        serialize: {
          open(
            state: LinkMarkdownState,
            mark: ProseMirrorMark,
            parent: ProseMirrorNode,
            index: number,
          ) {
            state.inAutolink = isPlainUrl(mark, parent, index);

            return state.inAutolink ? "<" : "[";
          },
          close(state: LinkMarkdownState, mark: ProseMirrorMark) {
            const { inAutolink } = state;
            state.inAutolink = undefined;

            if (inAutolink) return ">";
            const href = String(mark.attrs.href).replace(/[\\()"]/g, "\\$&");

            const title = mark.attrs.title
              ? ` "${String(mark.attrs.title).replace(/[\\"]/g, "\\$&")}"`
              : "";

            return `](${href}${title})`;
          },
          mixable: true,
        },
        parse: {},
      },
    };
  },
});
