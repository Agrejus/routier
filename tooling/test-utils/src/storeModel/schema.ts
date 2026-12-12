import { s } from "@routier/core/schema";
import type { InferType } from "@routier/core/schema";
import { DataStore } from "@routier/datastore";
import type { ModelRow } from "../arbitraries/changeOps";

const storeModelSchema = s.define("store_model_rows", {
    _id: s.string().key(),
    name: s.string(),
    category: s.string(),
    price: s.number(),
}).compile();

export type StoreModelEntity = InferType<typeof storeModelSchema>;

export class StoreModelDataStore extends DataStore {
    rows = this.collection(storeModelSchema).proxy().create();
}

export const toModelRow = (entity: StoreModelEntity): ModelRow => ({
    _id: entity._id,
    name: entity.name,
    category: entity.category,
    price: entity.price,
});
