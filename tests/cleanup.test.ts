import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DAY_MS,
  cleanupArtifacts,
  isProtectedArtifact,
  isRetainedArtifact,
} from '../src/cleanup.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pii-artifacts-cleanup-'));
let seq = 0;

function freshDir(name: string): string {
  const dir = path.join(tmpRoot, `${name}-${seq++}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const NOW = 1_800_000_000_000;

function touch(file: string, ageMs: number, content = 'x'): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, content);
  const t = new Date(NOW - ageMs);
  fs.utimesSync(file, t, t);
  return file;
}

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('artifact retention & cleanup', () => {
  it('classifies protected and retained artifact filenames including custom rules', () => {
    expect(isProtectedArtifact('invoice.PDF')).toBe(true);
    expect(isProtectedArtifact('runtime-state.json')).toBe(true);
    expect(isProtectedArtifact('last-success.json')).toBe(true);
    expect(
      isProtectedArtifact('2026-summary.json', { protectedFilePatterns: [/-summary\.json$/i] }),
    ).toBe(true);

    expect(isRetainedArtifact('run-123.log')).toBe(true);
    expect(isRetainedArtifact('other.log')).toBe(false);
    expect(isRetainedArtifact('2026-report.json')).toBe(true);
    expect(isRetainedArtifact('accounts.json')).toBe(false);
  });

  it('removes old diagnostics while preserving PDFs, protected files, and fresh artifacts', async () => {
    const art = freshDir('art');
    const old = 8 * DAY_MS;
    const oldFiles = [
      'a.png',
      'b.jpg',
      'c.html',
      'trace.zip',
      'run-1700.log',
      '2026-report.json',
      'nested/d.png',
    ].map((n) => touch(path.join(art, n), old));

    const keep = [
      touch(path.join(art, 'receipt.pdf'), old),
      touch(path.join(art, 'runtime-state.json'), old),
      touch(path.join(art, 'last-success.json'), old),
      touch(path.join(art, '2026-audit-summary.json'), old),
      touch(path.join(art, 'notes.txt'), old),
      touch(path.join(art, 'fresh.png'), 2 * DAY_MS),
      touch(path.join(art, 'fresh-report.json'), 1_000),
    ];

    const res = await cleanupArtifacts({
      artifactsDir: art,
      retentionDays: 7,
      protectedFilePatterns: [/-audit-summary\.json$/i],
      now: NOW,
    });

    for (const f of oldFiles) expect(fs.existsSync(f)).toBe(false);
    for (const f of keep) expect(fs.existsSync(f)).toBe(true);
    expect(res.deletedFiles.sort()).toEqual(oldFiles.sort());
    expect(res.skipped).toEqual([]);
  });

  it('removes only expired, inactive session directories matching dirNamePattern', async () => {
    const art = freshDir('art');
    const profiles = freshDir('profiles');
    const ttlMs = 5 * DAY_MS; // max(7d, 2 * 5d) = 10d

    const mk = (owner: string, name: string, ageMs: number): string => {
      const dir = path.join(profiles, owner, name);
      touch(path.join(dir, 'Default', 'Cookies'), ageMs);
      const t = new Date(NOW - ageMs);
      fs.utimesSync(dir, t, t);
      return dir;
    };

    const stale = mk('acc-1', 's-1700000000000-deadbeef', 11 * DAY_MS);
    const young = mk('acc-1', 's-1700000000001-0badf00d', 9 * DAY_MS);
    const active = mk('acc-2', 's-1700000000002-cafebabe', 30 * DAY_MS);
    const protectedDir = mk('acc-3', 's-1700000000003-feedface', 30 * DAY_MS);
    const direct = mk('acc-1', 'direct', 30 * DAY_MS);
    const otherPattern = mk('acc-4', 's-1700000000005-DEADBEEF', 30 * DAY_MS);

    const res = await cleanupArtifacts({
      artifactsDir: art,
      retentionDays: 7,
      now: NOW,
      sessionDirs: {
        dir: profiles,
        dirNamePattern: /^s-\d+-[0-9a-f]{8}$/,
        ttlMs,
        activeIds: ['s-1700000000002-cafebabe'],
        protectedPaths: [protectedDir],
      },
    });

    expect(fs.existsSync(stale)).toBe(false);
    for (const d of [young, active, protectedDir, direct, otherPattern]) {
      expect(fs.existsSync(d)).toBe(true);
    }
    expect(res.deletedSessionDirs).toEqual([stale]);
  });

  it('tolerates missing directories and ignores nested sessionDirs inside artifactsDir', async () => {
    const missing = path.join(tmpRoot, 'does-not-exist');
    const missingRes = await cleanupArtifacts({
      artifactsDir: missing,
      retentionDays: 7,
      sessionDirs: { dir: path.join(missing, 'sessions'), dirNamePattern: /^s-/, ttlMs: 1_000 },
    });
    expect(missingRes).toEqual({ deletedFiles: [], deletedSessionDirs: [], skipped: [] });

    const art = freshDir('nested-art');
    const sessions = path.join(art, 'sessions');
    const keepPng = touch(path.join(sessions, 'acc-1', 'direct', 'thumb.png'), 30 * DAY_MS);
    const oldPng = touch(path.join(art, 'old.png'), 30 * DAY_MS);

    await cleanupArtifacts({
      artifactsDir: art,
      retentionDays: 7,
      now: NOW,
      sessionDirs: { dir: sessions, dirNamePattern: /^s-/, ttlMs: 1_000 },
    });

    expect(fs.existsSync(keepPng)).toBe(true);
    expect(fs.existsSync(oldPng)).toBe(false);
  });
});
