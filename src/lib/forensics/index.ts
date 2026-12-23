import { structureVisibilityModule } from "./structure-visibility";
import type { PdfToolModule } from "./types";
import { sanitizationModules } from "./modules/sanitization";
import { markingModules } from "./modules/marking";
import { verificationModules } from "./modules/verification";
import { survivalMatrixModule } from "./modules/verification/survival-matrix";
import { attackSuiteModule } from "./modules/verification/attack-suite";

export const PDF_TOOL_MODULES: readonly PdfToolModule<unknown, unknown, unknown>[] = [
  structureVisibilityModule as PdfToolModule<unknown, unknown, unknown>,
  ...sanitizationModules, ...markingModules, ...verificationModules, survivalMatrixModule, attackSuiteModule,
];

export function getPdfToolModule(id: string): PdfToolModule<unknown, unknown, unknown> | undefined {
  return PDF_TOOL_MODULES.find((module) => module.id === id);
}

export { COMPATIBILITY_RULES } from "./types";
export { checkCompatibility } from "./registry";
export { structureVisibilityModule } from "./structure-visibility";
export type * from "./types";
