import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { AlertTriangle, CheckCircle2, Upload, X } from "lucide-react";
import Library from "./components/Library";
import Reader from "./components/Reader";
import {
  addBookFromFile,
  deleteBook,
  listBooks,
  renameBook,
  touchBook,
} from "./lib/library";
import type { BookMeta, Theme } from "./lib/types";
import "./App.css";

type View = { name: "library" } | { name: "reader"; id: string };

interface Toast {
  id: number;
  tone: "success" | "error";
  message: string;
}

function getInitialTheme(): Theme {
  try {
    const stored = localStorage.getItem("freelector-theme");
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    /* almacenamiento no disponible */
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function isFileDrag(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function App() {
  const [books, setBooks] = useState<BookMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>({ name: "library" });
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [toast, setToast] = useState<Toast | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("freelector-theme", theme);
    } catch {
      /* almacenamiento no disponible */
    }
  }, [theme]);

  useEffect(() => {
    let alive = true;
    listBooks()
      .then((list) => {
        if (!alive) return;
        setBooks(list);
        setLoading(false);
      })
      .catch((error: unknown) => {
        console.error(error);
        if (!alive) return;
        setLoading(false);
        setToast({
          id: Date.now(),
          tone: "error",
          message: "No se pudo leer tu biblioteca local.",
        });
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current));
    }, 4400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const notify = useCallback((message: string, tone: "success" | "error") => {
    setToast({ id: Date.now(), tone, message });
  }, []);

  const toggleTheme = useCallback(
    () => setTheme((current) => (current === "dark" ? "light" : "dark")),
    [],
  );

  const handleImport = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    let added = 0;

    for (const file of files) {
      try {
        const meta = await addBookFromFile(file);
        if (meta) added += 1;
      } catch (error) {
        console.error("No se pudo añadir", file.name, error);
      }
    }

    const skipped = files.length - added;

    try {
      setBooks(await listBooks());
    } catch (error) {
      console.error(error);
    }

    if (added > 0) {
      let message =
        added === 1
          ? "1 documento añadido a tu biblioteca."
          : `${added} documentos añadidos a tu biblioteca.`;
      if (skipped > 0) {
        message += ` ${skipped} ${
          skipped === 1
            ? "archivo no compatible fue omitido"
            : "archivos no compatibles fueron omitidos"
        }.`;
      }
      setToast({ id: Date.now(), tone: "success", message });
    } else if (skipped > 0) {
      setToast({
        id: Date.now(),
        tone: "error",
        message:
          skipped === 1
            ? "Ese archivo no es compatible. Formatos: PDF, EPUB, DOCX, Markdown, TXT, HTML e imágenes."
            : "Esos archivos no son compatibles. Formatos: PDF, EPUB, DOCX, Markdown, TXT, HTML e imágenes.",
      });
    }
  }, []);

  const handleOpen = useCallback(async (book: BookMeta) => {
    try {
      const updated = await touchBook(book.id);
      if (updated) {
        setBooks((current) =>
          current.map((item) => (item.id === updated.id ? updated : item)),
        );
      }
    } catch (error) {
      console.error(error);
    }
    setView({ name: "reader", id: book.id });
  }, []);

  const handleBack = useCallback(async () => {
    setView({ name: "library" });
    try {
      setBooks(await listBooks());
    } catch (error) {
      console.error(error);
    }
  }, []);

  const handleDelete = useCallback(async (id: string) => {
    try {
      await deleteBook(id);
      setBooks((current) => current.filter((item) => item.id !== id));
      setToast({
        id: Date.now(),
        tone: "success",
        message: "Documento eliminado de tu biblioteca.",
      });
    } catch (error) {
      console.error(error);
      setToast({
        id: Date.now(),
        tone: "error",
        message: "No se pudo eliminar el documento.",
      });
    }
  }, []);

  const handleRename = useCallback(async (id: string, title: string) => {
    try {
      const updated = await renameBook(id, title);
      if (!updated) throw new Error("El documento no existe.");
      setBooks((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      setToast({
        id: Date.now(),
        tone: "success",
        message: "Nombre actualizado.",
      });
    } catch (error) {
      console.error(error);
      setToast({
        id: Date.now(),
        tone: "error",
        message: "No se pudo cambiar el nombre.",
      });
    }
  }, []);

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) void handleImport(files);
  };

  const handleNotify = useCallback(
    (message: string, tone: "success" | "error") => notify(message, tone),
    [notify],
  );

  return (
    <div
      className="app"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {view.name === "library" ? (
        <Library
          books={books}
          loading={loading}
          theme={theme}
          onToggleTheme={toggleTheme}
          onOpen={handleOpen}
          onDelete={handleDelete}
          onRename={handleRename}
          onImport={handleImport}
        />
      ) : (
        <Reader
          bookId={view.id}
          theme={theme}
          onBack={handleBack}
          onToggleTheme={toggleTheme}
          onNotify={handleNotify}
        />
      )}

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-card">
            <Upload size={36} strokeWidth={1.6} />
            <strong>Suelta para añadir a tu biblioteca</strong>
            <span>PDF, EPUB, DOCX, Markdown, texto, HTML e imágenes</span>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`toast toast-${toast.tone}`}
          role={toast.tone === "error" ? "alert" : "status"}
        >
          {toast.tone === "success" ? (
            <CheckCircle2 size={18} aria-hidden />
          ) : (
            <AlertTriangle size={18} aria-hidden />
          )}
          <span>{toast.message}</span>
          <button
            type="button"
            className="toast-close"
            onClick={() => setToast(null)}
            aria-label="Cerrar notificación"
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
