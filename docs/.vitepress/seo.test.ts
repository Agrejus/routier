import type { HeadConfig } from "vitepress";
import { isIndexable, type SeoPage, seoPageData, siteHead } from "./seo";

const SITE_DESCRIPTION =
  "Routier is a TypeScript data layer for front-end apps: schemas, live queries, optimistic mutations, and swappable storage plugins for IndexedDB, SQLite, PostgreSQL and more.";

const page = (overrides: Partial<SeoPage> = {}): SeoPage => ({
  relativePath: "guides/live-queries.md",
  title: "Live Queries",
  description: "",
  frontmatter: {},
  ...overrides,
});

const headOf = (overrides: Partial<SeoPage> = {}, markdown = "Text."): HeadConfig[] =>
  seoPageData(page(overrides), markdown).frontmatter.head ?? [];

const ld = (data: Record<string, string | Record<string, string>>): HeadConfig => [
  "script",
  { type: "application/ld+json" },
  JSON.stringify({ "@context": "https://schema.org", ...data }),
];

const article = (description: string, dateModified?: string): HeadConfig =>
  ld({
    "@type": "TechArticle",
    headline: "Live Queries",
    description,
    url: "https://routier.dev/guides/live-queries",
    image: "https://routier.dev/og-image.png",
    inLanguage: "en",
    isPartOf: { "@type": "WebSite", name: "Routier", url: "https://routier.dev" },
    ...(dateModified == null ? {} : { dateModified }),
  });

const socialHead = (url: string, type: string, title: string, description: string): HeadConfig[] => [
  ["link", { rel: "canonical", href: url }],
  ["meta", { property: "og:type", content: type }],
  ["meta", { property: "og:url", content: url }],
  ["meta", { property: "og:title", content: title }],
  ["meta", { property: "og:description", content: description }],
  ["meta", { name: "twitter:title", content: title }],
  ["meta", { name: "twitter:description", content: description }],
];

const liveQueriesHead = (description: string): HeadConfig[] =>
  socialHead("https://routier.dev/guides/live-queries", "article", "Live Queries | Routier", description);

describe("isIndexable", () => {
  it.each(["README", "README.md", "CONTRIBUTING", "known-issues.md", "mutation-backlog"])(
    "excludes the internal page %s",
    (path) => {
      expect(isIndexable(path)).toBe(false);
    },
  );

  it.each([
    "integrations/plugins/built-in-plugins/sqlite/README",
    "how-to/crud/README.md",
    "README-old",
    "README.mdx",
    "guides/live-queries",
    "",
  ])("includes the content page %s", (path) => {
    expect(isIndexable(path)).toBe(true);
  });
});

describe("siteHead", () => {
  it("declares the icon, social image, locale and site structured data", () => {
    expect(siteHead()).toEqual([
      ["link", { rel: "icon", type: "image/svg+xml", href: "/routier.svg" }],
      ["meta", { name: "theme-color", content: "#00bfa6" }],
      ["meta", { property: "og:site_name", content: "Routier" }],
      ["meta", { property: "og:locale", content: "en_US" }],
      ["meta", { property: "og:image", content: "https://routier.dev/og-image.png" }],
      ["meta", { property: "og:image:width", content: "1200" }],
      ["meta", { property: "og:image:height", content: "630" }],
      ["meta", { property: "og:image:alt", content: "Routier — reactive data for any datastore" }],
      ["meta", { name: "twitter:card", content: "summary_large_image" }],
      ["meta", { name: "twitter:image", content: "https://routier.dev/og-image.png" }],
      ld({
        "@type": "SoftwareSourceCode",
        name: "Routier",
        description: SITE_DESCRIPTION,
        url: "https://routier.dev",
        codeRepository: "https://github.com/Agrejus/routier",
        programmingLanguage: "TypeScript",
        license: "https://opensource.org/licenses/MIT",
      }),
    ]);
  });
});

describe("seoPageData", () => {
  it("writes the canonical, social and article head for a content page", () => {
    const result = seoPageData(page({ lastUpdated: Date.UTC(2026, 0, 2) }), "# Live Queries\n\nQueries re-run.");

    expect(result).toEqual({
      title: "Live Queries",
      description: "Queries re-run.",
      frontmatter: {
        head: [
          ...liveQueriesHead("Queries re-run."),
          ["meta", { property: "article:modified_time", content: "2026-01-02T00:00:00.000Z" }],
          article("Queries re-run.", "2026-01-02T00:00:00.000Z"),
        ],
      },
    });
  });

  it("omits the modified time when the page has no git timestamp", () => {
    expect(headOf()).toEqual([...liveQueriesHead("Text."), article("Text.")]);
  });

  it("prefers the frontmatter description", () => {
    expect(seoPageData(page({ frontmatter: { description: "Explicit." } }), "Derived.").description).toBe("Explicit.");
  });

  it("falls back to the site description when the page has no prose", () => {
    expect(seoPageData(page(), "# Only a heading").description).toBe(SITE_DESCRIPTION);
  });

  it("titles API reference pages with their package", () => {
    const result = seoPageData(
      page({ relativePath: "reference/api/plugins/react/src/functions/useQuery.md", title: "Function: useQuery()" }),
      "# Function: useQuery()",
    );

    expect(result.title).toBe("useQuery() function | @routier/react");
    expect(result.description).toBe("API reference for the useQuery() function in @routier/react.");
  });

  it("keeps an explicit frontmatter title over the derived API title", () => {
    const result = seoPageData(
      page({ relativePath: "reference/api/core/src/classes/A.md", title: "Custom", frontmatter: { title: "Custom" } }),
      "",
    );

    expect(result.title).toBe("Custom");
  });

  it("keeps existing frontmatter and puts existing head entries first", () => {
    const existing: HeadConfig = ["meta", { name: "keywords", content: "routier" }];
    const result = seoPageData(page({ frontmatter: { titleTemplate: false, head: [existing] } }), "Text.");

    expect(result.frontmatter).toEqual({
      titleTemplate: false,
      head: [existing, ...liveQueriesHead("Text."), article("Text.")],
    });
  });

  it.each([
    ["index.md", "https://routier.dev/"],
    ["guides/index.md", "https://routier.dev/guides/"],
  ])("writes the canonical URL of the index page %s", (relativePath, url) => {
    expect(headOf({ relativePath, title: "Routier" })[0]).toEqual(["link", { rel: "canonical", href: url }]);
  });

  it("treats the home page as a website without article data", () => {
    expect(headOf({ relativePath: "index.md", title: "Routier", lastUpdated: 1 })).toEqual(
      socialHead("https://routier.dev/", "website", "Routier", "Text."),
    );
  });

  it("appends a string title template to the social title", () => {
    const head = headOf({ relativePath: "index.md", title: "Routier", frontmatter: { titleTemplate: "Reactive data" } });

    expect(head).toEqual(socialHead("https://routier.dev/", "website", "Routier | Reactive data", "Text."));
  });

  it("marks internal pages noindex without article data", () => {
    expect(headOf({ relativePath: "README.md", title: "Docs README" })).toEqual([
      ...socialHead("https://routier.dev/README", "article", "Docs README | Routier", "Text."),
      ["meta", { name: "robots", content: "noindex, follow" }],
    ]);
  });
});
