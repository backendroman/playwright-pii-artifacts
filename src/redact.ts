export const DEFAULT_SENSITIVE_KEY_RE =
  /password|passwd|passport|ssn|tax.?id|otp|verification.?code|token|secret|cookie|authorization|e-?mail|phone|mobile|contact.?number|dob|birth|first.?name|last.?name|full.?name|surname|card.?number|cvv|cvc/i;

export const DEFAULT_EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
export const DEFAULT_PASSPORT_RE = /\b[A-Z]{1,2}\d{6,9}\b/g;
export const DEFAULT_LONG_DIGITS_RE = /\+?\d[\d\s-]{6,}\d/g;

export interface RedactOptions {
  /** Maximum recursion depth before replacing nested structures with `'[TRUNCATED]'`. Defaults to `6`. */
  maxDepth?: number;
  /** Maximum string length before truncation. Defaults to `2000`. */
  maxStringLength?: number;
  /** Maximum array items retained per array. Defaults to `50`. */
  maxArrayLength?: number;
  /** Placeholder string for redacted values. Defaults to `'[REDACTED]'`. */
  replacement?: string;
  /** Custom key regex overriding `DEFAULT_SENSITIVE_KEY_RE`. */
  sensitiveKeyPattern?: RegExp;
  /** Object key prefixes (case-insensitive) to strip completely from redacted objects. Defaults to `[]`. */
  dropKeyPrefixes?: readonly string[];
  /** Additional regexes scrubbed inside string values (e.g. custom IDs or API keys). */
  extraValuePatterns?: readonly RegExp[];
}

function ensureGlobal(re: RegExp): RegExp {
  return re.global ? new RegExp(re.source, re.flags) : new RegExp(re.source, `${re.flags}g`);
}

function matchesKey(pattern: RegExp, key: string): boolean {
  pattern.lastIndex = 0;
  return pattern.test(key);
}

/** Scrubs emails, passport-like IDs, long digit sequences, and custom patterns from strings. */
export function redactString(value: string, options: RedactOptions = {}): string {
  const maxLen = options.maxStringLength ?? 2_000;
  const replacement = options.replacement ?? '[REDACTED]';
  const cut = value.length > maxLen ? `${value.slice(0, maxLen)}…` : value;
  let out = cut
    .replace(ensureGlobal(DEFAULT_EMAIL_RE), replacement)
    .replace(ensureGlobal(DEFAULT_PASSPORT_RE), replacement)
    .replace(ensureGlobal(DEFAULT_LONG_DIGITS_RE), replacement);
  if (options.extraValuePatterns) {
    for (const pattern of options.extraValuePatterns) {
      out = out.replace(ensureGlobal(pattern), replacement);
    }
  }
  return out;
}

/**
 * Recursively redacts sensitive keys, drops configured key prefixes, scrubs PII inside strings,
 * and truncates deep/oversized payloads for safe logging and failure reports.
 */
export function redactPayload(value: unknown, options: RedactOptions = {}, depth = 0): unknown {
  const maxDepth = options.maxDepth ?? 6;
  const maxArray = options.maxArrayLength ?? 50;
  const replacement = options.replacement ?? '[REDACTED]';
  const sensitiveRe = options.sensitiveKeyPattern ?? DEFAULT_SENSITIVE_KEY_RE;
  const dropPrefixes = (options.dropKeyPrefixes ?? []).map((p) => p.toLowerCase());

  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return redactString(value, options);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (depth >= maxDepth) return '[TRUNCATED]';
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message, options) };
  }
  if (Array.isArray(value)) {
    return value.slice(0, maxArray).map((v) => redactPayload(v, options, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();
      if (dropPrefixes.some((prefix) => lowerKey.startsWith(prefix))) continue;
      out[key] =
        matchesKey(sensitiveRe, key) && v !== null && typeof v !== 'boolean'
          ? replacement
          : redactPayload(v, options, depth + 1);
    }
    return out;
  }
  return null;
}
