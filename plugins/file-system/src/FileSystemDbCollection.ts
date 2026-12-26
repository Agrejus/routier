import fs from 'node:fs';
import path from 'node:path';
import { CompiledSchema } from "@routier/core/schema";
import { CallbackResult, Result, type ResultType } from "@routier/core/results";
import { MemoryDataCollection } from '@routier/core/collections';

// Distinct temp-file names per write, so overlapping saves never write the same temp file.
let temporaryFileCounter = 0;

export class FileSystemDbCollection extends MemoryDataCollection {

    private path: string;
    private loadState: 'unloaded' | 'loading' | 'loaded' | 'destroying' = 'unloaded';
    private loadWaiters: CallbackResult<never>[] = [];
    private destroyWaiters: (() => void)[] = [];
    private savesInFlight = 0;
    private saveSettleWaiters: (() => void)[] = [];

    constructor(path: string, schema: CompiledSchema<any>) {
        super(schema);
        this.path = path;
    }

    private get fileNameAndPath() {
        return path.join(this.path, this.schema.collectionName + ".json");
    }

    private hydrate(records: Record<string, unknown>[]) {
        for (let i = 0, length = records.length; i < length; i++) {
            const record = records[i] as Record<string, unknown>;
            // Never clobber an in-memory record: save() hydrates AFTER adds have been
            // applied, and stored state must not win over pending mutations
            this.addIfAbsent(record)
        }
    }

    override destroy(done: CallbackResult<never>) {
        if (this.loadState === 'loading') {
            this.loadWaiters.push(() => this.destroy(done));
            return;
        }

        if (this.loadState === 'destroying') {
            this.destroyWaiters.push(() => this.destroy(done));
            return;
        }

        const previousState = this.loadState;
        this.loadState = 'destroying';

        if (this.savesInFlight > 0) {
            this.saveSettleWaiters.push(() => this.removeFile(previousState, done));
            return;
        }

        this.removeFile(previousState, done);
    }

    private removeFile(previousState: 'unloaded' | 'loaded', done: CallbackResult<never>) {
        if (fs.existsSync(this.fileNameAndPath) === false) {
            this.loadState = previousState;
            super.destroy(done);
            this.releaseDestroyWaiters();
            return;
        }

        fs.unlink(this.fileNameAndPath, (error) => {
            if (error && error.code !== 'ENOENT') {
                this.loadState = previousState;
                done(Result.error(error));
            } else {
                this.loadState = 'unloaded';
                super.destroy(done);
            }

            this.releaseDestroyWaiters();
        });
    }

    private settleSave(done: CallbackResult<never>, result: ResultType<never>) {
        this.savesInFlight -= 1;
        done(result);

        if (this.savesInFlight > 0) {
            return;
        }

        for (const waiter of this.saveSettleWaiters.splice(0, this.saveSettleWaiters.length)) {
            waiter();
        }
    }

    private releaseDestroyWaiters() {
        for (const waiter of this.destroyWaiters.splice(0, this.destroyWaiters.length)) {
            waiter();
        }
    }

    override load(done: CallbackResult<never>) {

        if (this.loadState === 'loaded') {
            done(Result.success());
            return;
        }

        if (this.loadState === 'destroying') {
            this.destroyWaiters.push(() => this.load(done));
            return;
        }

        this.loadWaiters.push(done);

        if (this.loadState === 'loading') {
            return;
        }

        this.loadState = 'loading';

        this.readAndHydrate(result => {
            this.loadState = result.ok === Result.ERROR ? 'unloaded' : 'loaded';

            const waiters = this.loadWaiters.splice(0, this.loadWaiters.length);

            for (const waiter of waiters) {
                waiter(result);
            }
        });
    }

    private readAndHydrate(done: CallbackResult<never>) {
        if (fs.existsSync(this.fileNameAndPath) === false) {
            done(Result.success());
            return;
        }

        fs.readFile(this.fileNameAndPath, 'utf8', (error, data) => {

            if (error) {
                done(Result.error(error));
                return;
            }

            const trimmed = data.trim();

            if (trimmed.length === 0) {
                // A zero-byte file is an empty collection, not corruption. This happens
                // whenever the file has been created but no records written to it yet.
                done(Result.success());
                return;
            }

            try {
                const records = JSON.parse(trimmed) as Record<string, unknown>[];

                this.hydrate(records);

                done(Result.success());
            } catch (parseError: any) {
                done(Result.error(parseError));
            }
        });
    }

    override save(done: CallbackResult<never>) {
        if (this.loadState !== 'loaded') {
            this.load(loadResult => {
                if (loadResult.ok === Result.ERROR) {
                    done(loadResult);
                    return;
                }

                this.save(done);
            });
            return;
        }

        const stringifiedData = JSON.stringify(this.records, null, 2);
        const dir = path.dirname(this.fileNameAndPath);
        const settle = (result: ResultType<never>) => this.settleSave(done, result);

        this.savesInFlight += 1;

        fs.mkdir(dir, { recursive: true }, (mkdirError) => {
            if (mkdirError) {
                settle(Result.error(mkdirError));
                return;
            }

            const temporaryPath = `${this.fileNameAndPath}.${process.pid}.${++temporaryFileCounter}.tmp`;

            fs.open(temporaryPath, 'w', (openError, fd) => {
                if (openError) {
                    settle(Result.error(openError));
                    return;
                }

                const finish = (error: NodeJS.ErrnoException | null) => {
                    fs.close(fd, () => {
                        if (error) {
                            fs.unlink(temporaryPath, () => settle(Result.error(error)));
                            return;
                        }

                        fs.rename(temporaryPath, this.fileNameAndPath, (renameError) => {
                            if (renameError) {
                                settle(Result.error(renameError));
                                return;
                            }

                            settle(Result.success());
                        });
                    });
                };

                fs.writeFile(fd, stringifiedData, 'utf8', (writeError) => {
                    if (writeError) {
                        finish(writeError);
                        return;
                    }

                    fs.fsync(fd, (syncError) => finish(syncError));
                });
            });
        });
    }
}