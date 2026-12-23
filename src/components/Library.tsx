import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  BookOpen,
  FileCode,
  FilePenLine,
  FileText,
  FileType,
  Image as ImageIcon,
  Moon,
  Pencil,
  Plus,
  Search,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { ACCEPT_ATTR, getBook } from "../lib/library";
import { createThumbnail } from "../lib/thumbnail";
import { formatBytes, formatRelative, normalizeText } from "../lib/format";
import { KIND_LABEL, type BookKind, type BookMeta, type Theme } from "../lib/types";

type TypeFilter = "all" | BookKind;

const FILTERS: Array<{ value: TypeFilter; label: string }> = [
  { value: "all", label: "Todos" },
  { value: "pdf", label: "PDF" },
  { value: "epub", label: "EPUB" },
  { value: "docx", label: "DOCX" },
  { value: "markdown", label: "Markdown" },
  { value: "text", label: "Texto" },
  { value: "html", label: "HTML" },
  { value: "image", label: "Imágenes" },
];

function KindIcon({ kind, size = 46 }: { kind: BookKind; size?: number }) {
  switch (kind) {
    case "pdf":
      return <FileText size={size} strokeWidth={1.4} aria-hidden />;
    case "epub":
      return <BookOpen size={size} strokeWidth={1.4} aria-hidden />;
    case "docx":
      return <FilePenLine size={size} strokeWidth={1.4} aria-hidden />;
    case "markdown":
      return <FileCode size={size} strokeWidth={1.4} aria-hidden />;
    case "text":
      return <FileType size={size} strokeWidth={1.4} aria-hidden />;
    case "html":
      return <FileCode size={size} strokeWidth={1.4} aria-hidden />;
    case "image":
      return <ImageIcon size={size} strokeWidth={1.4} aria-hidden />;
  }
}

function BookCover({ book }: { book: BookMeta }) {
  const [thumbnail, setThumbnail] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await getBook(book.id);
      if (!stored || cancelled) return;
      const image = await createThumbnail(book, stored.blob);
      if (!cancelled) setThumbnail(image);
    })();
    return () => { cancelled = true; };
  }, [book.id, book.kind, book.size]);

  return (
    <div className={`book-cover cover-${book.kind}`}>
      {thumbnail ? <img className="book-thumb" src={thumbnail} alt="" /> : <KindIcon kind={book.kind} />}
      <span className="book-ext">{badgeLabel(book.ext)}</span>
    </div>
  );
}

function badgeLabel(ext: string): string {
  const normalized = ext.toLowerCase();
  if (normalized === "markdown") return "MD";
  if (normalized === "jpeg") return "JPG";
  if (normalized === "text") return "TXT";
  return normalized.toUpperCase();
}

interface LibraryProps {
  books: BookMeta[];
  loading: boolean;
  theme: Theme;
  onToggleTheme: () => void;
  onOpen: (book: BookMeta) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onImport: (files: File[]) => void;
}

