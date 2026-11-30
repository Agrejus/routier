const MAX_DESCRIPTION_LENGTH = 160;

const NON_PROSE_PREFIXES = ["#", "```", "~~~", "<", "|", ":::", "-", "*", "+", ">", "!", "[**", "Defined in:", "@"];

const stripFrontmatter = (markdown: string): string => markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");

const stripFencedCode = (markdown: string): string => markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, "");

const NON_PROSE_PATTERNS = [/^\d+\.\s/, /^\[[^\]]*\]\([^)]*\) \//, /:$/];

const isProse = (block: string): boolean =>
  block.length > 0 &&
  !NON_PROSE_PREFIXES.some((prefix) => block.startsWith(prefix)) &&
  !NON_PROSE_PATTERNS.some((pattern) => pattern.test(block));

const toPlainText = (block: string): string =>
  block
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/(?<!\\)<[^>]+>/g, "")
    .replace(/\\([<>[\]()*_`\\])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

export const truncateDescription = (text: string): string => {
  if (text.length <= MAX_DESCRIPTION_LENGTH) {
    return text;
  }

  const cut = text.slice(0, MAX_DESCRIPTION_LENGTH - 1);

  return `${cut.replace(/\s\S*$/, "").replace(/[\s,;:.—-]+$/, "")}…`;
};

export const summarizeMarkdown = (markdown: string): string | undefined => {
  const blocks = stripFencedCode(stripFrontmatter(markdown))
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.trim());
  const text = toPlainText(blocks.find(isProse) ?? "");

  return text.length === 0 ? undefined : truncateDescription(text);
};
