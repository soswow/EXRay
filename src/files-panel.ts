import { FileStore, type StoredFile } from './file-store';
import { allowed, ask, canOpen, extension, find, fromHandle, isMissing, type FileNode, type FolderNode, type TreeNode } from './file-tree';
import { iconSvg } from './picker';
import { loadSamples, parseSamples, saveSamples, type Sample } from './samples';

/** A file in the list: an entry of its own, with an empty path, or one in a folder. */
export interface FileItem {
  entry: number;
  path: string;
  node: FileNode;
}
interface Entry {
  /** Below 0 for what can't be kept after the page is closed. */
  id: number;
  node: TreeNode;
  /** Folders: the paths in it that are open. */
  open: Set<string>;
}
type Listing = TreeNode[] | 'loading' | 'missing';

/** The file this tab shows. Each tab has its own, and it survives a refresh. */
const OPEN_KEY = 'exray:open';
const keyOf = (entry: number, path: string) => `${entry}/${path}`;
const join = (path: string, name: string) => (path ? `${path}/${name}` : name);

interface Actions {
  open(item: FileItem): void;
  /** Null takes the last message away. */
  error(message: string | null): void;
  /** Entries were added or removed. */
  changed(): void;
}

/** The sidebar with the files and folders added so far. */
export class FilesPanel {
  private entries: Entry[] = [];
  private listings = new Map<string, Listing>();
  /** Samples and previews by file; the database has the same for entries it keeps. */
  private files = new Map<string, Pick<StoredFile, 'samples' | 'preview'>>();
  private urls = new Map<Blob, string>();
  private missing = new Set<string>();
  private current: string | null = null;
  private session = -1;
  /** Counts the files asked for, so that a slow answer about permission can't replace a later choice. */
  private asked = 0;
  private ready: Promise<void>;

  constructor(private el: HTMLElement, private actions: Actions, private store = new FileStore()) {
    this.ready = this.restore();
    el.addEventListener('click', (e) => this.click(e));
    el.addEventListener('keydown', (e) => this.key(e));
    // Files may have come or gone while another app was in front.
    window.addEventListener('focus', () => this.refresh());
  }

  private async restore() {
    try {
      const { entries, files } = await this.store.load();
      this.entries = entries.reverse().map((e) => ({ id: e.id, node: fromHandle(e.handle), open: new Set(e.open) }));
      for (const f of files) this.files.set(keyOf(f.entry, f.path), f);
    } catch (e) {
      // Blocked or broken storage: the list then lasts until the page is closed.
      console.warn('The list of files could not be read', e);
    }
    this.render();
    await this.refresh();
  }

  get empty() {
    return !this.entries.length;
  }

  // ---------- adding and removing ----------

  /** Adds what isn't in the list yet, and returns the files among it that can be opened. */
  async add(nodes: TreeNode[]): Promise<FileItem[]> {
    await this.ready;
    const items: FileItem[] = [];
    // The list shows the newest first, but files added together in the order given.
    for (const node of [...nodes].reverse()) {
      if (node.kind === 'file' && !canOpen(node.name)) continue;
      const known = await this.known(node);
      const entry = known?.entry ?? (await this.insert(node));
      // What was just dropped can be read, also where the handle in the list needs permission.
      if (node.kind === 'file') items.unshift({ entry: entry.id, path: known?.path ?? '', node });
      if (known && node.kind === 'file' && known.path === '') entry.node = node;
      if (known) this.missing.delete(keyOf(entry.id, known.path));
      if (node.kind === 'folder') {
        entry.node = node;
        this.setOpen(entry, '', true);
      } else if (known?.path) {
        const dirs = known.path.split('/').slice(0, -1);
        for (let i = 0; i <= dirs.length; i++) this.setOpen(entry, dirs.slice(0, i).join('/'), true);
      }
    }
    this.render();
    void this.refresh();
    return items;
  }

