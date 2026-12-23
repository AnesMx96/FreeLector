import { createSanitizer, evidence, qpdfCopy } from "./deep-clean";

export const profilesModule = createSanitizer({
  id: "pdf.sanitize.profiles", operation: "remove-metadata",
  limitations: [
    "unavailable · No se puede determinar la veracidad de una identidad declarada en Info o XMP.",
    "qpdf retira Info salvo /ModDate y retira XMP del catálogo. Los metadatos de imágenes, objetos secundarios y contenido visible pueden identificar al autor. No se garantiza anonimato.",
  ],
  inventory: (_input, graph) => graph.objects.flatMap(object => {
    const keys = object.dictionaryKeys.filter(key => ["/Author", "/Creator", "/Producer", "/Metadata"].includes(key));
    return keys.length ? [evidence("profile-" + object.ref, "Campos de identificación declarados", keys.join(", "), "direct",
      keys.map(field => ({ objectRef: object.ref, field })))] : [];
  }),
  write: (input, analysis, _options, signal) => qpdfCopy(input, analysis, "profiles", signal),
});
