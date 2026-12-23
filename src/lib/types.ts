export type BookKind =
  | "pdf"
  | "epub"
  | "docx"
  | "markdown"
  | "text"
  | "html"
  | "image";

export interface BookMeta {
  id: string;
  title: string;
  fileName: string;
  kind: BookKind;
  ext: string;
  size: number;
  addedAt: number;
  lastOpenedAt: number | null;
}

export interface BookWithFile {
  meta: BookMeta;
  blob: Blob;
}

export type Theme = "light" | "dark";

export const KIND_LABEL: Record<BookKind, string> = {
  pdf: "PDF",
  epub: "EPUB",
  docx: "DOCX",
  markdown: "Markdown",
  text: "Texto",
  html: "HTML",
  image: "Imagen",
};

/* ---------- Anotaciones de PDF ---------- */

export interface RectNorm {
  /** Coordenadas normalizadas (0-1) respecto a la página. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export type TextMarkType = "highlight" | "underline" | "strike";

export interface TextMarkAnnotation {
  id: string;
  type: TextMarkType;
  page: number;
  color: string;
  rects: RectNorm[];
}

export interface InkAnnotation {
  id: string;
  type: "ink";
  page: number;
  color: string;
  /** Grosor normalizado respecto al ancho de la página. */
  width: number;
  points: Array<{ x: number; y: number }>;
}

export interface NoteAnnotation {
  id: string;
  type: "note";
  page: number;
  x: number;
  y: number;
  color: string;
  text: string;
}

export type PdfAnnotation = TextMarkAnnotation | InkAnnotation | NoteAnnotation;
