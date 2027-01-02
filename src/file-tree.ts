/**
 * Files and folders on the disk, however the browser hands them over: as handles, which can be kept
 * for the next visit (Chrome, Edge), or as what was dropped, which lasts until the page is closed.
 */

export interface FileNode {
  kind: 'file';
  name: string;
  handle?: FileSystemFileHandle;
  /** The file as it is on the disk now. */
  getFile(): Promise<File>;
}
export interface FolderNode {
  kind: 'folder';
  name: string;
  handle?: FileSystemDirectoryHandle;
  /** The folders in it, then the files that EXRay can open. */
  list(): Promise<TreeNode[]>;
}
export type TreeNode = FileNode | FolderNode;

// Chrome and Edge only, so not in TypeScript's DOM types.
type AccessMode = { mode: 'read' };
declare global {
  interface FileSystemHandle {
    queryPermission?(mode: AccessMode): Promise<PermissionState>;
    requestPermission?(mode: AccessMode): Promise<PermissionState>;
  }
  interface DataTransferItem {
    getAsFileSystemHandle?(): Promise<FileSystemFileHandle | FileSystemDirectoryHandle | null>;
  }
  interface Window {
    showOpenFilePicker?(options: { id?: string; multiple?: boolean; types?: { description: string; accept: Record<string, string[]> }[] }): Promise<FileSystemFileHandle[]>;
    showDirectoryPicker?(options: { id?: string; mode: 'read' }): Promise<FileSystemDirectoryHandle>;
  }
}

const EXTENSIONS = new Set('exr dng cr2 cr3 crw nef nrw arw srf sr2 raf orf rw2 rwl pef srw x3f 3fr fff iiq mos mrw erf kdc dcr raw gpr'.split(' '));
export const extension = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? '';
/** By its name. The decoders look at the content, but reading every file in a folder would take too long. */
export const canOpen = (name: string) => !name.startsWith('.') && EXTENSIONS.has(extension(name));
export const PICKER_TYPES = [{
  description: 'OpenEXR and camera RAW',
  accept: { 'image/x-exr': ['.exr'], 'image/x-dcraw': [...EXTENSIONS].filter((e) => e !== 'exr').map((e) => `.${e}`) },
}];

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** What the list shows of a folder: folders first, and names as people count (2 before 10). */
export function arrange<T extends { kind: string; name: string }>(nodes: T[]): T[] {
  return nodes
    .filter((n) => (n.kind === 'folder' ? !n.name.startsWith('.') : canOpen(n.name)))
    .sort((a, b) => Number(a.kind === 'file') - Number(b.kind === 'file') || byName.compare(a.name, b.name));
}

export function fromHandle(handle: FileSystemFileHandle | FileSystemDirectoryHandle): TreeNode {
  if (handle.kind === 'file') return { kind: 'file', name: handle.name, handle, getFile: () => handle.getFile() };
  return {
    kind: 'folder', name: handle.name, handle,
    async list() {
      const nodes: TreeNode[] = [];
      for await (const h of handle.values()) nodes.push(fromHandle(h as FileSystemFileHandle | FileSystemDirectoryHandle));
      return arrange(nodes);
    },
  };
}

export const fromFile = (file: File): FileNode => ({ kind: 'file', name: file.name, getFile: async () => file });

function fromEntry(entry: FileSystemEntry): TreeNode {
  if (entry.isFile) return { kind: 'file', name: entry.name, getFile: () => new Promise((ok, no) => (entry as FileSystemFileEntry).file(ok, no)) };
  return {
    kind: 'folder', name: entry.name,
    async list() {
      const reader = (entry as FileSystemDirectoryEntry).createReader(), nodes: TreeNode[] = [];
      // It hands them over in portions, and then an empty one.
      for (;;) {
        const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
        if (!some.length) return arrange(nodes);
        nodes.push(...some.map(fromEntry));
      }
    },
  };
}

/** What was dropped. Call it in the drop event itself: afterwards the browser has let go of the items. */
export function fromDrop(data: DataTransfer): Promise<TreeNode[]> {
  return Promise.all([...data.items].filter((i) => i.kind === 'file').map(async (i) => {
    // All three right away, before the first await.
    const file = i.getAsFile(), entry = i.webkitGetAsEntry?.(), handle = i.getAsFileSystemHandle?.().catch(() => null);
    const h = await handle;
    return h ? fromHandle(h) : entry?.isDirectory ? fromEntry(entry) : file && fromFile(file);
  })).then((nodes) => nodes.filter((n) => !!n));
}

/** Whether the browser lets the page read it now. Only handles need permission. */
export const allowed = async (node: TreeNode) => ((await node.handle?.queryPermission?.({ mode: 'read' })) ?? 'granted') === 'granted';
/** Asks for it if needed, which works only right after a click or a key press. */
export const ask = async (node: TreeNode) =>
  (await allowed(node)) || (await node.handle!.requestPermission!({ mode: 'read' })) === 'granted';

/** The node at a path such as 'day 1/a.cr3' in a folder; null when it isn't there. */
export async function find(node: TreeNode, path: string): Promise<TreeNode | null> {
  for (const name of path ? path.split('/') : []) {
    const next: TreeNode | undefined = node.kind === 'folder' ? (await node.list()).find((n) => n.name === name) : undefined;
    if (!next) return null;
    node = next;
  }
  return node;
}

/** The disk has nothing at the place a handle or entry points to. */
export const isMissing = (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError';
