import { type CustomRig } from './CustomRig'

/** Keeps custom rigs in this browser with IndexedDB. Every method rejects when storage is unavailable or full. */
export class CustomRigStore {
  private static readonly database_name: string = 'mesh2motion-custom-rigs'
  private static readonly store_name: string = 'rigs'

  public static async list (): Promise<CustomRig[]> {
    return await this.run<CustomRig[]>('readonly', store => store.getAll())
  }

  public static async save (rig: CustomRig): Promise<void> {
    await this.run('readwrite', store => store.put(rig))
  }

  public static async delete (id: string): Promise<void> {
    await this.run('readwrite', store => store.delete(id))
  }

  private static async run<T> (mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest): Promise<T> {
    const database = await this.open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(this.store_name, mode)
        const request = action(transaction.objectStore(this.store_name))
        // a full disk only shows up when the transaction commits, not when the request succeeds
        transaction.oncomplete = () => { resolve(request.result as T) }
        transaction.onabort = () => { reject(transaction.error ?? new Error('Browser storage was aborted')) }
        transaction.onerror = () => { reject(transaction.error ?? new Error('Browser storage failed')) }
      })
    } finally {
      database.close()
    }
  }

  private static async open (): Promise<IDBDatabase> {
    return await new Promise((resolve, reject) => {
      const request = indexedDB.open(this.database_name, 1)
      request.onupgradeneeded = () => { request.result.createObjectStore(this.store_name, { keyPath: 'id' }) }
      request.onsuccess = () => { resolve(request.result) }
      request.onerror = () => { reject(request.error ?? new Error('Browser storage is unavailable')) }
    })
  }
}
