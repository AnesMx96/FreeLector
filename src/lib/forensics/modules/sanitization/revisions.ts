import { createSanitizer, evidence, qpdfCopy } from "./deep-clean";

export const revisionsModule = createSanitizer({
  id: "pdf.sanitize.revisions", operation: "linearize",
  limitations: ["unavailable · Recuperación certificada de cada versión histórica. Los pares startxref/%%EOF pueden aparecer también dentro de streams."],
  async inventory(input, graph) {
    // ISO-8859-1 conserva la correspondencia de un carácter por byte.
    const source = new TextDecoder("latin1").decode(await input.arrayBuffer());
    const pattern = /(?:^|[\r\n])startxref[\t \r\n]+(\d+)[\t \r\n]+%%EOF/g;
    const references = [];
    for (const match of source.matchAll(pattern)) {
      if (references.length >= 10000) throw new Error("Demasiados candidatos a revisión.");
      references.push({ field: "startxref", details: { xrefOffset: Number(match[1]), endOffset: match.index! + match[0].length } });
    }
    return [
      evidence("revision-inventory", "Finales de revisión candidatos", String(references.length), "heuristic", references),
      evidence("revision-orphans", "Objetos no alcanzables en la tabla actual", String(graph.orphanObjectRefs.length), "direct",
        graph.orphanObjectRefs.map(objectRef => ({ objectRef }))),
    ];
  },
  write: (input, analysis, _options, signal) => qpdfCopy(input, analysis, "optimize", signal),
});
