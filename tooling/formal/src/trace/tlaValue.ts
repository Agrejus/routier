export type TlaValue =
    | { readonly kind: "string"; readonly value: string }
    | { readonly kind: "int"; readonly value: number }
    | { readonly kind: "bool"; readonly value: boolean }
    | { readonly kind: "seq"; readonly items: readonly TlaValue[] }
    | { readonly kind: "set"; readonly items: readonly TlaValue[] }
    | { readonly kind: "record"; readonly fields: Readonly<Record<string, TlaValue>> };

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const identifier = (name: string): string => {
    if (!IDENTIFIER.test(name)) {
        throw new Error(`not a TLA+ identifier: ${JSON.stringify(name)}`);
    }
    return name;
};

export const tla = {
    str: (value: string): TlaValue => ({ kind: "string", value }),
    int: (value: number): TlaValue => {
        if (!Number.isSafeInteger(value)) {
            throw new Error(`not a TLA+ integer: ${value}`);
        }
        return { kind: "int", value };
    },
    bool: (value: boolean): TlaValue => ({ kind: "bool", value }),
    seq: (items: readonly TlaValue[]): TlaValue => ({ kind: "seq", items }),
    set: (items: readonly TlaValue[]): TlaValue => ({ kind: "set", items }),
    record: (fields: Readonly<Record<string, TlaValue>>): TlaValue => {
        const names = Object.keys(fields);
        if (names.length === 0) {
            throw new Error("a TLA+ record needs at least one field");
        }
        names.forEach(identifier);
        return { kind: "record", fields };
    },
};

const quote = (value: string): string => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

export const renderTla = (value: TlaValue): string => {
    switch (value.kind) {
        case "string":
            return quote(value.value);
        case "int":
            return value.value < 0 ? `(${value.value})` : String(value.value);
        case "bool":
            return value.value ? "TRUE" : "FALSE";
        case "seq":
            return `<<${value.items.map(renderTla).join(", ")}>>`;
        case "set":
            return `{${[...new Set(value.items.map(renderTla))].sort().join(", ")}}`;
        case "record":
            return `[${Object.entries(value.fields).map(([name, field]) => `${name} |-> ${renderTla(field)}`).join(", ")}]`;
    }
};

export const tlaModule = (name: string, imports: readonly string[], definitions: Readonly<Record<string, TlaValue>>): string =>
    [
        `---- MODULE ${identifier(name)} ----`,
        ...(imports.length === 0 ? [] : [`EXTENDS ${imports.map(identifier).join(", ")}`]),
        ...Object.entries(definitions).map(([definition, value]) => `${identifier(definition)} == ${renderTla(value)}`),
        "====",
        "",
    ].join("\n");
