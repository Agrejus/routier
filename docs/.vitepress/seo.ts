import { apiReferenceMeta } from "./seo-api-reference";
import { summarizeMarkdown } from "./seo-summary";

export type HeadConfig = [string, Record<string, string>] | [string, Record<string, string>, string];

type SeoFrontmatter = {
  title?: string;
  titleTemplate?: string | boolean;
  description?: string;
  head?: HeadConfig[];
};

export type SeoPage = {
  relativePath: string;
  title: string;
  description: string;
  lastUpdated?: number;
  frontmatter: SeoFrontmatter;
};

type SeoPageData = {
  title: string;
  description: string;
  frontmatter: SeoFrontmatter;
};

export const SITE_URL = "https://routier.dev";

export const SITE_NAME = "Routier";

export const SITE_DESCRIPTION =
  "Routier is a TypeScript data layer for front-end apps: schemas, live queries, optimistic mutations, and swappable storage plugins for IndexedDB, SQLite, PostgreSQL and more.";

const OG_IMAGE = `${SITE_URL}/og-image.png`;

const UNINDEXED_PAGE = /^(README|CONTRIBUTING|mutation-backlog|known-issues)(\.md)?$/;

const canonicalUrl = (relativePath: string): string =>
  `${SITE_URL}/${relativePath.replace(/(^|\/)index\.md/, "$1").replace(/\.md/, "")}`;

export const isIndexable = (path: string): boolean => !UNINDEXED_PAGE.test(path);

const jsonLd = (data: Record<string, string | undefined | Record<string, string>>): HeadConfig => [
  "script",
  { type: "application/ld+json" },
  JSON.stringify({ "@context": "https://schema.org", ...data }),
];

export const siteHead = (): HeadConfig[] => [
  ["link", { rel: "icon", type: "image/svg+xml", href: "/routier.svg" }],
  ["meta", { name: "theme-color", content: "#00bfa6" }],
  ["meta", { property: "og:site_name", content: SITE_NAME }],
  ["meta", { property: "og:locale", content: "en_US" }],
  ["meta", { property: "og:image", content: OG_IMAGE }],
  ["meta", { property: "og:image:width", content: "1200" }],
  ["meta", { property: "og:image:height", content: "630" }],
  ["meta", { property: "og:image:alt", content: "Routier — reactive data for any datastore" }],
  ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ["meta", { name: "twitter:image", content: OG_IMAGE }],
  jsonLd({
    "@type": "SoftwareSourceCode",
    name: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    codeRepository: "https://github.com/Agrejus/routier",
    programmingLanguage: "TypeScript",
    license: "https://opensource.org/licenses/MIT",
  }),
];

const socialTitle = (page: SeoPage): string => {
  const template = page.frontmatter.titleTemplate;

  if (typeof template === "string") {
    return `${page.title} | ${template}`;
  }

  return page.title === SITE_NAME ? page.title : `${page.title} | ${SITE_NAME}`;
};

const isHome = (page: SeoPage): boolean => page.relativePath === "index.md";

const articleHead = (page: SeoPage, url: string): HeadConfig[] => {
  const modified = page.lastUpdated == null ? undefined : new Date(page.lastUpdated).toISOString();
  const article = jsonLd({
    "@type": "TechArticle",
    headline: page.title,
    description: page.description,
    url,
    image: OG_IMAGE,
    inLanguage: "en",
    isPartOf: { "@type": "WebSite", name: SITE_NAME, url: SITE_URL },
    dateModified: modified,
  });

  return modified == null
    ? [article]
    : [["meta", { property: "article:modified_time", content: modified }], article];
};

const pageHead = (page: SeoPage): HeadConfig[] => {
  const url = canonicalUrl(page.relativePath);
  const title = socialTitle(page);

  const head: HeadConfig[] = [
    ["link", { rel: "canonical", href: url }],
    ["meta", { property: "og:type", content: isHome(page) ? "website" : "article" }],
    ["meta", { property: "og:url", content: url }],
    ["meta", { property: "og:title", content: title }],
    ["meta", { property: "og:description", content: page.description }],
    ["meta", { name: "twitter:title", content: title }],
    ["meta", { name: "twitter:description", content: page.description }],
  ];

  if (!isIndexable(page.relativePath)) {
    return [...head, ["meta", { name: "robots", content: "noindex, follow" }]];
  }

  return isHome(page) ? head : [...head, ...articleHead(page, url)];
};

const describe = (page: SeoPage, markdown: string): { title: string; description: string } => {
  const api = apiReferenceMeta(page.relativePath, page.title, markdown);

  return {
    title: page.frontmatter.title ?? api?.title ?? page.title,
    description: page.frontmatter.description ?? api?.description ?? summarizeMarkdown(markdown) ?? SITE_DESCRIPTION,
  };
};

export const seoPageData = (page: SeoPage, markdown: string): SeoPageData => {
  const described = { ...page, ...describe(page, markdown) };

  return {
    title: described.title,
    description: described.description,
    frontmatter: {
      ...page.frontmatter,
      head: [...(page.frontmatter.head ?? []), ...pageHead(described)],
    },
  };
};
