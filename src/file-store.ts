/**
 * The list of files and folders, kept between visits in IndexedDB. It holds references to what is on
 * the disk (handles, which local storage can't hold), never the files: only a small preview of each
 * one opened, and its color samples.
 *
 * Every page of the same origin can read this database, so for a site on github.io also the other
 * projects of that account.
 */
import type { Sample } from './samples';

export interface StoredEntry {
  id: number;
  name: string;
  handle: FileSystemFileHandle | FileSystemDirectoryHandle;
  /** Folders: the paths inside it that are open in the list; '' is the folder itself. */
  open: string[];
}
/** What is known about one file: `path` is its place in the folder, or '' for a file of its own. */
export interface StoredFile {
  entry: number;
  path: string;
  samples?: Sample[];
  preview?: Blob;
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const finished = (t: IDBTransaction) => new Promise<void>((resolve, reject) => {
  t.oncomplete = () => resolve();
  t.onabort = t.onerror = () => reject(t.error);
});

export class FileStore {
  private db: Promise<IDBDatabase> | null = null;
  constructor(private name = 'exray') {}

  private async begin(mode: IDBTransactionMode) {
    this.db ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('entries', { keyPath: 'id', autoIncrement: true });
        r.result.createObjectStore('files', { keyPath: ['entry', 'path'] });
      };
      r.onsuccess = () => {
        // Another tab with a newer version of the app needs the old connection gone.
        r.result.onversionchange = () => {
          r.result.close();
          this.db = null;
        };
        resolve(r.result);
      };
      r.onerror = () => reject(r.error);
    });
    return (await this.db).transaction(['entries', 'files'], mode);
  }

  async load(): Promise<{ entries: StoredEntry[]; files: StoredFile[] }> {
    const t = await this.begin('readonly');
    const [entries, files] = await Promise.all([done(t.objectStore('entries').getAll()), done(t.objectStore('files').getAll())]);
    return { entries, files };
  }

  async add(entry: Omit<StoredEntry, 'id'>): Promise<number> {
    const t = await this.begin('readwrite');
    return (await done(t.objectStore('entries').add(entry))) as number;
  }

  async setOpen(id: number, open: string[]) {
    const t = await this.begin('readwrite'), entries = t.objectStore('entries');
    const entry = await done(entries.get(id));
    if (entry) entries.put({ ...entry, open });
    await finished(t);
  }

  /** Forgets an entry, with the previews and samples of its files. */
  async remove(id: number) {
    const t = await this.begin('readwrite');
    t.objectStore('entries').delete(id);
    t.objectStore('files').delete(IDBKeyRange.bound([id], [id, []]));
    await finished(t);
  }

  async file(entry: number, path: string): Promise<StoredFile | undefined> {
    return done((await this.begin('readonly')).objectStore('files').get([entry, path]));
  }

  /** Changes what is given and keeps the rest. Does nothing for an entry removed since, in any tab. */
  async patch(entry: number, path: string, change: Pick<StoredFile, 'samples' | 'preview'>) {
    const t = await this.begin('readwrite'), files = t.objectStore('files');
    if (await done(t.objectStore('entries').getKey(entry))) {
      files.put({ ...(await done(files.get([entry, path]))), entry, path, ...change });
    }
    await finished(t);
  }
}
