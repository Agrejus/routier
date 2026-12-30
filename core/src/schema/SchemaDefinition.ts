import { SchemaFunction } from './table/SchemaFunction';
import { SchemaTransform } from './table/SchemaTransform';
import { SchemaComputed } from './table/SchemaComputed';
import { SchemaBase } from "./property/base/SchemaBase";
import { PropertyInfo } from './PropertyInfo';
import { CodeBuilder, FunctionBuilder, SlotBlock } from '../codegen';
import { EnrichmentHandlerBuilder } from '../codegen/handlers/EnrichmentHandlerBuilder';
import { MergeHandlerBuilder } from '../codegen/handlers/MergeHandlerBuilder';
import { PrepareHandlerBuilder } from '../codegen/handlers/PrepareHandlerBuilder';
import { StripHandlerBuilder } from '../codegen/handlers/StripHandlerBuilder';
import { CloneHandlerBuilder } from '../codegen/handlers/CloneHandlerBuilder';
import { CompareHandlerBuilder } from '../codegen/handlers/CompareHandlerBuilder';
import { DeserializeHandlerBuilder } from '../codegen/handlers/DeserializeHandlerBuilder';
import { HashTypeHandlerBuilder } from '../codegen/handlers/HashTypeHandlerBuilder';
import { IdSelectorHandlerBuilder } from '../codegen/handlers/IdSelectorHandlerBuilder';
import { HashHandlerBuilder } from '../codegen/handlers/HashHandlerBuilder';
import { EnableChangeTrackingHandlerBuilder } from '../codegen/handlers/EnableChangeTrackingHandlerBuilder';
import { FreezeHandlerBuilder } from '../codegen/handlers/FreezeHandlerBuilder';
import { SchemaError } from '../errors/SchemaError';
import { SerializeHandlerBuilder } from "../codegen/handlers/SerializeHandlerBuilder";
import { hash, logger } from "../utilities";
import { CollectionName, CompiledSchema, CompiledSchemaCore, CompiledSchemaWithMetadata, GetHashTypeFunction, HashFunction, HashType, IdType, Index, InferCreateType, InferType, Prepare, Preprocess, SchemaId, SchemaTypes, SetProperties, PropertyTransform } from './types';
import { DeepPartial } from '../types';
import { SchemaSubscription, SchemaSubscriptionOptions } from './communication/broadcast';
import { CompareIdsHandlerBuilder } from '../codegen/handlers/CompareIdsHandlerBuilder';
import { StandardJSONSchemaV1, createStandardJsonSchemaProps, rehydrateSchemaFromJsonString } from './utils/standardJsonSchema';
import { SetHandlerBuilder } from '../codegen/handlers';
import { createChangeTracker } from './changeTracker';
import { findEtagProperty } from './utils/etagProperty';
import { assertNoObjectIdentity } from './utils/objectIdentity';
import { hasNestedElements, isArrayValued } from './utils/propertyKind';
import { createFunctionSource, FunctionSource } from './generatedFunctions';

function assertPropertyHandled(generatorName: string, property: PropertyInfo<any>, result: unknown): asserts result is {} {
    if (result == null) {
        throw new Error(`Schema compilation failed: no '${generatorName}' code generator handles property '${property.getAssignmentPath()}' (type: ${property.type}). Add a handler for this property shape or mark it not applicable in the ${generatorName} chain.`);
    }
}

export class SchemaDefinition<T extends {}> extends SchemaBase<T, any> {

    instance: T;
    type = SchemaTypes.Definition;
    collectionName: CollectionName;
    private _functionSource: FunctionSource;

    constructor(collectionName: CollectionName, schema: T) {
        super();
        this.collectionName = collectionName;
        this._functionSource = createFunctionSource(collectionName);
        this.instance = schema;
        this.isNullable = false;
        this.isOptional = false;
    }

    /**
     * Creates a SchemaDefinition from a JSON string containing a JSON Schema.
     * Parses the JSON string, rehydrates the schema structure, and compiles it.
     * 
     * @param jsonString - The JSON string containing the JSON Schema (typically from `schema['~standard'].jsonSchema.input()` or `output()`)
     * @param collectionName - Optional collection name override (if not present in JSON Schema metadata)
     * @returns A compiled schema ready to use
     * @throws Error if the JSON string is invalid or doesn't contain a valid JSON Schema
     * 
     * @example
     * ```typescript
     * // Serialize a schema to JSON
     * const jsonSchema = mySchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
     * const jsonString = JSON.stringify(jsonSchema);
     * 
     * // Rehydrate from JSON string
     * const rehydratedSchema = SchemaDefinition.fromJson(jsonString);
     * // Schema is already compiled and ready to use
     * ```
     */
    static fromJson(jsonString: string, collectionName?: string): CompiledSchema<any> {
        const schemaDefinition = rehydrateSchemaFromJsonString(jsonString, collectionName);
        return schemaDefinition.compile();
    }

    /**
     * Standard JSON Schema V1 implementation.
     * Provides JSON Schema conversion for Routier schemas.
     */
    get '~standard'(): StandardJSONSchemaV1.Props<InferCreateType<T>, InferType<T>> {
        const schema = this.compile();

        return createStandardJsonSchemaProps(schema);
    }

