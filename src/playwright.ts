import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from 'playwright';

export const DEFAULT_MASK_SELECTORS: readonly string[] = [
  'input[type="password"]',
  'input[type="email"]',
  'input[type="tel"]',
  'input[autocomplete="one-time-code"]',
  'input[autocomplete^="cc-"]',
  'input[name*="otp" i]',
  'input[name*="token" i]',
  'input[name*="secret" i]',
  'input[name*="ssn" i]',
  'input[name*="passport" i]',
  'input[formcontrolname*="email" i]',
  'input[formcontrolname*="phone" i]',
  'input[formcontrolname*="password" i]',
  '[data-pii]',
  '[data-sensitive]',
];

export const DEFAULT_HTML_MASK_TEXT_SELECTORS: readonly string[] = ['[data-pii]', '[data-sensitive]'];

export interface MaskedScreenshotOptions {
  /** Overrides `DEFAULT_MASK_SELECTORS` when provided. */
  maskSelectors?: readonly string[];
  /** Additional selectors appended to `DEFAULT_MASK_SELECTORS`. */
  extraMaskSelectors?: readonly string[];
  /** Mask fill color passed to Playwright. Defaults to `'#000000'`. */
  maskColor?: string;
  /** Capture full scrollable page. Defaults to `true`. */
  fullPage?: boolean;
}

export interface SanitizeHtmlOptions {
  /** Selectors whose non-control text content should be replaced with `'[REDACTED]'` in the HTML clone. */
  maskTextSelectors?: readonly string[];
}

export interface CaptureDiagnosticsOptions {
  screenshotOptions?: MaskedScreenshotOptions;
  htmlOptions?: SanitizeHtmlOptions;
  /** Clock override for deterministic artifact filenames in tests. */
  now?: () => number;
}

export interface DiagnosticsCaptureResult {
  screenshot: string | null;
  html: string | null;
}

function fileStamp(ts: number): string {
  return new Date(ts).toISOString().replace(/[:.]/g, '-');
}

function buildMaskLocators(page: Page, options: MaskedScreenshotOptions = {}): Locator[] {
  const base = options.maskSelectors ?? DEFAULT_MASK_SELECTORS;
  const combined = [...new Set([...base, ...(options.extraMaskSelectors ?? [])])];
  return combined.map((selector) => page.locator(selector));
}

/** Captures a screenshot with passwords, OTPs, emails, and PII controls painted over. */
export async function captureMaskedScreenshot(
  page: Page,
  outPath: string,
  options: MaskedScreenshotOptions = {},
): Promise<string> {
  const abs = path.resolve(outPath);
  await fs.promises.mkdir(path.dirname(abs), { recursive: true });
  await page.screenshot({
    path: abs,
    fullPage: options.fullPage ?? true,
    mask: buildMaskLocators(page, options),
    maskColor: options.maskColor ?? '#000000',
  });
  return abs;
}

/**
 * Clones the DOM and strips `<input>` values, `<textarea>` text, `<option selected>` flags,
 * and `[data-pii]`/`[data-sensitive]` text without touching the live page.
 */
export async function getSanitizedHtml(
  page: Page,
  options: SanitizeHtmlOptions = {},
): Promise<string> {
  const textSelectors = options.maskTextSelectors ?? DEFAULT_HTML_MASK_TEXT_SELECTORS;
  return page.evaluate((maskSelectors) => {
    // Browser-side code: avoid named inner functions (esbuild keepNames wraps them in __name).
    const clone = document.documentElement.cloneNode(true) as HTMLElement;
    for (const input of Array.from(clone.querySelectorAll('input'))) {
      input.value = '';
      input.removeAttribute('value');
      if (input.type === 'checkbox' || input.type === 'radio') input.removeAttribute('checked');
    }
    for (const ta of Array.from(clone.querySelectorAll('textarea'))) {
      ta.value = '';
      ta.textContent = '';
    }
    for (const opt of Array.from(clone.querySelectorAll('option'))) {
      opt.removeAttribute('selected');
    }
    for (const selector of maskSelectors) {
      for (const el of Array.from(clone.querySelectorAll(selector))) {
        if (!el.querySelector('input, textarea, select')) {
          el.textContent = '[REDACTED]';
        }
      }
    }
    return `<!DOCTYPE html>\n${clone.outerHTML}`;
  }, [...textSelectors]);
}

/** Writes the sanitized DOM snapshot to `outPath` and returns the resolved path. */
export async function dumpSanitizedHtml(
  page: Page,
  outPath: string,
  options: SanitizeHtmlOptions = {},
): Promise<string> {
  const abs = path.resolve(outPath);
  const html = await getSanitizedHtml(page, options);
  await fs.promises.mkdir(path.dirname(abs), { recursive: true });
  await fs.promises.writeFile(abs, html, 'utf8');
  return abs;
}

/**
 * Best-effort masked screenshot + sanitized HTML dump named `<stamp>-<label>.{png,html}`.
 * Never throws when a page is closed or a capture step fails.
 */
export async function captureDiagnostics(
  page: Page,
  artifactsDir: string,
  label: string,
  options: CaptureDiagnosticsOptions = {},
): Promise<DiagnosticsCaptureResult> {
  const safeLabel = label.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'diag';
  const now = options.now ?? Date.now;
  const base = path.resolve(artifactsDir, `${fileStamp(now())}-${safeLabel}`);
  let screenshot: string | null = null;
  let html: string | null = null;
  if (!page.isClosed()) {
    [screenshot, html] = await Promise.all([
      captureMaskedScreenshot(page, `${base}.png`, options.screenshotOptions).catch(() => null),
      dumpSanitizedHtml(page, `${base}.html`, options.htmlOptions).catch(() => null),
    ]);
  }
  return { screenshot, html };
}

const VERSION_HEADER_NAMES = ['x-app-version', 'x-portal-version', 'x-version', 'x-build-version'];
const VERSION_RE = /^[\w.+-]{1,64}$/;

function cleanVersion(raw: string | null | undefined): string | null {
  const v = raw?.trim() ?? '';
  return VERSION_RE.test(v) ? v : null;
}

/** Extracts application version from response headers (`x-app-version`, `x-version`, etc.), or `null`. */
export function appVersionFromHeaders(headers: Record<string, string>): string | null {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  for (const name of VERSION_HEADER_NAMES) {
    const v = cleanVersion(lower.get(name));
    if (v !== null) return v;
  }
  return null;
}

/** Detects application version from `<meta name="app-version|version|build...">` or `[ng-version]`, else `'unknown'`. */
export async function detectAppVersion(page: Page): Promise<string> {
  if (page.isClosed()) return 'unknown';
  try {
    const raw = await page.evaluate(() => {
      const names = ['app-version', 'portal-version', 'version', 'build-version', 'build'];
      for (const name of names) {
        const el = document.querySelector(`meta[name="${name}" i], meta[property="${name}" i]`);
        const content = el?.getAttribute('content');
        if (content !== null && content !== undefined && content.trim() !== '') return content;
      }
      return document.querySelector('[ng-version]')?.getAttribute('ng-version') ?? null;
    });
    return cleanVersion(raw) ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
