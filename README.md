[English](./README.md) | [Русский](./README.ru.md)

# playwright-pii-artifacts

Privacy-by-design E2E diagnostics and artifact management for Playwright: **recursive PII payload redactor**, **masked screenshots**, **non-destructive sanitized DOM dumps**, and **Windows-safe retention cleanup**.

## Why?

When E2E tests or automation jobs fail on login, checkout, or profile forms, uploading debug artifacts to CI/Slack often leaks sensitive user data:
- Full-page screenshots capture typed passwords, emails, OTP codes, and tax/document numbers.
- Dumping `page.content()` exports attributes/DOM state (while missing typed `.value` state or leaving `[data-pii]` badges exposed).
- Naive `JSON.stringify(errorPayload)` logs credentials, authorization headers, and inline emails/phones.
- CI artifact directories accumulate unbounded screenshots and locked browser profile folders (`EBUSY` / `EPERM` on Windows).

`playwright-pii-artifacts` provides drop-in sanitization before anything touches disk or logs.

## Features

- **Zero-Dependency Payload Redactor (`playwright-pii-artifacts/redact`)**:
  - Recursively scrubs sensitive keys (`password`, `token`, `otp`, `email`, `phone`, `ssn`, etc.), drops configurable key prefixes (`dropKeyPrefixes`), masks inline emails/document IDs/phone strings, and caps depth/string/array sizes.
- **Masked Screenshots & Non-Destructive Sanitized HTML (`playwright-pii-artifacts`)**:
  - `captureMaskedScreenshot(page, outPath, opts?)` paints over password, email, tel, OTP, credit-card, `[data-pii]`, and `[data-sensitive]` elements in `#000000`.
  - `getSanitizedHtml(page, opts?)` / `dumpSanitizedHtml(page, outPath, opts?)` clones the DOM, strips all `<input>`, `<textarea>`, `<option selected>`, and `[data-pii]` values, while leaving the live page untouched.
  - `captureDiagnostics(page, dir, label, opts?)` saves both `.png` and `.html` best-effort without crashing on closed pages.
  - `detectAppVersion(page)` & `appVersionFromHeaders(headers)` extract `<meta>` / `[ng-version]` / `x-app-version` tags for failure reports.
- **Retention & Session Dir Cleanup (`playwright-pii-artifacts/cleanup`)**:
  - Removes expired screenshots, HTML dumps, traces, run logs, and `-report.json` files while keeping `.pdf` confirmations and state files (`runtime-state.json`, `last-success.json`).
  - Cleans inactive disposable session directories matching a regex pattern and gracefully skips locked Windows paths (`EBUSY` / `EPERM`).

## Architecture

```mermaid
flowchart LR
    Page["Live Playwright Page"] --> Mask["captureMaskedScreenshot()\nMasks passwords/OTP/PII"]
    Page --> San["dumpSanitizedHtml()\nClones DOM, blanks inputs"]
    Payload["Error / API Payload"] --> Redact["redactPayload()\nKeys + regex + depth cap"]
    Disk["Artifacts Directory"] --> Clean["cleanupArtifacts()\nRetention + protected files"]
```

## Installation

```bash
npm install -D playwright-pii-artifacts playwright
```

Use standalone redaction or cleanup in non-Playwright Node services with zero runtime dependencies:

```ts
import { redactPayload } from 'playwright-pii-artifacts/redact';
import { cleanupArtifacts } from 'playwright-pii-artifacts/cleanup';
```

## Quick Start

### 1. Capture Privacy-Safe Failure Diagnostics in Playwright

```ts
import { captureDiagnostics, detectAppVersion } from 'playwright-pii-artifacts';

const appVersion = await detectAppVersion(page);
const { screenshot, html } = await captureDiagnostics(page, './artifacts', 'checkout-error', {
  screenshotOptions: { extraMaskSelectors: ['#custom-ssn-field'] },
});

console.log({ appVersion, screenshot, html });
```

### 2. Redact API / Error Payloads Before Logging

```ts
import { redactPayload } from 'playwright-pii-artifacts/redact';

const safePayload = redactPayload(
  {
    USER_SECRET_KEY: 'omit-me',
    authorization: 'Bearer eyJ...',
    message: 'Rejected request for alice@example.com (+1 555-010-2030)',
  },
  { dropKeyPrefixes: ['USER_SECRET_'] },
);
```

### 3. Clean Up Expired Diagnostics Safely

```ts
import { cleanupArtifacts } from 'playwright-pii-artifacts/cleanup';

const result = await cleanupArtifacts({
  artifactsDir: './artifacts',
  retentionDays: 7,
  sessionDirs: {
    dir: './profiles',
    dirNamePattern: /^s-\d+-[0-9a-f]{8}$/,
    ttlMs: 3_600_000,
    activeIds: ['s-1700000000002-cafebabe'],
  },
});
```

## API Reference

| Export | Module | Description |
| :--- | :--- | :--- |
| `redactString(value, opts?)` | `/redact` | Scrubs emails, document IDs, phone numbers, and custom regexes |
| `redactPayload(value, opts?)` | `/redact` | Recursively masks sensitive keys, strips prefixes, caps depth/size |
| `captureMaskedScreenshot(page, out, opts?)` | `.` | Full-page screenshot with PII selectors masked in solid color |
| `getSanitizedHtml(page, opts?)` | `.` | Returns sanitized HTML clone without modifying the live page |
| `dumpSanitizedHtml(page, out, opts?)` | `.` | Writes `getSanitizedHtml()` output to disk |
| `captureDiagnostics(page, dir, label, opts?)` | `.` | Best-effort masked `.png` + sanitized `.html` capture |
| `detectAppVersion(page)` / `appVersionFromHeaders(h)` | `.` | Reads `<meta>`, `[ng-version]`, and version headers |
| `cleanupArtifacts(opts)` | `/cleanup` | Removes expired diagnostics & session dirs, preserves protected files |
| `isProtectedArtifact(name, rules?)` | `/cleanup` | Checks whether a filename is exempt from retention cleanup |
| `isRetainedArtifact(name, rules?)` | `/cleanup` | Checks whether a filename falls under `retentionDays` |

## Testing & Build

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

[MIT](./LICENSE)