    private createReturnFunction<TResult>(builder: CodeBuilder): TResult {
        const body = builder.toString();
        try {
            return this._functionSource.compile([], `return ${body}`) as TResult;
        } catch (e) {
            logger.error(`Error compiling schema function.  Function Body: ${body}`)
            throw e;
        }
    }

    /**
     * Compiles `builder` into a function taking `fnArgs`.
     *
     * A builder with bindings is compiled one level out: an outer function whose parameters are
     * the bindings, called once here with their values, returns the function that is kept. The
     * bound values become closure variables of that function, so the per-call cost is a context
     * read rather than anything resolved by name.
     */
    private createFunction<TResult>(builder: CodeBuilder, ...fnArgs: string[]): TResult {
        const body = builder.toString();
        const bindings = builder.getBindings();

        try {
            if (bindings.length === 0) {
                return this._functionSource.compile(fnArgs, body) as TResult;
            }

            const outer = this._functionSource.compile(bindings.map(w => w.name), `return function(${fnArgs.join(", ")}) {\n${body}\n}`);

            return outer(...bindings.map(w => w.value)) as TResult;
        } catch (e) {
            logger.error(`Error compiling schema function.  Function Body: ${body}`)
            throw e;
        }
    }

    modify<R>(builder: (d: {
        function: <UU, I = never>(fn: (entity: InferType<CompiledSchema<T>>, collectionName: CollectionName, injected: I) => UU, injected?: I) => SchemaFunction<UU, I, "unmapped">;
        computed: <UU, I = never>(fn: (entity: InferType<CompiledSchema<T>>, collectionName: CollectionName, injected: I) => UU, injected?: I) => SchemaComputed<UU, I, "computed" | "unmapped">;
        /**
         * Replaces a property with a transformed version of itself.
         *
         * `computed` derives a value one way and cannot come back. A transform declares both
         * directions, so the property keeps its type and only its STORED form changes.
         *
         * ```ts
         * .modify(x => ({
         *     ssn: x.transform(s.string(), {
         *         to:   (value, keys) => myEncrypt(value, keys),
         *         from: (text,  keys) => myDecrypt(text,  keys),
         *         stores: SchemaTypes.String,
         *     }, myKeys),
         * }))
         * ```
         *
         * `to` and `from` may be async and are held as live references, so they can close
         * over whatever they need. `injected` is there for when passing it explicitly reads
         * better than capturing it.
         */
        transform: <UU>(transform: PropertyTransform<UU>) => SchemaTransform<UU>;
    }) => R) {

        const b = {
            function: <UU, I = never>(fn: (entity: InferType<CompiledSchema<T>>, collectionName: CollectionName, injected?: I) => UU, injected?: I) => new SchemaFunction<UU, I, "unmapped">(fn as any, injected),
            computed: <UU, I = never>(fn: (entity: InferType<CompiledSchema<T>>, collectionName: CollectionName, injected?: I) => UU, injected?: I) => new SchemaComputed<UU, I, "computed" | "unmapped">(fn as any, injected),
            transform: <UU>(transform: PropertyTransform<UU>) => new SchemaTransform<UU>(transform)
        }

        const r = builder(b) as Record<string, unknown>;

        /**
         * A transform replaces the property it was assigned to, so it is bound here rather
         * than being handed its own property to repeat. `.modify()` already knows which one
         * is meant — it is the key.
         */
        for (const [name, value] of Object.entries(r)) {
            if (value instanceof SchemaTransform) {
                const underlying = (this.instance as Record<string, unknown>)[name];

                if (underlying == null) {
                    throw new Error(
                        `transform() was assigned to '${name}', which is not a property of ` +
                        `'${this.collectionName}'. A transform replaces an existing property; ` +
                        'to add a new one, use computed().'
                    );
                }

                value.bindTo(underlying as never);
            }
        }

        return new SchemaDefinition<R & T>(this.collectionName, { ...this.instance, ...r } as R & T);
    }

    private _iterate(
        instance: SchemaBase<any, any>,
        callback: (property: PropertyInfo<any>) => void
    ) {
        const explore: {
            path: string | null;
            instance:
            | SchemaBase<any, any>
            | { [key: string]: SchemaBase<any, any> };
            parents: {
                schema: { [key: string]: SchemaBase<any, any> };
                propertyInfo: PropertyInfo<any>;
            }[];
            propertyInfo: PropertyInfo<any> | null;
        }[] = [
                { path: null, instance, parents: [], propertyInfo: null }
            ];
        const properties: PropertyInfo<any>[] = [];

        for (let i = 0; i < explore.length; i++) {
            const item = explore[i];

            if (item.instance.type === SchemaTypes.Definition) {
                explore.push({
                    path: null,
                    instance: item.instance.instance,
                    parents: [],
                    propertyInfo: null
                });
                continue;
            }

            const instanceObj = item.instance as {
                [key: string]: SchemaBase<any, any>;
            };
            for (const key in instanceObj) {
                const propertyInstance = instanceObj[key] as SchemaBase<any, any>;
                const previousParent =
                    item.parents.length === 0
                        ? null
                        : item.parents[item.parents.length - 1].propertyInfo;

                if (propertyInstance.type === SchemaTypes.Object) {
                    const propertyInfo = new PropertyInfo<any>(
                        propertyInstance,
                        key,
                        previousParent
                    );
                    explore.push({
                        path: [item.path, key].filter((w) => w != null).join("."),
                        instance: propertyInstance.instance,
                        parents: [
                            ...item.parents,
                            { schema: instanceObj, propertyInfo: propertyInfo }
                        ],
                        propertyInfo
                    });

                    if (previousParent === null) {
                        properties.push(propertyInfo);
                        continue;
                    }

                    previousParent.children.push(propertyInfo);
                    continue;
                }

                const childPrimitivePropertyInfo = new PropertyInfo<any>(
                    (item.instance as any)[key],
                    key,
                    previousParent
                );
                if (previousParent === null) {
                    properties.push(childPrimitivePropertyInfo);
                    continue;
                }

                previousParent.children.push(childPrimitivePropertyInfo);
            }
        }

        // Recursively trigger callbacks on properties and their children
        function recursiveCallback(prop: PropertyInfo<any>) {
            callback(prop);
            for (let i = 0; i < prop.children.length; i++) {
                recursiveCallback(prop.children[i]);
            }
        }

        for (let i = 0; i < properties.length; i++) {
            recursiveCallback(properties[i]);
        }
    }

