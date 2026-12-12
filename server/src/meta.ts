import { ConflictError, type TaskStore } from './tasks';

/**
 * Optimistic read-modify-write of one key/value blob. `change` gets the stored text and returns the new text (plus a result for
 * the caller). The write only lands if the blob is still what was read; otherwise it is re-read and `change` runs again, a few
 * times, then the caller gets a 409. So two concurrent writers can no longer silently drop each other's update.
 */
export async function updateMeta<T>(store: TaskStore, key: string, change: (raw: string | null) => { next: string; result: T }, tries = 5): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const raw = await store.getMeta(key);
    const { next, result } = change(raw);
    if (await store.casMeta(key, raw, next)) return result;
  }
  throw new ConflictError('another change was saved at the same moment; please try again');
}
