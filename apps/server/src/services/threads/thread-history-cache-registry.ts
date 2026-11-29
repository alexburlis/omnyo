import type { DbConnection } from "@omnyo/db";

export class ThreadHistoryCacheRegistry<T> {
  private readonly caches = new WeakMap<DbConnection, T>();

  constructor(private readonly create: (db: DbConnection) => T) {}

  get(db: DbConnection): T | undefined {
    return this.caches.get(db);
  }

  getOrCreate(db: DbConnection): T {
    let entry = this.caches.get(db);

    if (entry === undefined) {
      entry = this.create(db);
      this.caches.set(db, entry);
    }

    return entry;
  }

  set(db: DbConnection, entry: T): void {
    this.caches.set(db, entry);
  }

  delete(db: DbConnection): void {
    this.caches.delete(db);
  }
}