    compile<TMetadata>(metadata: TMetadata): CompiledSchemaWithMetadata<T, TMetadata>
    compile(): CompiledSchema<T>;
    compile<TMetadata>(metadata?: TMetadata): CompiledSchema<T> | CompiledSchemaWithMetadata<T, TMetadata> {

        try {
            const properties: PropertyInfo<T>[] = [];
            const propertyMap: Map<string, PropertyInfo<T>> = new Map<string, PropertyInfo<T>>();

            const enrichmentHandlerBuilder = new EnrichmentHandlerBuilder();
            const mergeHandlerFactory = new MergeHandlerBuilder();
            const prepareHandlerBuilder = new PrepareHandlerBuilder();
            const stripHandlerBuilder = new StripHandlerBuilder();
            const cloneHandlerBuilder = new CloneHandlerBuilder();
            const compareHandlerBuilder = new CompareHandlerBuilder();
            const deserializeHandlerBuilder = new DeserializeHandlerBuilder();
            const hashTypeHandlerBuilder = new HashTypeHandlerBuilder();
            const idSelectorHandlerBuilder = new IdSelectorHandlerBuilder();
            const hashHandlerBuilder = new HashHandlerBuilder();
            const enableChangeTrackingHandlerBuilder = new EnableChangeTrackingHandlerBuilder();
            const freezeHandlerBuilder = new FreezeHandlerBuilder();
            const serializeHandlerBuilder = new SerializeHandlerBuilder();
            const compareIdsHandlerBuilder = new CompareIdsHandlerBuilder();
            const setHandlerBuilder = new SetHandlerBuilder();

            const enricher = enrichmentHandlerBuilder.build();
            const merge = mergeHandlerFactory.build();
            const prepare = prepareHandlerBuilder.build();
            const strip = stripHandlerBuilder.build();
            const clone = cloneHandlerBuilder.build();
            const compare = compareHandlerBuilder.build();
            const deserialize = deserializeHandlerBuilder.build();
            const hashTypeHandler = hashTypeHandlerBuilder.build();
            const idSelectorHandler = idSelectorHandlerBuilder.build();
            const hashHandler = hashHandlerBuilder.build();
            const enableChangeTrackingHandler = enableChangeTrackingHandlerBuilder.build();
            const freezeHandler = freezeHandlerBuilder.build();
            const serializeHandler = serializeHandlerBuilder.build();
            const preprocessSerializeHandler = serializeHandlerBuilder.build({ skipPreparedRoots: true });
            const compareIdsHandler = compareIdsHandlerBuilder.build();
            const setHandlerHanlder = setHandlerBuilder.build();

            // Handed to the generated functions as a value, never embedded as source and called
            // by name — a minifier renames the declaration and breaks every schema (#40).
            const trackedObjects = new Set<string>();
            const trackedArrays = new Set<string>();
            const trackedArraysOfNested = new Set<string>();
            const changeTracker = createChangeTracker({ objects: trackedObjects, arrays: trackedArrays, arraysOfNested: trackedArraysOfNested });

            const changeTrackingCodeBuilder = new CodeBuilder();
            changeTrackingCodeBuilder.bind(changeTracker, "enableChangeTracking");
            // Nested proxies are installed by assigning through already-proxied parents;
            // pause tracking during setup so those writes don't register as changes
            changeTrackingCodeBuilder.slot("pause").raw('\tconst hadTracking = entity.__tracking__ != null;\n\tif (!hadTracking) { Object.defineProperty(entity, "__tracking__", { value: { changes: {}, isDirty: false, original: {}, isPaused: false }, configurable: true, writable: true, enumerable: false }); }\n\tconst wasPaused = entity.__tracking__.isPaused;\n\tentity.__tracking__.isPaused = true;');
            changeTrackingCodeBuilder.slot("assignment");
            // Tracking metadata is created lazily on the first real write; only restore
            // what already existed, never leave the bootstrap behind.
            //
            // Cleared by redefining the property, not by `delete`. `delete` moves the object
            // into V8 dictionary mode permanently — it never returns to fast properties, so
            // every later read of every property on the entity pays a dictionary lookup,
            // measured at ~43% slower reads.
            //
            // defineProperty rather than plain assignment because `entity` here is whatever
            // the caller passed, and enableChangeTracking is public API, so it may already be
            // a change-tracking proxy. That proxy's set trap answers writes to `__tracking__`
            // with a bare `return true` and drops them, which would leave this bootstrap
            // behind. The handler defines no defineProperty trap, so this reaches the target,
            // and repeating the descriptor keeps the property non-enumerable.
            changeTrackingCodeBuilder.slot("return").raw('\tif (hadTracking) { entity.__tracking__.isPaused = wasPaused; } else { delete entity.__tracking__; }\n\treturn enableChangeTracking(entity);');

            const freezeCodeBuilder = new CodeBuilder();
            freezeCodeBuilder.slot("assignment");
            freezeCodeBuilder.slot("return").raw('\treturn Object.freeze(entity);');

            const declaredProperties: PropertyInfo<T>[] = [];
            this._iterate(this, property => { declaredProperties.push(property); });
            assertNoObjectIdentity(declaredProperties, this.collectionName);
            const plainPrimitiveTypes = new Set<SchemaTypes>([SchemaTypes.String, SchemaTypes.Number, SchemaTypes.Boolean]);
            const isPlainPrimitiveSchema = declaredProperties.every(property => plainPrimitiveTypes.has(property.type));

            const enricherCodeBuilder = new CodeBuilder();

            const enricherFunctionRoot = enricherCodeBuilder.factory("factory", { name: "factory" }).parameters(
                { name: "collectionName", value: this.collectionName },
                { name: "changeTracker", value: changeTracker }
            );
            const enricherFunctionBody = enricherFunctionRoot.function(undefined, { name: "function" }).parameters("entity", "changeTrackingType").return();

            enricherFunctionBody.slot("enableChangeTracking")
                .variable("enableChangeTracking")
                .value('changeTrackingType === "proxy" ? changeTracker : e => e');

            enricherFunctionBody.slot("append");
            enricherFunctionBody.slot("enriched");
            // Nested proxies are installed by assigning through already-proxied parents;
            // pause tracking during setup so those writes don't register as changes.
            // Non-enumerable: computed properties run after this and may JSON.stringify
            // the entity (e.g. content-hash ids) — the bootstrap must not change their input
            enricherFunctionBody.raw(isPlainPrimitiveSchema
                ? '\tif (changeTrackingType === "proxy") { Object.defineProperty(enriched, "__tracking__", { value: undefined, configurable: true, writable: true, enumerable: false }); }'
                : '\tif (changeTrackingType === "proxy") { Object.defineProperty(enriched, "__tracking__", { value: { changes: {}, isDirty: false, original: {}, isPaused: true }, configurable: true, writable: true, enumerable: false }); }');
            enricherFunctionBody.slot("assignment");
            enricherFunctionBody.slot("ifs");
            enricherFunctionBody.slot("tracking").if('changeTrackingType === "immutable"', { name: "freeze" });
            // The paused bootstrap tracking is removed rather than unpaused: tracking
            // metadata is created lazily on the first real write, and callers assert
            // an untouched entity carries none. Proxy mode recreates it on the first
            // tracked write (see defect #2).
            //
            // Cleared by assignment rather than `delete`, because `delete` drops the entity
            // into V8 dictionary mode for the rest of its life — and this line runs on EVERY
            // entity that comes off a read. Assignment keeps the non-enumerable descriptor
            // installed above, so the property still stays out of Object.keys and JSON.
            //
            // The condition is now "proxy" rather than "not immutable", which is the same set
            // of entities in practice: `enriched` is a fresh object literal built from schema
            // properties, so ONLY the proxy branch above ever puts `__tracking__` on it. Under
            // `delete` the wider condition was harmless because deleting an absent property is
            // a no-op; under assignment it would CREATE an enumerable `__tracking__` on every
            // diff- and readonly-tracked entity and leak it into persistence. Defect #16's
            // stray `{ isPaused: false }` residue stays fixed — nothing is left behind here.
            enricherFunctionBody.raw(isPlainPrimitiveSchema
                ? '\treturn enableChangeTracking(enriched);'
                : '\tif (changeTrackingType === "proxy") { enriched.__tracking__ = undefined; }\n\treturn enableChangeTracking(enriched);');

            const preprocessCodeBuilder = new CodeBuilder();
            preprocessCodeBuilder.slot("main");
            preprocessCodeBuilder.slot("return").raw(`     return result;`);

            const postprocessCodeBuilder = new CodeBuilder();
            postprocessCodeBuilder.slot("main");
            postprocessCodeBuilder.slot("return").raw(`     return result;`);

            const setCodeBuilder = new CodeBuilder();
            setCodeBuilder.slot("assignments");
            setCodeBuilder.slot("ifs");

            const mergeCodeBuilder = new CodeBuilder();

            const mergeFunctionRoot = mergeCodeBuilder.factory("factory", { name: "factory" }).parameters({ name: "collectionName", value: this.collectionName });
            const mergeFunctionBody = mergeFunctionRoot.function(undefined, { name: "function" }).parameters("destination", "source").return();

            mergeFunctionBody.raw(`let tracking = destination.__tracking__;
    let installedTrackingBootstrap = false;
    if (tracking == null) {
        tracking = {};
        Object.defineProperty(destination, "__tracking__", { value: tracking, configurable: true, writable: true, enumerable: false });
        installedTrackingBootstrap = true;
    }
    tracking.isPaused = true;`);
            mergeFunctionBody.slot("assignments");
            mergeFunctionBody.slot("ifs");
            mergeFunctionBody.slot("return").raw(`
    if (installedTrackingBootstrap === true) {
        delete destination.__tracking__;
    } else {
        tracking.isPaused = false;
    }

    return destination;`);

            const prepareCodeBuilder = new CodeBuilder();
            prepareCodeBuilder.slot("result").assign("const result", { name: "variable" }).object({ name: "object" });
            prepareCodeBuilder.slot("assignments");
            prepareCodeBuilder.slot("return").raw(`     return result;`);

            const stripCodeBuilder = new CodeBuilder();
            stripCodeBuilder.slot("result").assign("const result", { name: "variable" }).object({ name: "object" });
            stripCodeBuilder.slot("return").raw(`     return result;`);

            const cloneCodeBuilder = new CodeBuilder();
            cloneCodeBuilder.slot("result").raw("const result = {};");;
            cloneCodeBuilder.slot("assignments");
            cloneCodeBuilder.slot("if");
            cloneCodeBuilder.slot("return").raw(`     return result;`);

            const compareCodeBuilder = new CodeBuilder();
            compareCodeBuilder.slot("result");
            compareCodeBuilder.slot("return").raw(`     return result;`);

            const compareIdsCodeBuilder = new CodeBuilder();
            compareIdsCodeBuilder.slot("ifs");
            compareIdsCodeBuilder.slot("return").raw(`     return true;`);

            const deserializeCodeBuilder = new CodeBuilder();
            deserializeCodeBuilder.slot("functions");
            deserializeCodeBuilder.slot("result");
            deserializeCodeBuilder.slot("if");
            deserializeCodeBuilder.slot("return").raw(`     return entity;`);

            const serializeCodeBuilder = new CodeBuilder();
            serializeCodeBuilder.slot("result").raw("const result = {};");
            serializeCodeBuilder.slot("assignments");
            serializeCodeBuilder.slot("functions");
            serializeCodeBuilder.slot("if");
            serializeCodeBuilder.slot("return").raw(`     return result;`);

            const preprocessSerializeCodeBuilder = new CodeBuilder();
            preprocessSerializeCodeBuilder.slot("assignments");
            preprocessSerializeCodeBuilder.slot("functions");
            preprocessSerializeCodeBuilder.slot("if");

            const idSelectorCodeBuilder = new CodeBuilder();
            idSelectorCodeBuilder.slot("result");
            idSelectorCodeBuilder.slot("return").raw(`     return result;`);

            const hashTypeCodeBuilder = new CodeBuilder();
            hashTypeCodeBuilder.slot("ifs");
            hashTypeCodeBuilder.slot("return").raw(`     return "Ids";`);

            const hashCodeBuilder = new CodeBuilder();
            hashCodeBuilder.slot("functions").raw(`
    function stringifyDate(d) {

        if (d == null) {
            return "";
        }

        if (typeof d === "string") {
            return d;
        }

        if (d.getTime != null) {
            return "" + d.getTime();
        }

        return d.toString();
    } 
`);
            const hashCodeBuilderIfBlock = hashCodeBuilder.if(`type === "Ids"`, { name: "hash-id-if" });
            hashCodeBuilderIfBlock.slot("if-body");
            hashCodeBuilderIfBlock.appendBody("return result");
            hashCodeBuilder.slot("hash-object-return");
            hashCodeBuilder.raw(`   return result;`)

            const idProperties: PropertyInfo<any>[] = [];
            const allPropertyNamesAndPaths: string[] = [];
            let hashType: HashType = HashType.Ids;
            let hasIdentities = false;
            let hasIdentityKeys = false;

            this._iterate(this, (property) => {

                properties.push(property);

                const declaredPath = [...property.getParentPathArray(), property.name].join(".");

                if (property.type === SchemaTypes.Object) {
                    trackedObjects.add(declaredPath);
                }

                if (isArrayValued(property.type)) {
                    trackedArrays.add(declaredPath);
                }

                if (isArrayValued(property.type) && hasNestedElements(property.innerSchema?.type)) {
                    trackedArraysOfNested.add(declaredPath);
                }
                propertyMap.set(property.id, property);
                allPropertyNamesAndPaths.push(property.getSelectrorPath({ parent: "entity" }));

                if (property.isIdentity === true) {
                    hasIdentities = true;
                }

                if (property.isKey === true) {
                    idProperties.push(property);
                }

                if (property.isKey === true && property.isIdentity === true) {
                    hasIdentityKeys = true;
                }

                // Every chain must claim every property.  A null return means no
                // handler matched, and silently omitting the property from the
                // generated function corrupts data — fail the compile instead.
                assertPropertyHandled("enrich", property, enricher.handle(property, enricherCodeBuilder));
                assertPropertyHandled("merge", property, merge.handle(property, mergeCodeBuilder));
                assertPropertyHandled("prepare", property, prepare.handle(property, prepareCodeBuilder));
                assertPropertyHandled("strip", property, strip.handle(property, stripCodeBuilder));
                assertPropertyHandled("clone", property, clone.handle(property, cloneCodeBuilder));
                assertPropertyHandled("compare", property, compare.handle(property, compareCodeBuilder));
                assertPropertyHandled("deserialize", property, deserialize.handle(property, deserializeCodeBuilder));
                assertPropertyHandled("serialize", property, serializeHandler.handle(property, serializeCodeBuilder))
                assertPropertyHandled("preprocess", property, preprocessSerializeHandler.handle(property, preprocessSerializeCodeBuilder));
                assertPropertyHandled("hashType", property, hashTypeHandler.handle(property, hashTypeCodeBuilder));
                assertPropertyHandled("idSelector", property, idSelectorHandler.handle(property, idSelectorCodeBuilder));
                assertPropertyHandled("hash", property, hashHandler.handle(property, hashCodeBuilder));
                assertPropertyHandled("enableChangeTracking", property, enableChangeTrackingHandler.handle(property, changeTrackingCodeBuilder));
                assertPropertyHandled("freeze", property, freezeHandler.handle(property, freezeCodeBuilder));
                assertPropertyHandled("compareIds", property, compareIdsHandler.handle(property, compareIdsCodeBuilder));
                assertPropertyHandled("set", property, setHandlerHanlder.handle(property, setCodeBuilder));
            });

            if (idProperties.length === 0) {
                throw new Error(`Schema must have a key.  Use .key() to mark a property as a key.  Collection Name: ${this.collectionName}`)
            }

            const etagProperty = findEtagProperty(properties, this.collectionName);

            /**
             * The two things `.searchable()` cannot express in its own type.
             *
             * It is NOT checked here that the property is a string. The builder gates that:
             * `searchable()` exists on `SchemaString`, and on `SchemaOptional`/`SchemaNullable`
             * only when their `instance` is a string, so `s.number().optional().searchable()`
             * does not compile. A builder that offers a method and then throws has gated
             * nothing.
             *
             * A string nested in an `s.object()` does type-check, and cannot be indexed: v1
             * keys index rows by a ROOT property name, so a nested one has nowhere to be
             * recorded. Rejected rather than ignored — a silently unindexed property returns no
             * rows for a query the caller believes is covered.
             *
             * A property NAME longer than 100 characters breaks the index key's length budget.
             * The key is `${term}|${field}|${sourceId}` in a column declared `VARCHAR(255)`, and
             * the field name is the only unbounded part of it. See "The index collection" in
             * specs/full-text-search.md.
             */
            for (let i = 0; i < properties.length; i++) {
                const property = properties[i];

                if (property.isSearchable === false) {
                    continue;
                }

                if (property.parent != null) {
                    throw new Error(
                        `searchable() is declared on '${property.getAssignmentPath()}', which is nested inside another property. ` +
                        `Full-text search indexes root-level string properties only.  Collection Name: ${this.collectionName}`
                    );
                }

                if (property.name.length > 100) {
                    throw new Error(
                        `searchable() is declared on '${property.name}', whose name is ${property.name.length} characters. ` +
                        `A searchable property name must be 100 characters or fewer, so the search index key fits its column.  ` +
                        `Collection Name: ${this.collectionName}`
                    );
                }

                // The index key is `${term}|${field}|${sourceId}`, and it is only unambiguous
                // because no part of it can contain the separator. The default tokenizer cannot
                // emit one — it splits on anything that is not a letter or digit — so the field
                // name is the only piece that could.
                if (property.name.includes("|")) {
                    throw new Error(
                        `searchable() is declared on '${property.name}', whose name contains '|'. ` +
                        `That character separates the parts of a search index key and cannot appear in a field name.  ` +
                        `Collection Name: ${this.collectionName}`
                    );
                }
            }

            const enrichParams = enricherFunctionRoot.getParameters();
            const mergeParams = mergeFunctionRoot.getParameters();

            const enrichGenerator = this.createReturnFunction<Function>(enricherCodeBuilder);
            const mergeGenerator = this.createReturnFunction<Function>(mergeCodeBuilder);

            // After enricher is used, we modify it to be deserialize and enrich
            enricherFunctionBody.get<SlotBlock>("append").insert(deserializeCodeBuilder.get<SlotBlock>("functions"));
            enricherFunctionBody.get<SlotBlock>("append").insert(deserializeCodeBuilder.get<SlotBlock>("result"));
            enricherFunctionBody.get<SlotBlock>("append").insert(deserializeCodeBuilder.get<SlotBlock>("if"));
            enricherFunctionRoot.replace("function", new FunctionBuilder(undefined).parameters("unserialized", "changeTrackingType").return());
            // The deserialize slots moved in above call the deserializers bound on their own builder
            enricherFunctionRoot.parameters(...deserializeCodeBuilder.getBindings());

            const postProcessGenerator = this.createReturnFunction<Function>(enricherCodeBuilder);
            const postProcessParams = enricherFunctionRoot.getParameters();

            // Combine prepare and serialize
            preprocessCodeBuilder.get<SlotBlock>("main").insert(prepareCodeBuilder.get<SlotBlock>("result"));
            preprocessCodeBuilder.get<SlotBlock>("main").insert(prepareCodeBuilder.get<SlotBlock>("assignments"));

            preprocessCodeBuilder.get<SlotBlock>("main").insert(preprocessSerializeCodeBuilder.get<SlotBlock>("assignments"));
            preprocessCodeBuilder.get<SlotBlock>("main").insert(preprocessSerializeCodeBuilder.get<SlotBlock>("functions"));
            preprocessCodeBuilder.get<SlotBlock>("main").insert(preprocessSerializeCodeBuilder.get<SlotBlock>("if"));

            // Likewise the serialize slots call the serializers bound on the serialize builder
            const preprocessSerializeBindings = preprocessSerializeCodeBuilder.getBindings();

            for (let i = 0; i < preprocessSerializeBindings.length; i++) {
                preprocessCodeBuilder.bind(preprocessSerializeBindings[i].value, preprocessSerializeBindings[i].name);
            }

            const getIdsFunction = this.createFunction<(entity: InferType<T>) => [IdType]>(idSelectorCodeBuilder, "entity");
            const getHashTypeFunction = this.createFunction<GetHashTypeFunction<T>>(hashTypeCodeBuilder, "entity");
            const prepareFunction = this.createFunction<Prepare<T>>(prepareCodeBuilder, "entity");
            const cloneFunction = this.createFunction<(entity: InferType<T>) => InferType<T>>(cloneCodeBuilder, "entity");

            /**
             * `clone`, but for records that are still in the STORAGE shape.
             *
             * Built on first use rather than at compile time. Generating it costs a full pass over
             * the property tree plus a `Function` compile, and only stores that hold records in
             * storage shape ever ask for it, so a schema that is never read through one pays
             * nothing. After the first call it is the same generated function as `clone`.
             */
            let storageCloneFunction: ((entity: InferType<T>) => InferType<T>) | null = null;
            const ensureStorageClone = (): (entity: InferType<T>) => InferType<T> => {

                if (storageCloneFunction == null) {
                    const storageCloneCodeBuilder = new CodeBuilder();

                    // Undeclared columns are carried across; declared ones are left to the
                    // generated deep-copy code below. This is the one place this differs from
                    // `clone`, and both halves of it matter.
                    //
                    // Carrying them at all: a stored record can hold columns the schema never
                    // declared, and this copier replaces `structuredClone`, which kept them.
                    // ConcurrencyDbPlugin depends on exactly that — it appends a synthetic
                    // `__version` property carrying a `from` name for the express purpose of
                    // pushing reads onto this path, so its hidden column survives the copy and the
                    // wrapper can observe the row's version. Drop the token and every read looks
                    // unversioned, so optimistic concurrency stops detecting conflicts silently.
                    //
                    // Skipping the declared ones: a blanket `{ ...entity }` would seed the result
                    // with the SOURCE's nested objects, and the child handlers then write their
                    // copies into those shared references — mutating the record the caller was
                    // copying to get away from.
                    // Compared inline rather than against a Set: the set would be rebuilt on every
                    // call, and this runs once per record on every read.
                    let isDeclared = "";

                    for (let i = 0; i < properties.length; i++) {
                        if (properties[i].parent == null) {
                            isDeclared += (isDeclared.length === 0 ? "" : " || ") + `key === ${JSON.stringify(properties[i].getResolvedName())}`;
                        }
                    }

                    const skipDeclared = isDeclared.length === 0 ? "" : `if (${isDeclared}) { continue; }\n            `;

                    storageCloneCodeBuilder.slot("result").raw(
                        `const result = {};\n` +
                        `    for (const key in entity) {\n` +
                        `        if (Object.hasOwn(entity, key) === false) { continue; }\n` +
                        `        ${skipDeclared}result[key] = entity[key];\n` +
                        `    }`
                    );
                    storageCloneCodeBuilder.slot("assignments");
                    storageCloneCodeBuilder.slot("if");
                    storageCloneCodeBuilder.slot("return").raw(`     return result;`);

                    const storageClone = cloneHandlerBuilder.build(true);

                    for (let i = 0, length = properties.length; i < length; i++) {
                        assertPropertyHandled("cloneStorage", properties[i], storageClone.handle(properties[i], storageCloneCodeBuilder));
                    }

                    storageCloneFunction = this.createFunction<(entity: InferType<T>) => InferType<T>>(storageCloneCodeBuilder, "entity");
                }

                return storageCloneFunction;
            };

            if (this._functionSource.eager) {
                ensureStorageClone();
            }

            const cloneStorageFunction = (entity: InferType<T>): InferType<T> => ensureStorageClone()(entity);
            const deserializeFunction = this.createFunction<(entity: InferType<T>) => InferType<T>>(deserializeCodeBuilder, "unserialized");
            const serializeFunction = this.createFunction<(entity: InferType<T>) => InferType<T>>(serializeCodeBuilder, "entity");
            const compareFunction = this.createFunction<(a: InferType<T>, b: InferType<T>) => boolean>(compareCodeBuilder, "a", "b");
            const stripFunction = this.createFunction<(entity: InferType<T>) => InferType<T>>(stripCodeBuilder, "entity");
            const hashFunction = this.createFunction<HashFunction<T>>(hashCodeBuilder, "entity", "type");
            const enableChangeTrackingFunction = this.createFunction<(entity: InferType<T>) => InferType<T>>(changeTrackingCodeBuilder, "entity");
            const freezeFunction = this.createFunction<(entity: InferType<T>) => InferType<T>>(freezeCodeBuilder, "entity");
            const compareIdsFunction = this.createFunction<(a: InferType<T>, b: InferType<T>) => boolean>(compareIdsCodeBuilder, "a", "b");
            const preprocessFunction = this.createFunction<Preprocess<T>>(preprocessCodeBuilder, "entity");
            const setFunction = this.createFunction<SetProperties<T>>(setCodeBuilder, "destination", "source");

            const enricherFactoryFunction = enrichGenerator();
            const postProcessFactoryFunction = postProcessGenerator();
            const mergeFactoryFunction = mergeGenerator();
            const postProcessFunction = postProcessFactoryFunction(...postProcessParams.map(w => w.value))
            const enricherFunction = enricherFactoryFunction(...enrichParams.map(w => w.value));
            const mergeFunction = mergeFactoryFunction(...mergeParams.map(w => w.value));

            const idPropertyNames = idProperties.map(w => w.name);
            const getId = (entity: InferType<T>) => {
                if (idPropertyNames.length > 1) {
                    return hashFunction(entity, HashType.Ids) as IdType;
                }

                return getIdsFunction(entity as any)[0] as IdType;
            }

            const getProperty = (id: string) => propertyMap.get(id);
            const id = hash([...allPropertyNamesAndPaths, this.collectionName].join(",")) as SchemaId;

            // memoize this by the validProperties
            // TODO: See if we can generate a function to do this and eliminate loops
            const deserializePartial = (item: Record<string, unknown>, properties: PropertyInfo<T>[]) => {

                for (let i = 0, length = properties.length; i < length; i++) {
                    const property = properties[i];
                    const value = property.getValue(item);

                    if (value == null) {
                        continue;
                    }

                    const deserialized = property.deserialize(value);
                    property.setValue(item, deserialized);
                }

                return item as DeepPartial<InferType<T>>;
            }

            const result: CompiledSchemaCore<T> = {
                preprocess: preprocessFunction,
                postprocess: postProcessFunction,
                set: setFunction,
                getId,
                getProperty,
                properties,
                sensitiveProperties: properties.filter(property => property.isSensitive),
                idProperties,
                etagProperty,
                hasIdentities,
                hashType,
                getHashType: getHashTypeFunction,
                merge: mergeFunction,
                prepare: prepareFunction,
                clone: cloneFunction,
                cloneStorage: cloneStorageFunction,
                deserializePartial,
                deserialize: deserializeFunction,
                serialize: serializeFunction,
                compare: compareFunction,
                compareIds: compareIdsFunction,
                strip: stripFunction,
                hash: hashFunction,
                id,
                getIds: getIdsFunction,
                enrich: enricherFunction,
                collectionName: this.collectionName,
                hasIdentityKeys,
                freeze: freezeFunction,
                enableChangeTracking: enableChangeTrackingFunction,
                definition: this,
                getIndexes: () => {

                    const indexes: Index[] = [];

                    for (let i = 0, length = properties.length; i < length; i++) {
                        const property = properties[i];

                        if (property.indexes.length === 0) {
                            continue; // No Index
                        }

                        for (let j = 0, l = property.indexes.length; j < l; j++) {
                            const indexName = property.indexes[j];

                            // Test for compound indexes
                            const connections = properties.filter(w =>
                                w !== property && // Don't match with self
                                w.indexes.some(index => index === indexName)
                            );

                            const indexedProperties = [property, ...connections];

                            if (indexedProperties.length === 1) {
                                // Not a compound property
                                if (indexedProperties[0].isKey) {
                                    indexes.push({
                                        properties: indexedProperties,
                                        type: "primary-key",
                                        name: indexName
                                    });
                                    continue;
                                }

                                if (indexedProperties[0].isDistinct) {
                                    indexes.push({
                                        properties: indexedProperties,
                                        type: "unique",
                                        name: indexName
                                    });
                                    continue;
                                }

                                indexes.push({
                                    properties: indexedProperties,
                                    type: "single",
                                    name: indexName
                                });
                                continue;
                            }

                            if (indexes.some(w => w.name === indexName)) {
                                continue; // Already in a compound index
                            }

                            indexes.push({
                                properties: indexedProperties,
                                type: "compound",
                                name: indexName
                            });
                        }
                    }

                    return indexes;
                }
            };

            if (metadata != null) {

                const compiledSchemaWithMetadata: CompiledSchemaWithMetadata<T, TMetadata> = {
                    ...result,
                    createSubscription: (signal?: AbortSignal, scope?: string, options?: SchemaSubscriptionOptions) => new SchemaSubscription(result, signal, scope, options),
                    metadata
                };

                return compiledSchemaWithMetadata;
            }

            const compiledSchema = {
                createSubscription: (signal?: AbortSignal, scope?: string, options?: SchemaSubscriptionOptions) => new SchemaSubscription(result, signal, scope, options),
                ...result
            };

            return compiledSchema;
        } catch (e) {
            throw new SchemaError(e, `Error compiling schema for collection: ${this.collectionName}`);
        }
    }
}
