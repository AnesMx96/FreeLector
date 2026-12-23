import { COMPATIBILITY_RULES } from "./types";
import type { CompatibilityRule } from "./types";

export interface CompatibilityContext {
  operation: string;
  inputSha256?: string;
  analyzedSha256?: string;
  pdfa?: "yes" | "suspected" | "no" | "unknown";
  hasOrphanObjects?: boolean;
  hasSignatures?: boolean;
  hasForms?: boolean;
  hasEncryption?: boolean;
  documentEdited?: boolean;
  modifiedAfterSignature?: boolean;
}

export function checkCompatibility(
  context: CompatibilityContext,
): CompatibilityRule[] {
  return COMPATIBILITY_RULES.filter((rule) => {
    if (rule.operation !== "*" && rule.operation !== context.operation) return false;
    switch (rule.id) {
      case "INPUT-HASH-MISMATCH":
        return context.inputSha256 !== undefined && context.analyzedSha256 !== undefined &&
          context.inputSha256 !== context.analyzedSha256;
      case "PDF-A-REDACTION":
        return context.pdfa === "yes" || context.pdfa === "suspected";
      case "LINEARIZE-ORPHANS":
        return context.hasOrphanObjects === true;
      case "SIGN-AFTER-EDIT":
        return context.modifiedAfterSignature === true || (context.hasSignatures === true && context.documentEdited === true);
      case "REDACT-BEFORE-ENCRYPT":
        return context.hasEncryption === true || context.hasEncryption === undefined;
      case "RASTERIZE-SIGNATURES":
        return context.hasSignatures === true || context.hasForms === true;
      default:
        return false;
    }
  });
}
