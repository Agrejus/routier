import type { IDbPlugin } from "@routier/core";
import { assignFieldChange } from "../arbitraries/changeOps";
import type { FieldChange, ModelRow } from "../arbitraries/changeOps";
import { queryRows } from "./filters";
import type { RowFilter } from "./filters";
import { StoreModelDataStore, toModelRow } from "./schema";
import type { StoreModelEntity } from "./schema";

type SaveCounts = { readonly adds: number; readonly removes: number };

export class StoreSystem {
    private plugin: IDbPlugin;
    private writer: StoreModelDataStore;
    private reader: StoreModelDataStore;
    private readonly handles = new Map<string, StoreModelEntity>();

    constructor(plugin: IDbPlugin, private readonly reopenPlugin: (plugin: IDbPlugin) => IDbPlugin) {
        this.plugin = plugin;
        this.writer = new StoreModelDataStore(plugin);
        this.reader = new StoreModelDataStore(plugin);
    }

    async seed(rows: readonly ModelRow[]): Promise<void> {
        await this.writer.rows.addAsync(...rows.map(row => ({ ...row })));
        await this.writer.saveChangesAsync();
    }

    async add(row: ModelRow): Promise<void> {
        for (const added of await this.writer.rows.addAsync({ ...row })) {
            this.handles.set(added._id, added);
        }
    }

    async update(id: string, change: FieldChange): Promise<void> {
        assignFieldChange(await this.handleOf(id), change);
    }

    async remove(id: string): Promise<void> {
        await this.writer.rows.removeAsync(await this.handleOf(id));
    }

    async query(filter: RowFilter): Promise<ModelRow[]> {
        return (await queryRows(this.writer, filter)).map(toModelRow);
    }

    async save(): Promise<SaveCounts> {
        const { adds, removes } = (await this.writer.saveChangesAsync()).aggregate;

        return { adds, removes };
    }

    reopen(): void {
        this.writer[Symbol.dispose]();
        this.reader[Symbol.dispose]();
        this.handles.clear();
        this.plugin = this.reopenPlugin(this.plugin);
        this.writer = new StoreModelDataStore(this.plugin);
        this.reader = new StoreModelDataStore(this.plugin);
    }

    async stored(): Promise<ModelRow[]> {
        return (await this.reader.rows.toArrayAsync()).map(toModelRow);
    }

    async close(): Promise<void> {
        this.reader[Symbol.dispose]();
        await this.writer.destroyAsync();
    }

    private async handleOf(id: string): Promise<StoreModelEntity> {
        const known = this.handles.get(id);

        if (known != null) {
            return known;
        }

        const found = await this.writer.rows.firstAsync(([x, p]) => x._id === p.id, { id });
        this.handles.set(id, found);

        return found;
    }
}
