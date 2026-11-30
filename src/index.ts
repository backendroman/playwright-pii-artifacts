export {
  DEFAULT_EMAIL_RE,
  DEFAULT_LONG_DIGITS_RE,
  DEFAULT_PASSPORT_RE,
  DEFAULT_SENSITIVE_KEY_RE,
  redactPayload,
  redactString,
  type RedactOptions,
} from './redact.js';

export {
  DEFAULT_HTML_MASK_TEXT_SELECTORS,
  DEFAULT_MASK_SELECTORS,
  appVersionFromHeaders,
  captureDiagnostics,
  captureMaskedScreenshot,
  detectAppVersion,
  dumpSanitizedHtml,
  getSanitizedHtml,
  type CaptureDiagnosticsOptions,
  type DiagnosticsCaptureResult,
  type MaskedScreenshotOptions,
  type SanitizeHtmlOptions,
} from './playwright.js';

export {
  DAY_MS,
  DEFAULT_PROTECTED_EXTENSIONS,
  DEFAULT_PROTECTED_FILE_NAMES,
  DEFAULT_RETAINED_EXTENSIONS,
  DEFAULT_RETAINED_PATTERNS,
  cleanupArtifacts,
  isProtectedArtifact,
  isRetainedArtifact,
  type ArtifactClassificationRules,
  type CleanupArtifactsOptions,
  type CleanupResult,
  type SessionDirCleanupOptions,
} from './cleanup.js';
