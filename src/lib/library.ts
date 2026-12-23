import { openDB, type DBSchema } from "idb";
import type { BookKind, BookMeta, BookWithFile, PdfAnnotation } from "./types";

interface FreelectorDB extends DBSchema {
  books: {
    key: string;
    value: BookMeta;
  };
  files: {
    key: string;
    value: { id: string; blob: Blob };
  };
  annotations: {
    key: string;
    value: { bookId: string; items: PdfAnnotation[] };
  };
}

const dbPromise = openDB<FreelectorDB>("freelector", 2, {
  upgrade(db, oldVersion) {
    if (oldVersion < 1) {
      db.createObjectStore("books", { keyPath: "id" });
      db.createObjectStore("files", { keyPath: "id" });
    }
    if (oldVersion < 2) {
      db.createObjectStore("annotations", { keyPath: "bookId" });
    }
  },
});

const EXT_TO_KIND: Record<string, BookKind> = {
  pdf: "pdf",
  epub: "epub",
  docx: "docx",
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  text: "text",
  log: "text",
  html: "html",
  htm: "html",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  svg: "image",
  avif: "image",
};

const KIND_DEFAULT_EXT: Record<BookKind, string> = {
  pdf: "pdf",
  epub: "epub",
  docx: "docx",
  markdown: "md",
  text: "txt",
  html: "html",
  image: "png",
};

const EXT_MIME: Record<string, string> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  text: "text/plain",
  log: "text/plain",
  html: "text/html",
  htm: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

export const ACCEPT_ATTR =
  ".pdf,.epub,.docx,.md,.markdown,.txt,.text,.log,.html,.htm,.png,.jpg,.jpeg,.gif,.webp,.bmp,.svg,.avif";

function kindFromMime(mime: string): BookKind | null {
  const normalized = mime.toLowerCase();
  if (normalized === "application/pdf") return "pdf";
  if (normalized === "application/epub+zip") return "epub";
  if (
    normalized ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }
  if (normalized === "text/html") return "html";
  if (normalized === "text/markdown" || normalized === "text/x-markdown") return "markdown";
  if (normalized.startsWith("image/")) return "image";
  if (normalized.startsWith("text/")) return "text";
  return null;
}

export function detectKind(
  fileName: string,
  mime: string,
): { kind: BookKind; ext: string } | null {
  const dot = fileName.lastIndexOf(".");
  const rawExt = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  const kind = EXT_TO_KIND[rawExt] ?? kindFromMime(mime);
  if (!kind) return null;
  return { kind, ext: rawExt || KIND_DEFAULT_EXT[kind] };
}

function mimeFor(ext: string, kind: BookKind): string {
  return EXT_MIME[ext] ?? EXT_MIME[KIND_DEFAULT_EXT[kind]] ?? "application/octet-stream";
}

export function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  const cleaned = base.replace(/_+/g, " ").trim();
  if (!cleaned) return "Sin título";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export async function listBooks(): Promise<BookMeta[]> {
  const db = await dbPromise;
  const books = await db.getAll("books");
  return books.sort(
    (a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt),
  );
}

export async function addBookFromFile(file: File): Promise<BookMeta | null> {
  const detected = detectKind(file.name, file.type);
  if (!detected) return null;

  const blob = file.slice(0, file.size, mimeFor(detected.ext, detected.kind));

  const meta: BookMeta = {
    id: crypto.randomUUID(),
    title: titleFromFileName(file.name),
    fileName: file.name,
    kind: detected.kind,
    ext: detected.ext,
    size: file.size,
    addedAt: Date.now(),
    lastOpenedAt: null,
  };

  const db = await dbPromise;
  const tx = db.transaction(["books", "files"], "readwrite");
  await Promise.all([
    tx.objectStore("books").put(meta),
    tx.objectStore("files").put({ id: meta.id, blob }),
    tx.done,
  ]);

  return meta;
}

export async function getBook(id: string): Promise<BookWithFile | null> {
  const db = await dbPromise;
  const [meta, file] = await Promise.all([
    db.get("books", id),
    db.get("files", id),
  ]);
  if (!meta || !file) return null;
  return { meta, blob: file.blob };
}

export async function touchBook(id: string): Promise<BookMeta | null> {
  const db = await dbPromise;
  const meta = await db.get("books", id);
  if (!meta) return null;
  const updated: BookMeta = { ...meta, lastOpenedAt: Date.now() };
  await db.put("books", updated);
  return updated;
}

export async function renameBook(id: string, rawTitle: string): Promise<BookMeta | null> {
  const title = rawTitle.replace(/\s+/g, " ").trim() || "Sin título";
  const db = await dbPromise;
  const meta = await db.get("books", id);
  if (!meta) return null;
  const updated: BookMeta = {
    ...meta,
    title,
    fileName: `${title}.${meta.ext}`,
  };
  await db.put("books", updated);
  return updated;
}

export async function replaceBookContent(
  id: string,
  blob: Blob,
  kind: BookKind,
  ext: string,
): Promise<BookMeta | null> {
  const db = await dbPromise;
  const meta = await db.get("books", id);
  if (!meta) return null;
  const updated: BookMeta = {
    ...meta,
    kind,
    ext,
    size: blob.size,
    fileName: `${meta.title}.${ext}`,
  };
  const tx = db.transaction(["books", "files"], "readwrite");
  await Promise.all([
    tx.objectStore("books").put(updated),
    tx.objectStore("files").put({ id, blob }),
    tx.done,
  ]);
  return updated;
}

export async function deleteBook(id: string): Promise<void> {
  const db = await dbPromise;
  const tx = db.transaction(["books", "files", "annotations"], "readwrite");
  await Promise.all([
    tx.objectStore("books").delete(id),
    tx.objectStore("files").delete(id),
    tx.objectStore("annotations").delete(id),
    tx.done,
  ]);
}

/* ---------- Anotaciones de PDF ---------- */

export async function getAnnotations(bookId: string): Promise<PdfAnnotation[]> {
  const db = await dbPromise;
  const stored = await db.get("annotations", bookId);
  return stored?.items ?? [];
}

export async function saveAnnotations(
  bookId: string,
  items: PdfAnnotation[],
): Promise<void> {
  const db = await dbPromise;
  await db.put("annotations", { bookId, items });
}
