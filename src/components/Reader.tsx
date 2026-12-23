import { useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Check,
  FileOutput,
  LoaderCircle,
  Moon,
  Pencil,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import {
  conversionTargetsFor,
  convertDocument,
  type TargetExt,
} from "../lib/convert";
import {
  getBook,
  renameBook,
  replaceBookContent,
} from "../lib/library";
import { KIND_LABEL, type BookWithFile, type Theme } from "../lib/types";
import DocxViewer from "./viewers/DocxViewer";
import EpubViewer from "./viewers/EpubViewer";
import HtmlViewer from "./viewers/HtmlViewer";
import ImageViewer from "./viewers/ImageViewer";
import PdfViewer from "./viewers/PdfViewer";
import TextViewer from "./viewers/TextViewer";
import ForensicsPanel from "./forensics/ForensicsPanel";
import GeneralForensicsPanel from "./forensics/GeneralForensicsPanel";

interface ReaderProps {
  bookId: string;
  theme: Theme;
  onBack: () => void;
  onToggleTheme: () => void;
  onNotify: (message: string, tone: "success" | "error") => void;
}

export default function Reader({
  bookId,
  theme,
  onBack,
  onToggleTheme,
  onNotify,
}: ReaderProps) {
  const [book, setBook] = useState<BookWithFile | null>(null);
  const [error, setError] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [convertTarget, setConvertTarget] = useState<TargetExt | null>(null);
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [forensicsOpen, setForensicsOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setBook(null);
    setError(false);
    setEditingTitle(false);
    setConvertOpen(false);
    setConvertTarget(null);
    setConverting(false);
    setConvertError(null);
    setForensicsOpen(false);
    getBook(bookId)
      .then((result) => {
        if (!alive) return;
        if (result) setBook(result);
        else setError(true);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
    };
  }, [bookId]);

  useEffect(() => {
    if (!convertOpen || converting) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConvertOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [convertOpen, converting]);

  const startRename = () => {
    if (!book) return;
    setTitleDraft(book.meta.title);
    setEditingTitle(true);
  };

  const cancelRename = () => {
    setEditingTitle(false);
    setTitleDraft(book?.meta.title ?? "");
  };

  const submitRename = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!book || savingTitle) return;
    const nextTitle = titleDraft.replace(/\s+/g, " ").trim();
    if (!nextTitle) return;
    if (nextTitle === book.meta.title) {
      setEditingTitle(false);
      return;
    }
    setSavingTitle(true);
    try {
      const updated = await renameBook(book.meta.id, nextTitle);
      if (!updated) throw new Error("El documento ya no existe.");
      setBook((current) => (current ? { ...current, meta: updated } : current));
      setEditingTitle(false);
      onNotify("Nombre actualizado.", "success");
    } catch (err) {
      console.error(err);
      onNotify("No se pudo cambiar el nombre.", "error");
    } finally {
      setSavingTitle(false);
    }
  };

  const openConvert = () => {
    setConvertTarget(null);
    setConvertError(null);
    setConvertOpen(true);
  };

  const runConversion = async () => {
    if (!book || !convertTarget || converting) return;
    setConverting(true);
    setConvertError(null);
    try {
      // Deja que el diálogo pinte el indicador de carga antes de convertir
      await new Promise((resolve) => window.setTimeout(resolve, 40));
      const result = await convertDocument(book.blob, book.meta, convertTarget);
      const updated = await replaceBookContent(
        book.meta.id,
        result.blob,
        result.kind,
        result.ext,
      );
      if (!updated) throw new Error("El documento ya no existe en la biblioteca.");
      setBook({ meta: updated, blob: result.blob });
      setConvertOpen(false);
      setConvertTarget(null);
      onNotify(`Documento convertido a ${KIND_LABEL[updated.kind]}.`, "success");
    } catch (err) {
      console.error(err);
      setConvertError(
        err instanceof Error ? err.message : "No se pudo convertir el documento.",
      );
    } finally {
      setConverting(false);
    }
  };

  const targets = book ? conversionTargetsFor(book.meta.kind) : [];
  const selectedTarget = targets.find((target) => target.ext === convertTarget);

  return (
    <div className="reader">
      <header className="reader-bar">
        <button
          type="button"
          className="icon-btn"
          onClick={onBack}
          aria-label="Volver a la biblioteca"
          title="Volver a la biblioteca"
        >
          <ArrowLeft size={20} aria-hidden />
        </button>

        <div className="reader-titles">
          {book && <span className="kind-pill">{KIND_LABEL[book.meta.kind]}</span>}
          {book && editingTitle ? (
            <form className="reader-rename-form" onSubmit={submitRename}>
              <input
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelRename();
                  }
                }}
                maxLength={180}
                disabled={savingTitle}
                aria-label="Nombre del documento"
                autoFocus
              />
              <button
                type="submit"
                className="icon-btn"
                disabled={!titleDraft.trim() || savingTitle}
                aria-label="Guardar nombre"
                title="Guardar nombre"
              >
                {savingTitle ? (
                  <LoaderCircle className="spin" size={17} aria-hidden />
                ) : (
                  <Check size={17} aria-hidden />
                )}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={cancelRename}
                disabled={savingTitle}
                aria-label="Cancelar cambio de nombre"
                title="Cancelar"
              >
                <X size={17} aria-hidden />
              </button>
            </form>
          ) : (
            <>
              <h1 title={book?.meta.fileName ?? ""}>
                {book?.meta.title ?? "Abriendo documento…"}
              </h1>
              {book && (
                <button
                  type="button"
                  className="title-edit-btn"
                  onClick={startRename}
                  aria-label="Renombrar documento"
                  title="Renombrar documento"
                >
                  <Pencil size={15} aria-hidden />
                </button>
              )}
            </>
          )}
        </div>

        <div className="reader-actions">
          {book && (
            <button
              type="button"
              className={`icon-btn${forensicsOpen ? " forensics-open" : ""}`}
              onClick={() => setForensicsOpen((current) => !current)}
              aria-label={forensicsOpen ? "Volver al lector" : "Abrir Peritaje y Privacidad"}
              title="Peritaje y Privacidad"
              aria-pressed={forensicsOpen}
            >
              <ShieldCheck size={19} aria-hidden />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={openConvert}
            disabled={!book}
            aria-label="Convertir formato"
            title="Convertir a otro formato"
          >
            <FileOutput size={19} aria-hidden />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Cambiar a tema claro" : "Cambiar a tema oscuro"}
            title={theme === "dark" ? "Tema claro" : "Tema oscuro"}
          >
            {theme === "dark" ? <Sun size={19} aria-hidden /> : <Moon size={19} aria-hidden />}
          </button>
        </div>
      </header>

      <main className="reader-main">
        {error ? (
          <div className="reader-state" role="alert">
            <div className="reader-state-icon danger">
              <AlertTriangle size={26} aria-hidden />
            </div>
            <h2>No se pudo abrir el documento</h2>
            <p>Puede que se haya eliminado de la biblioteca o que el archivo esté dañado.</p>
            <button type="button" className="btn btn-primary" onClick={onBack}>
              Volver a la biblioteca
            </button>
          </div>
        ) : !book ? (
          <div className="reader-state" role="status">
            <LoaderCircle className="spin" size={28} aria-hidden />
            <p>Cargando documento…</p>
          </div>
        ) : book.meta.kind === "pdf" ? (
          <div className="reader-pdf-host">
            <div className={`reader-pdf-viewer${forensicsOpen ? " reader-pdf-viewer-hidden" : ""}`} aria-hidden={forensicsOpen}>
              <PdfViewer blob={book.blob} bookId={book.meta.id} active={!forensicsOpen} />
            </div>
            {forensicsOpen && (
              <ForensicsPanel
                blob={book.blob}
                fileName={book.meta.fileName}
                onClose={() => setForensicsOpen(false)}
              />
            )}
          </div>
        ) : (
          <div className="reader-pdf-host">
            <div className={`reader-pdf-viewer${forensicsOpen ? " reader-pdf-viewer-hidden" : ""}`} aria-hidden={forensicsOpen}>
              <BookViewer key={book.meta.id} book={book} theme={theme} />
            </div>
            {forensicsOpen && (
              <GeneralForensicsPanel
                blob={book.blob}
                fileName={book.meta.fileName}
                kind={book.meta.kind}
                onClose={() => setForensicsOpen(false)}
              />
            )}
          </div>
        )}
      </main>

      {convertOpen && book && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => {
            if (!converting) setConvertOpen(false);
          }}
        >
          <div
            className="modal convert-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="convert-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-icon convert">
              <ArrowRightLeft size={22} aria-hidden />
            </div>
            <h3 id="convert-title">Convertir documento</h3>
            <p>
              <strong>{book.meta.title}</strong> se convertirá de{" "}
              {KIND_LABEL[book.meta.kind]} a otro formato. El documento de tu biblioteca se
              actualizará con el resultado.
            </p>

            <div className="convert-options" role="radiogroup" aria-label="Formato de destino">
              {targets.map((target) => {
                const active = convertTarget === target.ext;
                return (
                  <button
                    key={target.ext}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`convert-option${active ? " active" : ""}`}
                    onClick={() => setConvertTarget(target.ext)}
                    disabled={converting}
                  >
                    <span className="convert-option-head">
                      <strong>{target.label}</strong>
                      <span className="convert-check" aria-hidden>
                        {active ? <Check size={14} /> : `.${target.ext}`}
                      </span>
                    </span>
                    <span className="convert-option-desc">{target.description}</span>
                  </button>
                );
              })}
            </div>

            {convertError && (
              <div className="convert-error" role="alert">
                <AlertTriangle size={16} aria-hidden />
                <span>{convertError}</span>
              </div>
            )}

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConvertOpen(false)}
                disabled={converting}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runConversion()}
                disabled={!convertTarget || converting}
              >
                {converting ? (
                  <>
                    <LoaderCircle className="spin" size={16} aria-hidden />
                    Convirtiendo…
                  </>
                ) : selectedTarget ? (
                  `Convertir a ${selectedTarget.label}`
                ) : (
                  "Elige un formato"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BookViewer({ book, theme }: { book: BookWithFile; theme: Theme }) {
  switch (book.meta.kind) {
    case "pdf":
      return <PdfViewer blob={book.blob} bookId={book.meta.id} />;
    case "epub":
      return <EpubViewer blob={book.blob} theme={theme} />;
    case "docx":
      return <DocxViewer blob={book.blob} />;
    case "markdown":
      return <TextViewer blob={book.blob} kind="markdown" />;
    case "text":
      return <TextViewer blob={book.blob} kind="text" />;
    case "html":
      return <HtmlViewer blob={book.blob} />;
    case "image":
      return <ImageViewer blob={book.blob} />;
  }
}
