export class MapStorage implements Storage {
    private readonly entries = new Map<string, string>();

    get length(): number {
        return this.entries.size;
    }

    clear(): void {
        this.entries.clear();
    }

    getItem(key: string): string | null {
        return this.entries.get(key) ?? null;
    }

    key(index: number): string | null {
        return [...this.entries.keys()][index] ?? null;
    }

    removeItem(key: string): void {
        this.entries.delete(key);
    }

    setItem(key: string, value: string): void {
        this.entries.set(key, String(value));
    }

    copy(): MapStorage {
        const copied = new MapStorage();

        for (const [key, value] of this.entries) {
            copied.setItem(key, value);
        }

        return copied;
    }
}
