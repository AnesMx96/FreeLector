import { auditModule, hex } from "../verification/certificate";
import { guardRewrite, inspectMarkInput, qpdfEngine, qpdfLimits, requireBlob, type MarkRunner } from "./encrypt";

export interface WatermarkOptions { text?: string; key?: CryptoKey }
export function createWatermark(runMark: MarkRunner, { text = "Copia de lectura", key }: WatermarkOptions = {}) {
  return auditModule({
    id: "pdf.mark.watermark", ...qpdfEngine, engineVersion: qpdfEngine.engineVersion + " / jsPDF 4.2.1",
    async inspect(input, hash, signal) {
      if (!/^[\x20-\x7e\xa0-\xff]{1,60}$/.test(text) || !text.trim())
        throw new Error("Introduce entre 1 y 60 caracteres imprimibles latinos para la marca.");
      if (key && (key.algorithm.name !== "HMAC" || (key.algorithm as HmacKeyAlgorithm).hash.name !== "SHA-256" ||
          !key.usages.includes("sign"))) throw new Error("La marca forense requiere una clave HMAC-SHA-256 local con uso sign.");
      const pdf = await inspectMarkInput(input, signal);
      const tag = key ? hex(await crypto.subtle.sign("HMAC", key,
        new TextEncoder().encode(JSON.stringify(["FreeLector/watermark/1", hash.sha256, text])))).slice(0, 32) : null;
      return { pages: pdf.pageCount!, signatures: pdf.features.signatures, text, tag };
    },
    plan(a, selectedPage = 1) {
      guardRewrite(a.signatures);
      if (!Number.isInteger(selectedPage) || selectedPage < 1 || selectedPage > a.pages) throw new Error("Página fuera de rango.");
      return { page: selectedPage, position: "Centro de la página", text: a.text, tag: a.tag };
    },
    async write(input, plan) {
      const { jsPDF } = await import("jspdf");
      const stamp = new jsPDF({ unit: "pt", format: [360, 120], orientation: "landscape" });
      stamp.setFont("helvetica", "bold");
      stamp.setFontSize(18);
      const width = stamp.getTextWidth(plan.text);
      stamp.setFontSize(Math.min(18, 18 * 340 / width));
      stamp.setTextColor(100);
      stamp.text(plan.text, 180, 60, { align: "center" });
      if (plan.tag) {
        stamp.setFontSize(10);
        stamp.text("FL-" + plan.tag, 180, 80, { align: "center" });
      }
      return requireBlob(await runMark(input, { kind: "overlay", page: plan.page, stamp: stamp.output("arraybuffer") }));
    },
    limitations: [...qpdfLimits, "La etiqueta HMAC identifica la combinación del PDF de entrada, texto y clave. La marca puede eliminarse o perderse en transformaciones posteriores."],
  });
}

