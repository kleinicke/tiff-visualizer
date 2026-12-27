/** Zarr folders the user picked or dropped, read from the browser's own file objects. */
import { findZarrFolders, readZarrDocuments, type ZarrFolder } from '../media/modules/zarr-folder.js';
import { registerZarrFiles } from '../media/modules/zarr-files.js';

export interface BrowserFolder extends ZarrFolder {
  name: string;
  file(path: string): Promise<File | null>;
}

const textOf = async (file: Promise<File | null>) => (await file)?.text() ?? null;

/** A folder from the picker, which lists every file in it. */
export function pickedFolder(files: File[], pathOf: (file: File) => string): BrowserFolder {
  const byPath = new Map(files.map(file => [pathOf(file).split('/').slice(1).join('/'), file]));
  const folders = new Map<string, Map<string, boolean>>();
  for (const path of byPath.keys()) {
    const parts = path.split('/');
    parts.forEach((name, depth) => {
      const folder = parts.slice(0, depth).join('/');
      let entries = folders.get(folder);
      if (!entries) { folders.set(folder, entries = new Map()); }
      entries.set(name, depth < parts.length - 1);
    });
  }
  const file = async (path: string) => byPath.get(path) ?? null;
  return {
    name: (files[0] && pathOf(files[0]).split('/')[0]) || 'Zarr',
    file,
    text: path => textOf(file(path)),
    list: async path => [...folders.get(path) ?? []].map(([name, directory]) => ({ name, directory })),
  };
}

/** A dropped folder, whose files are looked up one by one: a Zarr folder can hold a great many. */
export function droppedFolder(root: FileSystemDirectoryEntry): BrowserFolder {
  const file = (path: string) => new Promise<File | null>(resolve => {
    root.getFile(path, {}, entry => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)), () => resolve(null));
  });
  return {
    name: root.name,
    file,
    text: path => textOf(file(path)),
    async list(path) {
      const folder = path ? await new Promise<FileSystemDirectoryEntry>((resolve, reject) => {
        root.getDirectory(path, {}, entry => resolve(entry as FileSystemDirectoryEntry), reject);
      }) : root;
      const reader = folder.createReader();
      const entries: { name: string, directory: boolean }[] = [];
      for (;;) {
        // readEntries returns the listing in batches until it answers empty.
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (batch.length === 0) { return entries; }
        entries.push(...batch.map(entry => ({ name: entry.name, directory: entry.isDirectory })));
      }
    },
  };
}

let opened = 0;

/** Make `path` of `folder` readable for the viewer; returns the address it opens. */
function register(folder: BrowserFolder, path: string): string {
  const at = (name: string) => path ? `${path}/${name}` : name;
  const url = `zarr-folder:${++opened}/${encodeURIComponent(path.split('/').pop() || folder.name)}`;
  registerZarrFiles(url, {
    documents: () => readZarrDocuments({
      text: name => folder.text(at(name)),
      list: name => folder.list(name ? at(name) : path),
    }),
    async read(part) {
      const file = await folder.file(at(part.key));
      if (!file) { return null; }
      const { length } = part;
      const start = !length ? 0 : 'end' in part ? Math.max(0, file.size - length) : ('offset' in part && part.offset) || 0;
      return new Uint8Array(await (length ? file.slice(start, start + length) : file).arrayBuffer());
    },
  });
  return url;
}

/** The Zarr datasets that are `folder` or, unless `itselfOnly`, lie directly in it, ready to open. */
export async function zarrDatasets(folder: BrowserFolder, itselfOnly = false): Promise<{ name: string, url: string }[]> {
  const found = await findZarrFolders(folder);
  return found.filter(path => !path || !itselfOnly).map(path => ({ name: path || folder.name, url: register(folder, path) }));
}
