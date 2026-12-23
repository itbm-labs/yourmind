import type { MindMap, VersionCheck } from '../types/mindmap';

export const MAP_FILE_SUFFIX = '.ymind';
export const LEGACY_MAP_FILE_SUFFIX = '.ymind.json';
export const CURRENT_SCHEMA_VERSION = 2;

export function hasMapSuffix(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(LEGACY_MAP_FILE_SUFFIX) || lower.endsWith(MAP_FILE_SUFFIX);
}

export function isLegacyMapSuffix(name: string): boolean {
  return name.toLowerCase().endsWith(LEGACY_MAP_FILE_SUFFIX);
}

export function stripMapSuffix(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(LEGACY_MAP_FILE_SUFFIX)) {
    return name.slice(0, -LEGACY_MAP_FILE_SUFFIX.length);
  }
  if (lower.endsWith(MAP_FILE_SUFFIX)) {
    return name.slice(0, -MAP_FILE_SUFFIX.length);
  }
  return name;
}

export function extractTitleFromPath(relPath: string): string {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1);
  return stripMapSuffix(base) || 'Untitled map';
}

export function isDevVersion(raw?: string): boolean {
  const trimmed = (raw ?? '').trim().replace(/^v/i, '');
  return trimmed === '' || trimmed === '0.0.0' || trimmed.endsWith('-dev');
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  let s = raw.trim().replace(/^v/i, '');
  if (!s) return null;
  const plus = s.indexOf('+');
  if (plus >= 0) s = s.slice(0, plus);
  let prePart = '';
  const dash = s.indexOf('-');
  if (dash >= 0) {
    prePart = s.slice(dash + 1);
    s = s.slice(0, dash);
  }
  const parts = s.split('.');
  if (parts.length < 1 || parts.length > 3) return null;
  const nums = [0, 0, 0];
  for (let i = 0; i < parts.length; i++) {
    if (!/^\d+$/.test(parts[i])) return null;
    nums[i] = Number.parseInt(parts[i], 10);
  }
  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    pre: prePart ? prePart.split('.') : [],
  };
}

/**
 * Compares two semantic version strings (ignoring leading "v" and build metadata).
 * Returns -1 if a < b, 0 if a == b, or 1 if a > b.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const na = a.trim().replace(/^v/i, '');
    const nb = b.trim().replace(/^v/i, '');
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;

  for (let i = 0; i < Math.min(pa.pre.length, pb.pre.length); i++) {
    const ia = pa.pre[i];
    const ib = pb.pre[i];
    if (ia === ib) continue;
    const numA = /^\d+$/.test(ia);
    const numB = /^\d+$/.test(ib);
    if (numA && numB) {
      const va = Number.parseInt(ia, 10);
      const vb = Number.parseInt(ib, 10);
      if (va !== vb) return va < vb ? -1 : 1;
    } else if (numA) {
      return -1;
    } else if (numB) {
      return 1;
    } else {
      return ia < ib ? -1 : 1;
    }
  }
  if (pa.pre.length !== pb.pre.length) {
    return pa.pre.length < pb.pre.length ? -1 : 1;
  }
  return 0;
}

/**
 * Evaluates whether a loaded mind map can be edited safely by runningVersion.
 * Matches internal/vault/schema.go CheckMapCompatibility byte-for-byte in behaviour.
 */
export function checkMapCompatibility(
  fileSchemaVersion: number,
  fileAppVersion: string | undefined,
  minAppVersion: string | undefined,
  runningVersion: string,
): VersionCheck {
  const cur = runningVersion.trim().replace(/^v/i, '');
  const fileApp = (fileAppVersion ?? '').trim().replace(/^v/i, '');
  const minApp = (minAppVersion ?? '').trim().replace(/^v/i, '');

  const base: VersionCheck = {
    status: 'ok',
    fileSchemaVersion,
    supportedSchemaVersion: CURRENT_SCHEMA_VERSION,
    ...(fileApp ? { fileAppVersion: fileApp } : {}),
    ...(cur ? { currentAppVersion: cur } : {}),
  };

  if (fileSchemaVersion > CURRENT_SCHEMA_VERSION) {
    return {
      ...base,
      status: 'update-required',
      ...(fileApp ? { requiredAppVersion: fileApp } : {}),
      reason: fileApp
        ? `This mind map uses schema v${fileSchemaVersion} (created with YourMind v${fileApp}), which is newer than this version (supports up to schema v${CURRENT_SCHEMA_VERSION}). Please update YourMind before editing.`
        : `This mind map uses schema v${fileSchemaVersion}, which is newer than this version (supports up to schema v${CURRENT_SCHEMA_VERSION}). Please update YourMind before editing.`,
    };
  }

  if (minApp && !isDevVersion(minApp) && !isDevVersion(cur) && compareSemver(minApp, cur) > 0) {
    return {
      ...base,
      status: 'update-required',
      requiredAppVersion: minApp,
      reason: `This mind map requires YourMind v${minApp} or newer (you are running v${cur}). Please update YourMind before editing.`,
    };
  }

  if (fileApp && !isDevVersion(fileApp) && !isDevVersion(cur) && compareSemver(fileApp, cur) > 0) {
    return {
      ...base,
      status: 'newer-app-version',
      requiredAppVersion: fileApp,
      reason: `This mind map was last saved with YourMind v${fileApp}, which is newer than your installed version (v${cur}). Update YourMind to edit safely without losing newer features.`,
    };
  }

  if (fileSchemaVersion < CURRENT_SCHEMA_VERSION) {
    return {
      ...base,
      status: 'migrated',
    };
  }

  return base;
}

export function isWriteBlocked(check?: VersionCheck | null): boolean {
  return check?.status === 'update-required' || check?.status === 'newer-app-version';
}

/**
 * Upgrades older schema documents (v0/v1) to CURRENT_SCHEMA_VERSION in memory.
 */
export function migrateMindMap(doc: MindMap): { map: MindMap; migratedFromVersion: number } {
  const orig = Number.isFinite(doc.version) && doc.version > 0 ? Math.floor(doc.version) : 1;
  if (doc.version >= CURRENT_SCHEMA_VERSION) {
    return { map: doc, migratedFromVersion: 0 };
  }
  return {
    map: {
      ...doc,
      version: CURRENT_SCHEMA_VERSION,
    },
    migratedFromVersion: orig,
  };
}
