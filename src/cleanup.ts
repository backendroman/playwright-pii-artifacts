import fs from 'node:fs';
import path from 'node:path';

export const DAY_MS = 86_400_000;

export const DEFAULT_PROTECTED_EXTENSIONS: readonly string[] = ['.pdf'];
export const DEFAULT_PROTECTED_FILE_NAMES: readonly string[] = ['runtime-state.json', 'last-success.json'];
export const DEFAULT_RETAINED_EXTENSIONS: readonly string[] = ['.png', '.jpg', '.jpeg', '.html', '.zip'];
export const DEFAULT_RETAINED_PATTERNS: readonly RegExp[] = [/^run-.*\.log$/i, /-report\.json$/i];

export interface ArtifactClassificationRules {
  protectedExtensions?: readonly string[];
  protectedFileNames?: readonly string[];
  protectedFilePatterns?: readonly RegExp[];
  retainedExtensions?: readonly string[];
  retainedFilePatterns?: readonly RegExp[];
}

export interface SessionDirCleanupOptions {
  /** Root directory containing owner/session subdirectories (e.g. browser profiles). */
  dir: string;
  /** Regex matching disposable session directory names (e.g. `/^s-\d+-[0-9a-f]{8}$/`). */
  dirNamePattern: RegExp;
  /** Base TTL in ms; actual threshold is `max(retentionDays * DAY_MS, ttlMs * 2)`. */
  ttlMs: number;
  /** Directory names currently in use that must not be removed. */
  activeIds?: Iterable<string>;
  /** Specific directory paths that must never be removed. */
  protectedPaths?: Iterable<string>;
}

export interface CleanupArtifactsOptions extends ArtifactClassificationRules {
  artifactsDir: string;
  retentionDays: number;
  sessionDirs?: SessionDirCleanupOptions;
  /** Clock override for deterministic tests. */
  now?: number;
}

export interface CleanupResult {
  deletedFiles: string[];
  deletedSessionDirs: string[];
  /** Paths skipped because of `EBUSY` / `EPERM` / `ENOTEMPTY` / `EACCES`. */
  skipped: string[];
}

function matchesAnyPattern(patterns: readonly RegExp[], name: string): boolean {
  return patterns.some((re) => {
    re.lastIndex = 0;
    return re.test(name);
  });
}

/** Returns `true` for protected outputs (PDF confirmations, state files, custom protected names/patterns). */
export function isProtectedArtifact(name: string, rules: ArtifactClassificationRules = {}): boolean {
  const lower = name.toLowerCase();
  const protectedExts = (rules.protectedExtensions ?? DEFAULT_PROTECTED_EXTENSIONS).map((e) => e.toLowerCase());
  const protectedNames = new Set(
    (rules.protectedFileNames ?? DEFAULT_PROTECTED_FILE_NAMES).map((n) => n.toLowerCase()),
  );
  if (protectedExts.some((ext) => lower.endsWith(ext))) return true;
  if (protectedNames.has(lower)) return true;
  if (rules.protectedFilePatterns && matchesAnyPattern(rules.protectedFilePatterns, name)) return true;
  return false;
}

/** Returns `true` for diagnostic files (screenshots, HTML dumps, traces, run logs, reports) governed by `retentionDays`. */
export function isRetainedArtifact(name: string, rules: ArtifactClassificationRules = {}): boolean {
  if (isProtectedArtifact(name, rules)) return false;
  const lower = name.toLowerCase();
  const ext = path.extname(lower);
  const retainedExts = new Set(
    (rules.retainedExtensions ?? DEFAULT_RETAINED_EXTENSIONS).map((e) => e.toLowerCase()),
  );
  if (retainedExts.has(ext)) return true;
  const retainedPatterns = rules.retainedFilePatterns ?? DEFAULT_RETAINED_PATTERNS;
  return matchesAnyPattern(retainedPatterns, name);
}

function errnoCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

