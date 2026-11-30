import { summarizeMarkdown, truncateDescription } from "./seo-summary";

type ApiReferenceMeta = {
  title: string;
  description: string;
};

const PACKAGE_NAMES: Record<string, string> = {
  core: "@routier/core",
  datastore: "@routier/datastore",
  "plugins/angular": "@routier/angular",
  "plugins/blob": "@routier/blob-plugin",
  "plugins/browser-storage": "@routier/browser-storage-plugin",
  "plugins/dexie": "@routier/dexie-plugin",
  "plugins/encryption": "@routier/encryption",
  "plugins/file-system": "@routier/file-system-plugin",
  "plugins/lit": "@routier/lit",
  "plugins/memory": "@routier/memory-plugin",
  "plugins/mongodb": "@routier/mongodb-plugin",
  "plugins/mysql": "@routier/mysql-plugin",
  "plugins/otel": "@routier/otel-plugin",
  "plugins/postgresql": "@routier/postgresql-plugin",
  "plugins/pouchdb": "@routier/pouchdb-plugin",
  "plugins/react": "@routier/react",
  "plugins/replication": "@routier/replication-plugin",
  "plugins/solid": "@routier/solid",
  "plugins/sql-core": "@routier/sql-plugin-core",
  "plugins/sqlite": "@routier/sqlite-plugin",
  "plugins/svelte": "@routier/svelte",
  "plugins/tanstack-query": "@routier/tanstack-query",
  "plugins/vue": "@routier/vue",
};

const MODULE_PATH = /^reference\/api\/((?:plugins\/)?[^/]+)\/src\/(.*)/;

const SYMBOL_TITLE = /^(Abstract Class|Class|Enumeration|Function|Interface|Type Alias|Variable): (.+)/;

const SYMBOL_FOLDERS = /(^|\/)(classes|enumerations|functions|interfaces|type-aliases|variables)\//;

const NAMESPACE_FOLDER = /(?:.*\/)?namespaces\/([^/]+)\/.*/;

const moduleMeta = (packageName: string, subpath: string): ApiReferenceMeta => {
  const label = subpath.length === 0 ? packageName : `${packageName} (${subpath})`;

  return {
    title: `${label} API reference`,
    description: `API reference for ${label}: every exported class, function, interface, type alias and variable, with signatures and source links.`,
  };
};

const symbolName = (rest: string, title: string): string => {
  const name = title.replace(SYMBOL_TITLE, "$2");

  return NAMESPACE_FOLDER.test(rest) ? `${rest.replace(NAMESPACE_FOLDER, "$1")}.${name}` : name;
};

const introSummary = (markdown: string): string | undefined => summarizeMarkdown(markdown.replace(/^## [\s\S]*/m, ""));

const symbolMeta = (
  packageName: string,
  rest: string,
  title: string,
  markdown: string,
): ApiReferenceMeta | undefined => {
  const plainTitle = title.replace(/~~/g, "");

  if (!SYMBOL_TITLE.test(plainTitle)) {
    return undefined;
  }

  const symbol = `${symbolName(rest, plainTitle)} ${plainTitle.replace(SYMBOL_TITLE, "$1").toLowerCase()}`;
  const lead = `API reference for the ${symbol} in ${packageName}.`;
  const summary = introSummary(markdown);

  return {
    title: `${symbol} | ${packageName}`,
    description: truncateDescription(summary == null ? lead : `${lead} ${summary}`),
  };
};

export const apiReferenceMeta = (
  relativePath: string,
  title: string,
  markdown: string,
): ApiReferenceMeta | undefined => {
  if (!MODULE_PATH.test(relativePath)) {
    return undefined;
  }

  const modulePath = relativePath.replace(MODULE_PATH, "$1");
  const packageName = PACKAGE_NAMES[modulePath] ?? modulePath;
  const rest = relativePath.replace(MODULE_PATH, "$2");

  if (SYMBOL_FOLDERS.test(rest)) {
    return symbolMeta(packageName, rest, title, markdown);
  }

  return moduleMeta(packageName, rest.replace(/\/?README\.md/, ""));
};
