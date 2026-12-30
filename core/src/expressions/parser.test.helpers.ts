import { s } from "../schema";
import { parseSelector, toExpression } from "./parser";
import { Call, Comparator, Expression, Filter, SerializedExpression, SerializedValue } from "./types";

export const probeSchema = s.define("parser_probe", {
    id: s.string().key(),
    name: s.string(),
    other: s.string(),
    price: s.number(),
    active: s.boolean(),
    when: s.date(),
    tags: s.array(s.string()),
    meta: s.object({ a: s.string() }),
    doc: s.file(),
    vec: s.vector(3),
}).compile();

export type ProbeParams = Record<string, SerializedValue | Record<string, SerializedValue>>;

export const fromSource = (source: string): Filter<object> => {
    const filter: Filter<object> = () => true;
    filter.toString = () => source;
    return filter;
};

export const treeOf = (source: string, params?: ProbeParams): SerializedExpression =>
    Expression.toJson(params === undefined
        ? toExpression(probeSchema, fromSource(source))
        : toExpression(probeSchema, fromSource(source), params));

export const property = (path: string): SerializedExpression => ({ type: "property", path });

export const value = (literal: SerializedValue): SerializedExpression => ({ type: "value", value: literal });

export const call = (name: Call, expression: SerializedExpression, args: SerializedExpression[] = []): SerializedExpression =>
    ({ type: "call", call: name, expression, arguments: args });

export const compare = (
    comparator: Comparator,
    left: SerializedExpression,
    right: SerializedExpression,
    flags: { negated?: boolean, strict?: boolean } = {}
): SerializedExpression =>
    ({ type: "comparator", comparator, negated: flags.negated ?? false, strict: flags.strict ?? false, left, right });

export const strictEquals = (path: string, literal: SerializedValue): SerializedExpression =>
    compare("equals", property(path), value(literal), { strict: true });

export const isTrue = (path: string): SerializedExpression => strictEquals(path, true);

export const both = (left: SerializedExpression, right: SerializedExpression): SerializedExpression =>
    ({ type: "operator", operator: "&&", left, right });

export const either = (left: SerializedExpression, right: SerializedExpression): SerializedExpression =>
    ({ type: "operator", operator: "||", left, right });

export const refused = (reason: string): SerializedExpression =>
    ({ type: "not-parsable", reason: `Unsupported expression format: ${reason}` });

export const refusedWith = (reason: string): SerializedExpression => ({ type: "not-parsable", reason });

export const variableRefusal = (name: string): string =>
    `Cannot derive value from variable, please pass parameters into the expression.\n\nExample: .where(([x, params]) => x.id === params.id, { id: someVar.id })\nIssue At: ${name}`;

export const paramPathRefusal = (path: string, params: string): string =>
    `Cannot find path in params for .where(). Make sure parameters are not used inline.\r\nPath: ${path}, Params: ${params}`;

export type SelectedSummary =
    | { kind: "value", property: string | null, reads: string[], isDirectProperty: boolean }
    | { kind: "object", fields: { name: string, property: string | null, reads: string[], isDirectProperty: boolean }[] }
    | { kind: "not-parsable", reason: string };

export const selectionOf = (source: string): SelectedSummary => {
    const parsed = parseSelector(probeSchema, fromSource(source));

    if (parsed.kind === "not-parsable") {
        return parsed;
    }

    if (parsed.kind === "value") {
        return {
            kind: "value",
            property: parsed.value.property?.getAssignmentPath() ?? null,
            reads: parsed.value.reads.map(read => read.getAssignmentPath()),
            isDirectProperty: parsed.value.isDirectProperty
        };
    }

    return {
        kind: "object",
        fields: parsed.fields.map(field => ({
            name: field.name,
            property: field.property?.getAssignmentPath() ?? null,
            reads: field.reads.map(read => read.getAssignmentPath()),
            isDirectProperty: field.isDirectProperty
        }))
    };
};