async function safeRemove(target: string, recursive: boolean, result: CleanupResult): Promise<boolean> {
  try {
    await fs.promises.rm(target, { recursive, force: true });
    return true;
  } catch (err) {
    const code = errnoCode(err);
    if (code === 'EBUSY' || code === 'EPERM' || code === 'ENOTEMPTY' || code === 'EACCES') {
      result.skipped.push(target);
      return false;
    }
    throw err;
  }
}

function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function readDirSafe(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (errnoCode(err) === 'ENOENT' || errnoCode(err) === 'ENOTDIR') return [];
    throw err;
  }
}

async function mtimeMs(target: string): Promise<number | null> {
  try {
    return (await fs.promises.stat(target)).mtimeMs;
  } catch {
    return null;
  }
}

async function cleanArtifactsDir(
  dir: string,
  sessionRootAbs: string | null,
  cutoff: number,
  rules: ArtifactClassificationRules,
  result: CleanupResult,
): Promise<void> {
  const entries = await readDirSafe(dir);
  await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (sessionRootAbs !== null && isInside(full, sessionRootAbs)) return;
        await cleanArtifactsDir(full, sessionRootAbs, cutoff, rules, result);
        return;
      }
      if (!entry.isFile() || !isRetainedArtifact(entry.name, rules)) return;
      const mtime = await mtimeMs(full);
      if (mtime === null || mtime >= cutoff) return;
      if (await safeRemove(full, false, result)) result.deletedFiles.push(full);
    }),
  );
}

async function cleanSessionDirs(
  sessionRootAbs: string,
  cutoff: number,
  dirNamePattern: RegExp,
  activeIds: ReadonlySet<string>,
  protectedPaths: readonly string[],
  result: CleanupResult,
): Promise<void> {
  const owners = await readDirSafe(sessionRootAbs);
  await Promise.all(
    owners.map(async (owner) => {
      if (!owner.isDirectory()) return;
      const ownerDir = path.join(sessionRootAbs, owner.name);
      const entries = await readDirSafe(ownerDir);
      await Promise.all(
        entries.map(async (entry) => {
          if (!entry.isDirectory()) return;
          dirNamePattern.lastIndex = 0;
          if (!dirNamePattern.test(entry.name)) return;
          if (activeIds.has(entry.name)) return;
          const full = path.join(ownerDir, entry.name);
          if (protectedPaths.some((p) => samePath(p, full) || isInside(p, full))) return;
          const mtime = await mtimeMs(full);
          if (mtime === null || mtime >= cutoff) return;
          if (await safeRemove(full, true, result)) result.deletedSessionDirs.push(full);
        }),
      );
    }),
  );
}

/**
 * Deletes diagnostic artifacts older than `retentionDays` and optional expired session/profile
 * directories while preserving protected files and gracefully skipping locked paths (`EBUSY`/`EPERM`).
 */
export async function cleanupArtifacts(options: CleanupArtifactsOptions): Promise<CleanupResult> {
  const result: CleanupResult = { deletedFiles: [], deletedSessionDirs: [], skipped: [] };
  const now = options.now ?? Date.now();
  const retentionMs = Math.max(0, options.retentionDays) * DAY_MS;
  const artifactsAbs = path.resolve(options.artifactsDir);
  const sessionRootAbs = options.sessionDirs ? path.resolve(options.sessionDirs.dir) : null;

  await cleanArtifactsDir(artifactsAbs, sessionRootAbs, now - retentionMs, options, result);

  if (options.sessionDirs && sessionRootAbs !== null) {
    const sessionAgeMs = Math.max(retentionMs, Math.max(0, options.sessionDirs.ttlMs) * 2);
    const activeSet = new Set(options.sessionDirs.activeIds ?? []);
    const protectedList = [...(options.sessionDirs.protectedPaths ?? [])].filter((p) => p !== '');
    await cleanSessionDirs(
      sessionRootAbs,
      now - sessionAgeMs,
      options.sessionDirs.dirNamePattern,
      activeSet,
      protectedList,
      result,
    );
  }

  return result;
}
