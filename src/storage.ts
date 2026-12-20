/**
 * storage.ts — où vit le fichier .kdbx.
 *
 * Tout passe par l'interface `Store` : l'appli ne sait pas si le fichier est
 * sur le disque ou dans le cloud. La V2 ajoutera simplement un `DriveStore`.
 */
export interface Store {
  readonly name: string;
  /** Vrai si write() réécrit le fichier d'origine (pas un téléchargement). */
  readonly writesInPlace: boolean;
  read(): Promise<ArrayBuffer>;
  write(bytes: ArrayBuffer): Promise<void>;
}

const KDBX_TYPES = [{ description: "Base KeePass", accept: { "application/octet-stream": [".kdbx"] } }];

// L'API "File System Access" (Chrome/Edge sur ordinateur) permet de réécrire
// le fichier d'origine. Ailleurs (Android, Firefox, Safari), on télécharge.
type FSWindow = Window & {
  showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle>;
};
const w = window as FSWindow;
export const canWriteInPlace = typeof w.showOpenFilePicker === "function";

/** Fichier local réécrit sur place (Chrome/Edge sur PC). */
class HandleStore implements Store {
  readonly writesInPlace = true;
  constructor(private handle: FileSystemFileHandle) {}
  get name() { return this.handle.name; }
  async read() { return (await this.handle.getFile()).arrayBuffer(); }
  async write(bytes: ArrayBuffer) {
    const out = await (this.handle as FileSystemFileHandle & {
      createWritable(): Promise<FileSystemWritableFileStream>;
    }).createWritable();
    await out.write(bytes);
    await out.close();
  }
}

/** Fichier choisi via <input type=file> ; l'enregistrement le télécharge. */
class DownloadStore implements Store {
  readonly writesInPlace = false;
  constructor(readonly name: string, private file?: File) {}
  async read() {
    if (!this.file) throw new Error("Aucun fichier à lire");
    return this.file.arrayBuffer();
  }
  async write(bytes: ArrayBuffer) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: this.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** Ouvre le sélecteur de fichier. Renvoie null si l'utilisateur annule. */
export async function pickExisting(fallbackInput: HTMLInputElement): Promise<Store | null> {
  if (w.showOpenFilePicker) {
    try {
      const [h] = await w.showOpenFilePicker({ types: KDBX_TYPES });
      return new HandleStore(h);
    } catch (e) {
      if ((e as DOMException).name === "AbortError") return null;
      // API présente mais refusée : on retombe sur le champ fichier classique
    }
  }
  return new Promise((resolve) => {
    fallbackInput.value = "";
    fallbackInput.onchange = () => {
      const f = fallbackInput.files?.[0];
      resolve(f ? new DownloadStore(f.name, f) : null);
    };
    fallbackInput.oncancel = () => resolve(null);
    fallbackInput.click();
  });
}

/** Destination pour une nouvelle base. Renvoie null si l'utilisateur annule. */
export async function pickNew(suggestedName: string): Promise<Store | null> {
  if (w.showSaveFilePicker) {
    try {
      return new HandleStore(await w.showSaveFilePicker({ suggestedName, types: KDBX_TYPES }));
    } catch (e) {
      if ((e as DOMException).name === "AbortError") return null;
    }
  }
  return new DownloadStore(suggestedName);
}

export function fileNameFor(dbName: string): string {
  const base = dbName.replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/\s+/g, "_");
  return (base || "coffre") + ".kdbx";
}
