import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transformSync } from 'esbuild';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appVersionFromHeaders,
  captureDiagnostics,
  captureMaskedScreenshot,
  detectAppVersion,
  dumpSanitizedHtml,
  getSanitizedHtml,
} from '../src/playwright.js';
import { launchTestBrowser } from './helpers/browser.js';

function assertNoEsbuildNameHelpers(filePath: string): void {
  const src = fs.readFileSync(filePath, 'utf8');
  const compiled = transformSync(src, { loader: 'ts', keepNames: true, format: 'esm' }).code;
  const browserCall = /\.(evaluate|addInitScript)\(/g;
  for (const m of compiled.matchAll(browserCall)) {
    const start = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let i = start;
    let quote: string | null = null;
    while (i < compiled.length && depth > 0) {
      const ch = compiled[i];
      if (quote !== null) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      i += 1;
    }
    expect(compiled.slice(start, i - 1)).not.toContain('__name(');
  }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pii-artifacts-pw-'));
let seq = 0;

function freshDir(name: string): string {
  const dir = path.join(tmpRoot, `${name}-${seq++}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const PAGE_HTML = `<!DOCTYPE html><html><head><meta name="app-version" content="4.2.0"></head>
<body style="margin:0;background:#ffffff">
  <input id="pwd" type="password" value="hunter2" style="position:absolute;left:10px;top:10px;width:200px;height:40px;background:#ffffff;border:0">
  <input id="email" type="email" value="alice@acme.example" style="position:absolute;left:10px;top:70px;width:200px;height:40px;background:#ffffff;border:0">
  <input id="note" name="note" value="public" style="position:absolute;left:10px;top:130px;width:200px;height:40px;background:#ffffff;border:0">
  <textarea id="ta" style="position:absolute;left:10px;top:190px;">secret notes</textarea>
  <span id="pii-badge" data-pii style="position:absolute;left:10px;top:250px;">SSN-123-45-6789</span>
</body></html>`;

describe('esbuild keepNames browser compatibility', () => {
  it('emits no __name() inside page.evaluate callbacks in src/playwright.ts', () => {
    assertNoEsbuildNameHelpers('src/playwright.ts');
  });
});

describe('Playwright masked screenshots, sanitized DOM dumps, and version detection', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await launchTestBrowser();
    page = await browser.newPage({ viewport: { width: 400, height: 320 } });
    await page.setContent(PAGE_HTML);
    await page.fill('#note', 'typed by user');
    await page.fill('#email', 'bob@acme.example');
  });

  afterAll(async () => {
    await browser?.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function pixel(png: string, x: number, y: number): Promise<number[]> {
    const data = fs.readFileSync(png).toString('base64');
    const probe = await browser.newPage();
    try {
      return await probe.evaluate(
        async ({ src, px, py }) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          if (ctx === null) throw new Error('no 2d context');
          ctx.drawImage(img, 0, 0);
          return Array.from(ctx.getImageData(px, py, 1, 1).data);
        },
        { src: `data:image/png;base64,${data}`, px: x, py: y },
      );
    } finally {
      await probe.close();
    }
  }

  it('paints password, email, and [data-pii] elements black while keeping non-PII pixels intact', async () => {
    const out = path.join(freshDir('shots'), 'masked.png');
    const abs = await captureMaskedScreenshot(page, out);
    expect(abs).toBe(path.resolve(out));
    expect(fs.statSync(out).size).toBeGreaterThan(0);

    expect((await pixel(out, 100, 30)).slice(0, 3)).toEqual([0, 0, 0]); // #pwd
    expect((await pixel(out, 100, 90)).slice(0, 3)).toEqual([0, 0, 0]); // #email
    expect((await pixel(out, 30, 258)).slice(0, 3)).toEqual([0, 0, 0]); // #pii-badge
    expect((await pixel(out, 205, 165)).slice(0, 3)).toEqual([255, 255, 255]); // clean background
  });

  it('strips input values, textarea content, and [data-pii] text without mutating the live page', async () => {
    const htmlSnapshot = await getSanitizedHtml(page);
    expect(htmlSnapshot).toContain('id="email"');
    expect(htmlSnapshot).toContain('[REDACTED]');
    expect(htmlSnapshot).not.toMatch(/hunter2|alice@acme\.example|bob@acme\.example|public|typed by user|secret notes|SSN-123-45-6789/);

    const out = path.join(freshDir('dumps'), 'page.html');
    await dumpSanitizedHtml(page, out);
    expect(fs.readFileSync(out, 'utf8')).toBe(htmlSnapshot);

    // Live page remains intact
    expect(await page.inputValue('#email')).toBe('bob@acme.example');
    expect(await page.inputValue('#ta')).toBe('secret notes');
    expect(await page.locator('#pii-badge').textContent()).toBe('SSN-123-45-6789');
  });

  it('captures both screenshot and sanitized HTML in captureDiagnostics() and handles closed pages', async () => {
    const dir = freshDir('diag');
    const res = await captureDiagnostics(page, dir, 'step failure!', { now: () => 1_700_000_000_000 });
    expect(res.screenshot).toMatch(/2023-11-14T22-13-20-000Z-step_failure_\.png$/);
    expect(res.html).toMatch(/2023-11-14T22-13-20-000Z-step_failure_\.html$/);
    expect(fs.existsSync(res.screenshot!)).toBe(true);
    expect(fs.existsSync(res.html!)).toBe(true);

    const closedPage = await browser.newPage();
    await closedPage.close();
    expect(await captureDiagnostics(closedPage, dir, 'closed')).toEqual({ screenshot: null, html: null });
  });

  it('detects app version from headers, meta tags, and ng-version', async () => {
    expect(appVersionFromHeaders({ 'X-App-Version': '1.2.3' })).toBe('1.2.3');
    expect(appVersionFromHeaders({ 'content-type': 'text/html' })).toBeNull();

    expect(await detectAppVersion(page)).toBe('4.2.0');

    const probe = await browser.newPage();
    await probe.setContent('<p>no version</p>');
    expect(await detectAppVersion(probe)).toBe('unknown');

    await probe.setContent('<div ng-version="18.1.0"></div>');
    expect(await detectAppVersion(probe)).toBe('18.1.0');
    await probe.close();
  });
});
