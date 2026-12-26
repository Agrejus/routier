import { expect, jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { s } from '@routier/core/schema';
import { Result } from '@routier/core/results';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { fileSystemLoadChart } from '../../../tooling/formal/charts/fileSystemLoad';
import { FileSystemDbCollection } from './FileSystemDbCollection';

type HeldRead = (data: string) => void;

const mockHeldReads: HeldRead[] = [];

jest.mock('node:fs', () => {
    const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
    const readFile = (_file: string, _encoding: BufferEncoding, callback: (error: NodeJS.ErrnoException | null, data: string) => void): void => {
        mockHeldReads.push(data => callback(null, data));
    };
    return { __esModule: true, ...actual, readFile, default: { ...actual, readFile } };
});

const releaseReads = (data: string) => {
    for (const release of mockHeldReads.splice(0)) {
        release(data);
    }
};

const schema = s.define('chartItems', { id: s.string().key(), name: s.string() }).compile();

const STORED = JSON.stringify([{ id: 'a', name: 'first' }, { id: 'b', name: 'second' }]);

type Subject = {
    directory: string;
    file: string;
    collection: FileSystemDbCollection;
    asked: number;
    answers: string[];
};

const waitUntilAnswered = async (subject: Subject) => {
    const giveUpAt = Date.now() + 5000;
    while (subject.answers.length < subject.asked && Date.now() < giveUpAt) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(subject.answers).toHaveLength(subject.asked);
};

const destroy = async (subject: Subject) => {
    const destroyed = new Promise<void>((resolve, reject) => subject.collection.destroy(result => {
        if (result.ok === Result.ERROR) {
            reject(result.error);
            return;
        }
        resolve();
    }));
    if (mockHeldReads.length > 0) {
        releaseReads(fs.readFileSync(subject.file, 'utf8'));
    }
    await destroyed;
    await waitUntilAnswered(subject);
};

const expectView = (subject: Subject, view: { loadState: string; rows: number; file: boolean }) => {
    expect({
        loadState: subject.collection['loadState'],
        rows: subject.collection.size,
        file: fs.existsSync(subject.file),
    }).toEqual(view);
    expect(subject.answers).toHaveLength(subject.asked);
};

describeChart('one collection file', fileSystemLoadChart, {
    start: (): Subject => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-fs-load-chart-'));
        const file = path.join(directory, `${schema.collectionName}.json`);
        fs.writeFileSync(file, STORED);
        return { directory, file, collection: new FileSystemDbCollection(directory, schema), asked: 0, answers: [] };
    },
    stop: subject => {
        releaseReads(STORED);
        fs.rmSync(subject.directory, { recursive: true, force: true });
    },
    events: {
        LOAD: subject => {
            subject.asked += 1;
            subject.collection.load(result => subject.answers.push(result.ok));
        },
        READ_OK: async subject => {
            releaseReads(fs.readFileSync(subject.file, 'utf8'));
            await waitUntilAnswered(subject);
        },
        READ_FAIL: async subject => {
            releaseReads('{ not json');
            await waitUntilAnswered(subject);
        },
        DESTROY: destroy,
    },
    states: {
        unloaded: subject => {
            expectView(subject, { loadState: 'unloaded', rows: 0, file: true });
            expect(subject.answers.at(-1) ?? Result.ERROR).toBe(Result.ERROR);
        },
        loading: subject => {
            expect({ loadState: subject.collection['loadState'], rows: subject.collection.size, waiting: subject.asked > subject.answers.length })
                .toEqual({ loadState: 'loading', rows: 0, waiting: true });
        },
        loaded: subject => {
            expectView(subject, { loadState: 'loaded', rows: 2, file: true });
            expect(subject.answers.at(-1)).toBe(Result.SUCCESS);
        },
        destroyed: subject => {
            expectView(subject, { loadState: 'unloaded', rows: 0, file: false });
        },
        empty: subject => {
            expectView(subject, { loadState: 'loaded', rows: 0, file: false });
        },
    },
});
