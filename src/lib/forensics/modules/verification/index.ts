import { certificateModule } from "./certificate";
import { privacyScoreModule } from "./privacy-score";

export { certificateModule, createCertificateModule, type CertificateOptions } from "./certificate";
export { privacyScoreModule, createPrivacyScoreModule, calculatePrivacyScore, PRIVACY_WEIGHTS } from "./privacy-score";
export const verificationModules = [privacyScoreModule, certificateModule] as const;

