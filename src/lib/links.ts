export async function openExternal(href: string): Promise<void> {
  try {
    if ("__TAURI_INTERNALS__" in window) {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(href);
      return;
    }
  } catch {
    /* Si falla el plugin, se intenta con el navegador */
  }
  window.open(href, "_blank", "noopener,noreferrer");
}
