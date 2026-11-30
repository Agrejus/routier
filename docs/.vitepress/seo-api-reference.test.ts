import { apiReferenceMeta } from "./seo-api-reference";

describe("apiReferenceMeta", () => {
  it("returns undefined outside the generated API reference", () => {
    expect(apiReferenceMeta("guides/live-queries.md", "Live Queries", "Summary.")).toBeUndefined();
  });

  it("returns undefined for a path that only contains the API reference folder", () => {
    expect(apiReferenceMeta("docs/reference/api/core/src/classes/A.md", "Class: A", "")).toBeUndefined();
  });

  it.each([
    ["core", "@routier/core"],
    ["datastore", "@routier/datastore"],
    ["plugins/angular", "@routier/angular"],
    ["plugins/blob", "@routier/blob-plugin"],
    ["plugins/browser-storage", "@routier/browser-storage-plugin"],
    ["plugins/dexie", "@routier/dexie-plugin"],
    ["plugins/encryption", "@routier/encryption"],
    ["plugins/file-system", "@routier/file-system-plugin"],
    ["plugins/lit", "@routier/lit"],
    ["plugins/memory", "@routier/memory-plugin"],
    ["plugins/mongodb", "@routier/mongodb-plugin"],
    ["plugins/mysql", "@routier/mysql-plugin"],
    ["plugins/otel", "@routier/otel-plugin"],
    ["plugins/postgresql", "@routier/postgresql-plugin"],
    ["plugins/pouchdb", "@routier/pouchdb-plugin"],
    ["plugins/react", "@routier/react"],
    ["plugins/replication", "@routier/replication-plugin"],
    ["plugins/solid", "@routier/solid"],
    ["plugins/sql-core", "@routier/sql-plugin-core"],
    ["plugins/sqlite", "@routier/sqlite-plugin"],
    ["plugins/svelte", "@routier/svelte"],
    ["plugins/tanstack-query", "@routier/tanstack-query"],
    ["plugins/vue", "@routier/vue"],
  ])("maps the %s folder to %s", (folder, packageName) => {
    expect(apiReferenceMeta(`reference/api/${folder}/src/README.md`, folder, "")?.title).toBe(
      `${packageName} API reference`,
    );
  });

  it("returns undefined for a symbol title with a prefix before the kind", () => {
    expect(apiReferenceMeta("reference/api/core/src/classes/A.md", "See Class: A", "")).toBeUndefined();
  });

  it("returns undefined for the API reference root", () => {
    expect(apiReferenceMeta("reference/api/README.md", "routier-collection", "")).toBeUndefined();
  });

  it.each([
    ["Function: useQuery()", "useQuery() function"],
    ["Class: AndBuilder", "AndBuilder class"],
    ["Abstract Class: Base", "Base abstract class"],
    ["Interface: Driver", "Driver interface"],
    ["Type Alias: LiveQuery()<T>", "LiveQuery()<T> type alias"],
    ["Variable: JSON_LIST_FROM", "JSON_LIST_FROM variable"],
    ["Enumeration: Mode", "Mode enumeration"],
    ["~~Function: expressionToWhereClause()~~", "expressionToWhereClause() function"],
  ])("names the package for %s", (title, symbol) => {
    expect(apiReferenceMeta("reference/api/plugins/react/src/functions/x.md", title, "")).toEqual({
      title: `${symbol} | @routier/react`,
      description: `API reference for the ${symbol} in @routier/react.`,
    });
  });

  it("appends the summary written before the first section to the description", () => {
    const markdown = "# Class: A\n\nBuilds things.\n\n## Type Parameters\n\n### T\n\nT";
    const meta = apiReferenceMeta("reference/api/core/src/classes/A.md", "Class: A", markdown);

    expect(meta?.description).toBe("API reference for the A class in @routier/core. Builds things.");
  });

  it("ignores prose inside sections", () => {
    const markdown = "# Class: A\n\nDefined in: x\n\n## Type Parameters\n\n### T\n\nT\n\n## Extends\n\nB";
    const meta = apiReferenceMeta("reference/api/core/src/classes/A.md", "Class: A", markdown);

    expect(meta?.description).toBe("API reference for the A class in @routier/core.");
  });

  it("keeps a level-three heading summary before the first section", () => {
    const markdown = "# Class: A\n\n### Note\n\nIntro.\n\n## Extends\n\nB";
    const meta = apiReferenceMeta("reference/api/core/src/classes/A.md", "Class: A", markdown);

    expect(meta?.description).toBe("API reference for the A class in @routier/core. Intro.");
  });

  it("truncates a long description", () => {
    const meta = apiReferenceMeta("reference/api/core/src/classes/A.md", "Class: A", `Intro ${"word ".repeat(60)}`);

    expect(meta?.description.endsWith("…")).toBe(true);
    expect(meta?.description.length).toBeLessThanOrEqual(160);
  });

  it("prefixes the namespace of a namespaced symbol", () => {
    const meta = apiReferenceMeta(
      "reference/api/core/src/namespaces/StandardTypedV1/interfaces/Props.md",
      "Interface: Props<Input, Output>",
      "",
    );

    expect(meta?.title).toBe("StandardTypedV1.Props<Input, Output> interface | @routier/core");
  });

  it("prefixes the innermost namespace of a nested namespaced symbol", () => {
    const meta = apiReferenceMeta(
      "reference/api/core/src/namespaces/Outer/namespaces/Inner/interfaces/Props.md",
      "Interface: Props",
      "",
    );

    expect(meta?.title).toBe("Inner.Props interface | @routier/core");
  });

  it("returns undefined for a symbol page with an unrecognised title", () => {
    expect(apiReferenceMeta("reference/api/core/src/classes/A.md", "Something else", "")).toBeUndefined();
  });

  it("describes a package index page", () => {
    expect(apiReferenceMeta("reference/api/datastore/src/README.md", "datastore/src", "")).toEqual({
      title: "@routier/datastore API reference",
      description:
        "API reference for @routier/datastore: every exported class, function, interface, type alias and variable, with signatures and source links.",
    });
  });

  it("labels a subpath index page", () => {
    const meta = apiReferenceMeta("reference/api/plugins/sqlite/src/d1/README.md", "plugins/sqlite/src/d1", "");

    expect(meta?.title).toBe("@routier/sqlite-plugin (d1) API reference");
  });

  it("falls back to the folder name for an unmapped package", () => {
    const meta = apiReferenceMeta("reference/api/plugins/new/src/README.md", "plugins/new/src", "");

    expect(meta?.title).toBe("plugins/new API reference");
  });
});