  /** Where a file or folder is in the list already, also when that is in a folder. */
  private async known(node: TreeNode): Promise<{ entry: Entry; path: string } | null> {
    let inside: { entry: Entry; path: string } | null = null;
    for (const entry of this.entries) {
      const a = entry.node.handle, b = node.handle;
      if (a && b) {
        if (await a.isSameEntry(b).catch(() => false)) return { entry, path: '' };
        if (node.kind === 'file' && a.kind === 'directory') {
          const path = await (a as FileSystemDirectoryHandle).resolve(b).catch(() => null);
          if (path) inside ??= { entry, path: path.join('/') };
        }
      } else if (!a && !b && entry.node.kind === 'file' && node.kind === 'file' && entry.node.name === node.name) {
        const [f, g] = await Promise.all([entry.node.getFile(), node.getFile()]);
        if (f.size === g.size && f.lastModified === g.lastModified) return { entry, path: '' };
      }
    }
    return inside;
  }

  private async insert(node: TreeNode): Promise<Entry> {
    const open = node.kind === 'folder' ? [''] : [];
    let id = this.session--;
    if (node.handle) {
      try {
        id = await this.store.add({ name: node.name, handle: node.handle, open });
      } catch (e) {
        console.warn(`${node.name} could not be remembered`, e);
      }
    }
    const entry: Entry = { id, node, open: new Set(open) };
    this.entries.unshift(entry);
    return entry;
  }

  private remove(entries: Entry[]) {
    const ids = new Set(entries.map((e) => e.id));
    const inside = (key: string) => ids.has(parseInt(key));
    const samples = [...this.files].reduce((n, [key, f]) => n + (inside(key) ? f.samples?.length ?? 0 : 0), 0);
    if (samples && !confirm(`This also deletes ${samples === 1 ? 'the color sample' : `the ${samples} color samples`} saved for ${entries.length === 1 ? entries[0].node.name : 'these files'}. The files on your disk stay.`)) return;
    this.entries = this.entries.filter((e) => !ids.has(e.id));
    for (const [key, f] of this.files) {
      if (!inside(key)) continue;
      if (f.preview) this.release(f.preview);
      this.files.delete(key);
    }
    for (const map of [this.listings, this.missing]) for (const key of map.keys()) if (inside(key)) map.delete(key);
    if (this.current && inside(this.current)) this.setCurrent(null);
    for (const e of entries) if (e.id > 0) this.store.remove(e.id).catch((err) => this.actions.error(`${e.node.name} couldn't be removed from the browser's storage: ${err}`));
    this.render();
  }
  clear = () => this.remove([...this.entries]);

  // ---------- opening ----------

