import { describe, expect, it } from 'vitest';
import { redactPayload, redactString } from '../src/redact.js';

describe('PII payload redaction (zero-dependency)', () => {
  it('scrubs inline emails, document IDs, phone numbers, and custom value patterns', () => {
    const text = 'User john.doe@acme.example ID AB1234567 phone +1 555-123-4567 key=sk_live_998877';
    expect(redactString(text, { extraValuePatterns: [/sk_live_\w+/g] })).toBe(
      'User [REDACTED] ID [REDACTED] phone [REDACTED] key=[REDACTED]',
    );
  });

  it('truncates long strings while preserving readability', () => {
    const long = 'a'.repeat(50);
    expect(redactString(long, { maxStringLength: 10 })).toBe(`${'a'.repeat(10)}…`);
  });

  it('redacts sensitive keys, drops configured prefixes, and handles Errors, arrays, and depth limits', () => {
    const payload = {
      status: 'error',
      retryable: false,
      USER_PII_NAME: 'Alice',
      USER_PII_DOB: '1990-01-01',
      authToken: 'jwt-secret-value',
      profile: {
        email: 'alice@acme.example',
        firstName: 'Alice',
        isVerified: true,
        notes: 'Reach me at bob@acme.example',
      },
      err: new Error('Failed for carol@acme.example'),
      items: [1, 2, 3, 4],
      deep: { a: { b: { c: { d: 'too-deep' } } } },
    };

    const out = redactPayload(payload, {
      dropKeyPrefixes: ['USER_PII_'],
      maxArrayLength: 2,
      maxDepth: 3,
    }) as Record<string, unknown>;

    expect(out).not.toHaveProperty('USER_PII_NAME');
    expect(out).not.toHaveProperty('USER_PII_DOB');
    expect(out.status).toBe('error');
    expect(out.retryable).toBe(false);
    expect(out.authToken).toBe('[REDACTED]');
    expect(out.profile).toEqual({
      email: '[REDACTED]',
      firstName: '[REDACTED]',
      isVerified: true,
      notes: 'Reach me at [REDACTED]',
    });
    expect(out.err).toEqual({ name: 'Error', message: 'Failed for [REDACTED]' });
    expect(out.items).toEqual([1, 2]);
    expect((out.deep as { a: { b: unknown } }).a.b).toBe('[TRUNCATED]');
  });
});