export default function Library({
  books,
  loading,
  theme,
  onToggleTheme,
  onOpen,
  onDelete,
  onRename,
  onImport,
}: LibraryProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TypeFilter>("all");
  const [pendingDelete, setPendingDelete] = useState<BookMeta | null>(null);
  const [renaming, setRenaming] = useState<BookMeta | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!pendingDelete) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPendingDelete(null);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [pendingDelete]);

  const counts = useMemo(() => {
    const result: Record<TypeFilter, number> = {
      all: books.length,
      pdf: 0,
      epub: 0,
      docx: 0,
      markdown: 0,
      text: 0,
      html: 0,
      image: 0,
    };
    for (const book of books) result[book.kind] += 1;
    return result;
  }, [books]);

  const filtered = useMemo(() => {
    const q = normalizeText(query.trim());
    return books.filter((book) => {
      if (filter !== "all" && book.kind !== filter) return false;
      if (!q) return true;
      return (
        normalizeText(book.title).includes(q) ||
        normalizeText(book.fileName).includes(q)
      );
    });
  }, [books, filter, query]);

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length > 0) onImport(files);
  };

  const openPicker = () => fileInputRef.current?.click();

  return (
    <div className="library-view">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <BookOpen size={22} strokeWidth={2} aria-hidden />
          </div>
          <div className="brand-copy">
            <span className="brand-name">FreeLector</span>
            <span className="brand-tag">Lector libre y multiplataforma</span>
          </div>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Cambiar a tema claro" : "Cambiar a tema oscuro"}
            title={theme === "dark" ? "Tema claro" : "Tema oscuro"}
          >
            {theme === "dark" ? <Sun size={19} aria-hidden /> : <Moon size={19} aria-hidden />}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={openPicker}
            aria-label="Añadir documentos"
          >
            <Plus size={18} aria-hidden />
            <span className="btn-label-full">Añadir documentos</span>
            <span className="btn-label-short">Añadir</span>
          </button>
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleInputChange}
      />

      <main className="library-inner">
        {loading ? (
          <LibrarySkeleton />
        ) : books.length === 0 ? (
          <EmptyLibrary onAdd={openPicker} />
        ) : (
          <>
            <div className="library-top">
              <div>
                <h1 className="library-title">Tu biblioteca</h1>
                <p className="library-subtitle">
                  {books.length} {books.length === 1 ? "documento" : "documentos"} · ordenados por
                  actividad reciente
                </p>
              </div>
              <div className="search-box">
                <Search size={18} aria-hidden />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Buscar por título o archivo…"
                  aria-label="Buscar en la biblioteca"
                />
                {query && (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => setQuery("")}
                    aria-label="Limpiar búsqueda"
                  >
                    <X size={16} aria-hidden />
                  </button>
                )}
              </div>
            </div>

            <div className="filter-row" role="group" aria-label="Filtrar por formato">
              {FILTERS.map((item) => {
                const active = filter === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`filter-pill${active ? " active" : ""}`}
                    onClick={() => setFilter(item.value)}
                    aria-pressed={active}
                  >
                    {item.label}
                    <span className="count">{counts[item.value]}</span>
                  </button>
                );
              })}
            </div>

            {filtered.length === 0 ? (
              <div className="no-results">
                <div className="no-results-icon">
                  <Search size={28} aria-hidden />
                </div>
                <h2>Sin coincidencias</h2>
                <p>No hay documentos que coincidan con tu búsqueda o filtro.</p>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                  }}
                >
                  Limpiar filtros
                </button>
              </div>
            ) : (
              <section className="shelf" aria-label="Documentos">
                {filtered.map((book) => (
                  <article className="book-card" key={book.id}>
                    <button
                      type="button"
                      className="book-main"
                      onClick={() => onOpen(book)}
                      aria-label={`Abrir ${book.title}`}
                    >
                      <BookCover book={book} />
                      <div className="book-info">
                        <h3 title={book.title}>{book.title}</h3>
                        <p className="book-meta">
                          {KIND_LABEL[book.kind]} · {formatBytes(book.size)}
                        </p>
                        <p className="book-date">
                          {book.lastOpenedAt
                            ? `Abierto ${formatRelative(book.lastOpenedAt)}`
                            : `Añadido ${formatRelative(book.addedAt)}`}
                        </p>
                      </div>
                    </button>
                    <div className="book-card-actions">
                      <button
                        type="button"
                        className="book-action book-rename"
                        onClick={() => setRenaming(book)}
                        aria-label={`Renombrar ${book.title}`}
                        title="Renombrar"
                      >
                        <Pencil size={14} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="book-action book-delete"
                        onClick={() => setPendingDelete(book)}
                        aria-label={`Eliminar ${book.title} de la biblioteca`}
                        title="Eliminar de la biblioteca"
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </div>
                  </article>
                ))}
              </section>
            )}
          </>
        )}
      </main>

      {pendingDelete && (
        <ConfirmDelete
          book={pendingDelete}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            onDelete(pendingDelete.id);
            setPendingDelete(null);
          }}
        />
      )}

      {renaming && (
        <RenameDialog
          book={renaming}
          onCancel={() => setRenaming(null)}
          onConfirm={(title) => {
            const target = renaming;
            setRenaming(null);
            onRename(target.id, title);
          }}
        />
      )}
    </div>
  );
}

function EmptyLibrary({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <BookOpen size={42} strokeWidth={1.6} aria-hidden />
      </div>
      <h2>Tu biblioteca está lista para llenarse</h2>
      <p>
        Arrastra documentos aquí mismo o elige archivos de tu equipo. PDF, EPUB, DOCX, Markdown,
        texto, HTML e imágenes, todo en un lector cómodo y sin distracciones.
      </p>
      <button type="button" className="btn btn-primary btn-lg" onClick={onAdd}>
        <Upload size={18} aria-hidden />
        Añadir mi primer documento
      </button>
      <div className="format-chips" aria-label="Formatos compatibles">
        <span>PDF</span>
        <span>EPUB</span>
        <span>DOCX</span>
        <span>Markdown</span>
        <span>TXT</span>
        <span>HTML</span>
        <span>Imágenes</span>
      </div>
    </div>
  );
}

function LibrarySkeleton() {
  return (
    <div className="library-skeleton" role="status" aria-label="Cargando biblioteca">
      <div className="sk-bar sk-title shimmer" />
      <div className="sk-bar sk-sub shimmer" />
      <div className="sk-grid">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
          <div className="sk-card" key={index}>
            <div className="sk-cover shimmer" />
            <div className="sk-line shimmer" />
            <div className="sk-line sk-line-short shimmer" />
          </div>
        ))}
      </div>
    </div>
  );
}

function ConfirmDelete({
  book,
  onCancel,
  onConfirm,
}: {
  book: BookMeta;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-icon">
          <Trash2 size={22} aria-hidden />
        </div>
        <h3 id="delete-title">¿Quitar de la biblioteca?</h3>
        <p>
          <strong>{book.title}</strong> se eliminará de FreeLector. El archivo original de tu
          equipo no se modifica.
        </p>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel} autoFocus>
            Cancelar
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm}>
            Eliminar
          </button>
        </div>
      </div>
    </div>
  );
}

function RenameDialog({
  book,
  onCancel,
  onConfirm,
}: {
  book: BookMeta;
  onCancel: () => void;
  onConfirm: (title: string) => void;
}) {
  const [title, setTitle] = useState(book.title);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = title.replace(/\s+/g, " ").trim();
    if (!next) return;
    onConfirm(next);
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-title"
        onSubmit={submit}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-icon rename">
          <Pencil size={22} aria-hidden />
        </div>
        <h3 id="rename-title">Renombrar documento</h3>
        <p>Escribe el nuevo nombre. Se guardará en tu biblioteca y se mantendrá al reabrirlo.</p>
        <label className="rename-label" htmlFor="rename-input">
          Nombre
        </label>
        <input
          id="rename-input"
          className="rename-input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          maxLength={180}
          autoFocus
        />
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={!title.trim()}>
            Guardar nombre
          </button>
        </div>
      </form>
    </div>
  );
}
