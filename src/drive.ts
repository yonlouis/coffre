/**
 * drive.ts — client minimal de l'API Google Drive v3 (fetch, sans bibliothèque).
 */
import { accessToken } from "./google-auth";
import { DRIVE_FOLDER } from "./config";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FIELDS = "id,name,md5Checksum,modifiedTime,version,trashed";

export interface DriveFile {
  id: string;
  name: string;
  md5Checksum: string;
  modifiedTime: string;
  version: string;
  trashed?: boolean;
}

/** Jeton absent ou expiré : il faut repasser par Google. */
export class AuthRequired extends Error { constructor() { super("Connexion Google nécessaire"); } }
/** Pas de réseau (ou Google injoignable). */
export class Offline extends Error { constructor() { super("Hors ligne"); } }
export class DriveError extends Error {}

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  const t = accessToken();
  if (!t) throw new AuthRequired();
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${t}` } });
  } catch {
    throw new Offline();
  }
  if (res.status === 401) throw new AuthRequired();
  if (res.status === 404) throw new DriveError("Fichier introuvable dans Drive (supprimé, ou créé hors de Coffre).");
  if (!res.ok) {
    const msg = await res.json().then((j) => j?.error?.message).catch(() => "");
    throw new DriveError(`Google Drive : ${res.status} ${msg || res.statusText}`);
  }
  return res;
}

/** Bases .kdbx visibles par Coffre (créées ou importées par lui). */
export async function listBases(): Promise<DriveFile[]> {
  const q = encodeURIComponent("name contains '.kdbx' and trashed = false and mimeType != 'application/vnd.google-apps.folder'");
  const res = await call(`${API}/files?q=${q}&orderBy=modifiedTime desc&pageSize=50&fields=files(${FIELDS})`);
  return (await res.json()).files as DriveFile[];
}

export async function meta(id: string): Promise<DriveFile> {
  const f = (await (await call(`${API}/files/${id}?fields=${FIELDS}`)).json()) as DriveFile;
  if (f.trashed) throw new DriveError("Ce fichier est dans la corbeille de Google Drive.");
  return f;
}

export async function download(id: string): Promise<ArrayBuffer> {
  return (await call(`${API}/files/${id}?alt=media`, { cache: "no-store" })).arrayBuffer();
}

/** Remplace le contenu du fichier. Renvoie les nouvelles métadonnées (dont le md5). */
export async function upload(id: string, bytes: ArrayBuffer): Promise<DriveFile> {
  const res = await call(`${UPLOAD}/files/${id}?uploadType=media&fields=${FIELDS}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes,
  });
  return res.json();
}

/** Dossier « Coffre » dans Mon Drive (créé s'il n'existe pas encore). */
async function folderId(): Promise<string> {
  const q = encodeURIComponent(`name = '${DRIVE_FOLDER}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
  const found = (await (await call(`${API}/files?q=${q}&fields=files(id)`)).json()).files as { id: string }[];
  if (found.length) return found[0].id;
  const res = await call(`${API}/files?fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: DRIVE_FOLDER, mimeType: "application/vnd.google-apps.folder" }),
  });
  return (await res.json()).id;
}

/** Crée un nouveau fichier dans le dossier Coffre. */
export async function create(name: string, bytes: ArrayBuffer): Promise<DriveFile> {
  const parent = await folderId();
  const boundary = "coffre" + crypto.getRandomValues(new Uint32Array(2)).join("");
  const metadata = JSON.stringify({ name, parents: [parent], mimeType: "application/octet-stream" });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--`,
  ]);
  const res = await call(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, {
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
  });
  return res.json();
}

/**
 * Google est-il joignable ? (réponse rapide, sans jeton : un refus 401 suffit à prouver
 * que le réseau marche). Sert à éviter de partir vers la page Google quand on est hors ligne.
 */
export async function reachable(timeoutMs = 3000): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    await fetch(`${API}/about?fields=kind`, { signal: ctrl.signal, cache: "no-store" });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

/** Adresse du compte Google connecté (pour ne plus avoir à choisir le compte à chaque fois). */
export async function accountEmail(): Promise<string | null> {
  try {
    const res = await call(`${API}/about?fields=user(emailAddress)`);
    return ((await res.json()).user?.emailAddress as string | undefined) ?? null;
  } catch {
    return null;
  }
}
