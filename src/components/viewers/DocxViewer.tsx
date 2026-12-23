import { useEffect, useState, type MouseEvent } from "react";
import DOMPurify from "dompurify";
import { AlertTriangle, LoaderCircle, Minus, Plus, RotateCcw } from "lucide-react";
import { openExternal } from "../../lib/links";

const DEFAULT_FONT_SIZE = 16;
const FONT_MIN = 12;
const FONT_MAX = 30;

interface MammothLike {
  convertToHtml(
    input: { arrayBuffer: ArrayBuffer },
    options?: Record<string, unknown>,
  ): Promise<{ value: string }>;
}

async function loadMammoth(): Promise<MammothLike> {
  const mod = (await import("mammoth")) as unknown as { default?: MammothLike } & MammothLike;
  return mod.default ?? mod;
}

function handleArticleClick(event: MouseEvent<HTMLDivElement>) {
  const target = event.target as HTMLElement | null;
  const anchor = target?.closest("a");
  if (!anchor) return;
  const href = anchor.getAttribute("href");
  if (!href) return;
  event.preventDefault();
  if (href.startsWith("#")) return;
  void openExternal(href);
}

export default function DocxViewer({ blob }: { blob: Blob }) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT_SIZE);

  useEffect(() => {
    let cancelled = false;
    setHtml(null);
    setError(null);
    setFontSize(DEFAULT_FONT_SIZE);

    (async () => {
      try {
        const mammoth = await loadMammoth();
        const result = await mammoth.convertToHtml({
          arrayBuffer: await blob.arrayBuffer(),
        });
        if (cancelled) return;
        const clean = DOMPurify.sanitize(result.value ?? "", {
          USE_PROFILES: { html: true },
          FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "input"],
          ALLOWED_URI_REGEXP:
            /^(?:(?:https?|mailto):|data:image\/|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
        });
        setHtml(clean);
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : "No se pudo leer el documento de Word.",
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [blob]);

  const changeFontSize = (delta: number) =>
    setFontSize((current) => Math.min(FONT_MAX, Math.max(FONT_MIN, current + delta)));

  return (
    <div className="viewer text-viewer">
      <div className="viewer-toolbar">
        <div className="tool-group">
          <span className="toolbar-note">Documento de Word</span>
        </div>
        <div className="tool-group">
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeFontSize(-1)}
            disabled={fontSize <= FONT_MIN}
            aria-label="Reducir tamaño del texto"
            title="Reducir texto"
          >
            <Minus size={17} aria-hidden />
          </button>
          <span className="zoom-label">{fontSize} px</span>
          <button
            type="button"
            className="tool-btn"
            onClick={() => changeFontSize(1)}
            disabled={fontSize >= FONT_MAX}
            aria-label="Aumentar tamaño del texto"
            title="Aumentar texto"
          >
            <Plus size={17} aria-hidden />
          </button>
          <button
            type="button"
            className="tool-btn"
            onClick={() => setFontSize(DEFAULT_FONT_SIZE)}
            disabled={fontSize === DEFAULT_FONT_SIZE}
            aria-label="Restablecer tamaño del texto"
            title="Tamaño original"
          >
            <RotateCcw size={16} aria-hidden />
          </button>
        </div>
      </div>

      <div className="text-stage">
        {error ? (
          <div className="viewer-error" role="alert">
            <AlertTriangle size={26} aria-hidden />
            <h3>No se pudo abrir el documento</h3>
            <p>{error}</p>
          </div>
        ) : html === null ? (
          <div className="viewer-loading" role="status">
            <LoaderCircle className="spin" size={24} aria-hidden />
            Cargando documento…
          </div>
        ) : (
          <article className="text-paper">
            <div
              className="markdown-body docx-body"
              style={{ fontSize: `${fontSize}px` }}
              onClick={handleArticleClick}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </article>
        )}
      </div>
    </div>
  );
}
