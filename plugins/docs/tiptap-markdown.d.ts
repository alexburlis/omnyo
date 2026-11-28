declare module "@tiptap/core" {
  interface Storage {
    markdown: {
      getMarkdown(): string;
      parser: {
        parse(content: string, options?: { inline?: boolean }): string;
      };
    };
  }
}

export {};