  /** Opens a file of the list, and asks for access if the browser wants that. Call it from a click. */
  async open(item: FileItem) {
    const id = ++this.asked, key = keyOf(item.entry, item.path);
    const entry = this.entry(item.entry);
    try {
      // Access to a folder covers what is in it.
      if (!(await ask(item.node))) return this.denied(item.node.name);
      if (id !== this.asked) return;
      await item.node.getFile();
      this.missing.delete(key);
      if (id === this.asked) this.actions.open(item);
      // One answer can cover everything in the list.
      if (entry) void this.refresh();
    } catch (e) {
      if (isMissing(e)) this.missing.add(key);
      if (id === this.asked) this.actions.error(isMissing(e)
        ? `${item.node.name} isn't where it was. If you moved or renamed it, drop it again.`
        : `Couldn't open ${item.node.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.render();
  }

  private denied(name: string) {
    this.actions.error(`The browser doesn't let EXRay read ${name}. Click it again and allow it.`);
  }

  /** The file shown before a refresh, and whether it can be read without asking. */
  async previous(): Promise<{ item: FileItem; allowed: boolean } | null> {
    await this.ready;
    try {
      const { entry, path } = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? 'null') ?? {};
      const root = this.entry(entry)?.node;
      if (!root || typeof path !== 'string') return null;
      if (await allowed(root)) {
        const node = await find(root, path);
        return node?.kind === 'file' ? { item: { entry, path, node }, allowed: true } : null;
      }
      // A folder can't be read yet, so the file is looked up once it can.
      const node: FileNode = root.kind === 'file' ? root : {
        kind: 'file', name: path.split('/').pop()!, handle: root.handle as unknown as FileSystemFileHandle,
        async getFile() {
          const found = await find(root, path);
          if (found?.kind !== 'file') throw new DOMException('', 'NotFoundError');
          return found.getFile();
        },
      };
      return { item: { entry, path, node }, allowed: false };
    } catch {
      return null;
    }
  }

  /** Marks the file on screen; null for one that isn't in the list. */
  setCurrent(item: FileItem | null) {
    this.current = item && keyOf(item.entry, item.path);
    try {
      // What can't be kept is gone after a refresh.
      if (item && item.entry > 0) sessionStorage.setItem(OPEN_KEY, JSON.stringify({ entry: item.entry, path: item.path }));
      else sessionStorage.removeItem(OPEN_KEY);
    } catch {
      // Blocked: nothing to return to after a refresh.
    }
    this.render();
  }

  // ---------- samples and previews ----------

  private entry = (id: number) => this.entries.find((e) => e.id === id);
  private patch(item: FileItem, change: Pick<StoredFile, 'samples' | 'preview'>) {
    const key = keyOf(item.entry, item.path);
    this.files.set(key, { ...this.files.get(key), ...change });
    return item.entry > 0 ? this.store.patch(item.entry, item.path, change) : Promise.resolve();
  }

  /** The samples of a file; those saved by name only, before there was a list, until it has its own. */
  async samples(item: FileItem | undefined, name: string): Promise<Sample[]> {
    if (item && item.entry > 0 && this.entry(item.entry)) {
      // From the database: another tab may have changed them.
      const stored = (await this.store.file(item.entry, item.path).catch(() => undefined))?.samples ?? this.files.get(keyOf(item.entry, item.path))?.samples;
      if (stored) return parseSamples(stored);
    }
    return loadSamples(name);
  }
  /** False when the browser refused to store them. */
  async saveSamples(item: FileItem | undefined, name: string, samples: Sample[]): Promise<boolean> {
    if (!item || item.entry < 0 || !this.entry(item.entry)) return saveSamples(name, samples);
    return this.patch(item, { samples: structuredClone(samples) }).then(() => true, () => false);
  }

  async setPreview(item: FileItem, preview: Blob) {
    if (!this.entry(item.entry)) return;
    const old = this.files.get(keyOf(item.entry, item.path))?.preview;
    await this.patch(item, { preview }).catch((e) => console.warn('The preview could not be saved', e));
    if (old) this.release(old);
    this.render();
  }
  private url(preview: Blob) {
    let url = this.urls.get(preview);
    if (!url) this.urls.set(preview, (url = URL.createObjectURL(preview)));
    return url;
  }
  private release(preview: Blob) {
    const url = this.urls.get(preview);
    if (url) URL.revokeObjectURL(url);
    this.urls.delete(preview);
  }

  // ---------- folders ----------

  private setOpen(entry: Entry, path: string, open: boolean) {
    if (open === entry.open.has(path)) return;
    if (open) entry.open.add(path);
    else entry.open.delete(path);
    if (entry.id > 0) this.store.setOpen(entry.id, [...entry.open]).catch(() => {});
  }

  /** Reads the open folders again, as far as that is allowed without asking. */
  private async refresh() {
    await Promise.all(this.entries.map(async (entry) => {
      if (entry.node.kind === 'folder' && entry.open.has('') && (await allowed(entry.node).catch(() => false))) await this.read(entry, '', entry.node);
    }));
  }

  /** Reads a folder, and those open in it. */
  private async read(entry: Entry, path: string, node: FolderNode) {
    const key = keyOf(entry.id, path), before = this.listings.get(key);
    let now: Listing;
    try {
      now = await node.list();
    } catch (e) {
      if (!isMissing(e)) return;
      now = 'missing';
    }
    this.listings.set(key, now);
    const names = (l?: Listing) => (Array.isArray(l) ? l.map((n) => `${n.kind} ${n.name}`).join('\n') : l);
    if (names(before) !== names(now)) this.render();
    if (!Array.isArray(now)) return;
    await Promise.all(now.map((n) => {
      const inner = join(path, n.name);
      if (n.kind === 'folder' && entry.open.has(inner)) return this.read(entry, inner, n);
    }));
  }

  private async toggle(entry: Entry, path: string, node: FolderNode) {
    const key = keyOf(entry.id, path);
    // Open from the last visit but not readable until now: a click then shows what is in it.
    if (entry.open.has(path) && Array.isArray(this.listings.get(key))) {
      this.setOpen(entry, path, false);
      return this.render();
    }
    try {
      if (!(await ask(node))) return this.denied(node.name);
    } catch (e) {
      return this.actions.error(`Couldn't open ${node.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.actions.error(null);
    this.setOpen(entry, path, true);
    if (!Array.isArray(this.listings.get(key))) this.listings.set(key, 'loading');
    this.render();
    await this.read(entry, path, node);
    void this.refresh();
  }

  // ---------- the list ----------

  /** What each row stands for. */
  private rows = new WeakMap<Element, { entry: Entry; path: string; node: TreeNode }>();

  private click(e: MouseEvent) {
    const button = (e.target as Element).closest('button'), row = button && this.rows.get(button);
    if (!row) return;
    const { entry, path, node } = row;
    if (button.classList.contains('remove')) this.remove([entry]);
    else if (node.kind === 'folder') void this.toggle(entry, path, node);
    else void this.open({ entry: entry.id, path, node });
  }

  private key(e: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step || e.metaKey || e.ctrlKey || e.altKey) return;
    const all = [...this.el.querySelectorAll<HTMLElement>('.file')];
    const at = all.indexOf((e.target as Element).closest('li')?.querySelector('.file') as HTMLElement);
    e.preventDefault();
    all[at + step]?.focus();
  }

  private render() {
    const focused = this.el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    const of = (kind: TreeNode['kind']) => this.entries.filter((e) => e.node.kind === kind).map((e) => this.item(e, '', e.node));
    this.el.replaceChildren(...of('file'), ...of('folder'));
    this.actions.changed();
    if (focused) [...this.el.querySelectorAll<HTMLElement>('.file')].find((b) => b.dataset.key === focused)?.focus({ preventScroll: true });
  }

  private item(entry: Entry, path: string, node: TreeNode): HTMLLIElement {
    const li = document.createElement('li'), row = document.createElement('div'), button = document.createElement('button');
    const key = keyOf(entry.id, path), listing = this.listings.get(key);
    const missing = this.missing.has(key) || listing === 'missing';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = node.name;
    button.className = `file ${node.kind}`;
    button.dataset.key = key;
    button.title = missing ? `${node.name} isn't where it was` : path ? `${entry.node.name}/${path}` : node.name;
    button.classList.toggle('missing', missing);
    this.rows.set(button, { entry, path, node });
    row.className = 'row';
    row.append(button);
    li.append(row);
    if (!path) {
      const remove = document.createElement('button');
      remove.className = 'remove';
      remove.innerHTML = iconSvg('close');
      remove.title = `Remove ${node.name} from the list. It stays on your disk`;
      remove.setAttribute('aria-label', `Remove ${node.name} from the list`);
      this.rows.set(remove, { entry, path, node });
      row.append(remove);
    }
    if (node.kind === 'file') {
      const preview = this.files.get(key)?.preview;
      const thumb = document.createElement(preview ? 'img' : 'span');
      thumb.className = 'thumb';
      if (preview) Object.assign(thumb, { src: this.url(preview), alt: '', draggable: false });
      else thumb.textContent = extension(node.name);
      button.append(thumb, name);
      if (key === this.current) button.setAttribute('aria-current', 'true');
      return li;
    }
    const open = entry.open.has(path) && listing !== undefined;
    button.insertAdjacentHTML('beforeend', `<svg class="caret" viewBox="0 0 8 8" aria-hidden="true"><path d="M2.5 1 5.5 4l-3 3"/></svg>${iconSvg('open')}`);
    button.append(name);
    button.setAttribute('aria-expanded', String(open));
    if (!open) return li;
    const list = document.createElement('ul');
    if (Array.isArray(listing) && listing.length) list.append(...listing.map((n) => this.item(entry, join(path, n.name), n)));
    else {
      const note = document.createElement('li');
      note.className = 'note';
      note.textContent = listing === 'loading' ? 'Reading…' : listing === 'missing' ? "It isn't where it was" : 'No EXR or RAW files';
      list.append(note);
    }
    li.append(list);
    return li;
  }
}
