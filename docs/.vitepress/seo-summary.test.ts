import { summarizeMarkdown, truncateDescription } from "./seo-summary";

describe("summarizeMarkdown", () => {
  it("returns the first prose paragraph after the frontmatter and heading", () => {
    const markdown = "---\ntitle: Joins\n---\n\n# Joins\n\nJoin two collections on a key.\n\nSecond paragraph.";

    expect(summarizeMarkdown(markdown)).toBe("Join two collections on a key.");
  });

  it("skips fenced code, containers, lists, tables, quotes, html and snippet imports", () => {
    const markdown = [
      "```ts\nconst prose = 'not this';\n\nstill code\n```",
      "~~~\ntilde code\n~~~",
      "::: tip\nA tip\n:::",
      "- item",
      "* item",
      "+ item",
      "1. step",
      "| a | b |",
      "> **signature**",
      "<Component />",
      "![image](/a.png)",
      "<<< @/_snippets/a.ts",
      "@include",
      "Defined in: [core/src/a.ts:1](https://example.com)",
      "[**routier-collection**](../README.md)",
      "[routier-collection](../README.md) / core/src / AndBuilder",
      "You saw this warning:",
      "The real summary.",
    ].join("\n\n");

    expect(summarizeMarkdown(markdown)).toBe("The real summary.");
  });

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ])("strips frontmatter that contains blank lines with %s endings", (_label, eol) => {
    const markdown = ["---", "title: A", "", "hero: hidden", "---", "", "Body."].join(eol);

    expect(summarizeMarkdown(markdown)).toBe("Body.");
  });

  it("only strips frontmatter at the start of the page", () => {
    expect(summarizeMarkdown("Intro.\n---\nmiddle\n---\nend")).toBe("Intro. --- middle --- end");
  });

  it("closes a fence only on a line that starts with the fence", () => {
    expect(summarizeMarkdown("```md\nwrite ```js inline\n\nnot prose\n```\n\nReal.")).toBe("Real.");
  });

  it("only opens a fence at the start of a line", () => {
    expect(summarizeMarkdown("Prose mentions ~~~ fences.\n\n~~~\ncode\n~~~")).toBe("Prose mentions ~~~ fences.");
  });

  it("splits paragraphs on lines that hold only whitespace", () => {
    expect(summarizeMarkdown("One.\n   \nTwo.")).toBe("One.");
  });

  it.each([
    ["a numbered step past nine", "10. tenth step\n\nProse."],
    ["a typedoc breadcrumb", "[a](b) / c\n\nProse."],
  ])("skips %s", (_label, markdown) => {
    expect(summarizeMarkdown(markdown)).toBe("Prose.");
  });

  it.each([
    ["a version number", "Released in v2. Then more."],
    ["links separated by a slash", "See [docs](x) / [api](y) now."],
  ])("keeps prose that contains %s", (_label, markdown) => {
    expect(summarizeMarkdown(markdown)).toBe(markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"));
  });

  it.each([
    ["the start", "_Fast_ queries.", "Fast queries."],
    ["the end", "Queries are _fast_", "Queries are fast"],
  ])("removes emphasis at %s of the text", (_label, markdown, expected) => {
    expect(summarizeMarkdown(markdown)).toBe(expected);
  });

  it("trims whitespace left by removed markup", () => {
    expect(summarizeMarkdown("Read this <span></span>")).toBe("Read this");
  });

  it("keeps a paragraph that opens with a link", () => {
    expect(summarizeMarkdown("[Dexie](https://dexie.org) stores data in IndexedDB.")).toBe(
      "Dexie stores data in IndexedDB.",
    );
  });

  it("converts inline markdown to plain text", () => {
    const markdown = "Use `toArrayAsync()` with **live** and _fast_ or *quick* [queries](./q.md), \\<T\\> <b>now</b>.";

    expect(summarizeMarkdown(markdown)).toBe("Use toArrayAsync() with live and fast or quick queries, <T> now.");
  });

  it("keeps underscores inside identifiers", () => {
    expect(summarizeMarkdown("Read JSON_LIST_FROM and snake_case_name.")).toBe("Read JSON_LIST_FROM and snake_case_name.");
  });

  it("collapses line breaks inside a paragraph", () => {
    expect(summarizeMarkdown("One line\n  wraps here.\r\n\r\nNext.")).toBe("One line wraps here.");
  });

  it.each([
    ["an empty document", ""],
    ["only frontmatter", "---\ntitle: Empty\n---\n"],
    ["only headings and code", "# Title\n\n```ts\ncode\n```"],
    ["prose that is only an empty link", "[](./a.md)"],
  ])("returns undefined for %s", (_label, markdown) => {
    expect(summarizeMarkdown(markdown)).toBeUndefined();
  });
});

describe("truncateDescription", () => {
  it("returns text of 160 characters unchanged", () => {
    const text = "a".repeat(160);

    expect(truncateDescription(text)).toBe(text);
  });

  it("cuts long text at a word boundary and drops trailing punctuation", () => {
    const text = `${"word ".repeat(30)}tail.— ${"x".repeat(40)}`;
    const result = truncateDescription(text);

    expect(result).toBe(`${"word ".repeat(30)}tail…`);
    expect(result.length).toBeLessThanOrEqual(160);
  });

  it("cuts a single long word at the limit", () => {
    expect(truncateDescription("x".repeat(200))).toBe(`${"x".repeat(159)}…`);
  });
});
