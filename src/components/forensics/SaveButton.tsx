import { LoaderCircle } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

interface Props {
  name: string;
  payload: Blob | (() => Blob);
  children: ReactNode;
  className: string;
  disabled?: boolean;
  autoFocus?: boolean;
}

export function SaveButton({ name, payload, children, className, disabled, autoFocus }: Props) {
  const [saving, setSaving] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    if (!showSuccess) return;
    const timeout = window.setTimeout(() => setShowSuccess(false), 2000);
    return () => window.clearTimeout(timeout);
  }, [showSuccess]);

  async function save() {
    if (saving || disabled) return;
    setShowSuccess(false);
    setSaving(true);
    setNotice(undefined);
    try {
      const blob = typeof payload === "function" ? payload() : payload;
      if (!blob.size) throw new Error("El archivo está vacío.");
      const filename = name.replace(/[\\/:*?"<>|]/g, "_");
      if (isTauri()) {
        const path = await invoke<string | null>("save_copy", await blob.arrayBuffer(), {
          headers: { "x-file-name": encodeURIComponent(filename) },
        });
        setShowSuccess(Boolean(path));
        setNotice({ text: path ? "Guardado en " + path : "Guardado cancelado. Puedes volver a intentarlo." });
      } else {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(blob);
        anchor.download = filename;
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(anchor.href), 60000);
        setNotice({ text: "Descarga solicitada. Revisa las descargas del navegador." });
      }
    } catch (error) {
      setNotice({ error: true, text: "No se pudo guardar. " + String(error) });
    } finally {
      setSaving(false);
    }
  }

  return <>
    <button type="button" className={className + " save-button"} autoFocus={autoFocus}
      aria-busy={saving} disabled={disabled || saving} onClick={save}>
      <span className="save-label" style={{ opacity: saving || showSuccess ? 0 : 1 }} aria-hidden={saving}>{children}</span>
      {saving && <span className="save-feedback">
        <LoaderCircle className="spin" size={16} aria-hidden />Guardando…
      </span>}
      {showSuccess && <span className="save-feedback save-success" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 10.5 8 15 17 5" pathLength="1" />
        </svg>
        Guardado
      </span>}
    </button>
    {notice && <span className="save-notice" role={notice.error ? "alert" : "status"}>{notice.text}</span>}
  </>;
}
