import type { PluginDatabaseClient } from "@paperclipai/plugin-sdk";

/** Snapshot the mutable fixture. The server integration tests exercise real PG rollback. */
export function attachAtomicStore(db: Pick<PluginDatabaseClient, "execute" | "executeAtomic">, store: object) {
  db.executeAtomic = async (writes) => {
    const before = structuredClone(store);
    try {
      for (const write of writes) {
        const result = await db.execute(write.sql, write.params);
        if (result.rowCount !== 1) throw new Error("Concurrent update in test transaction");
      }
    } catch (error) {
      Object.assign(store, before);
      throw error;
    }
  };
}
