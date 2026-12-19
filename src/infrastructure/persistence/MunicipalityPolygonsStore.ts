import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { logger } from '@/shared/utils/logger';
import { fetchPolygonGeometries, isValidPolygonGeometry } from '@/infrastructure/providers/ign/ign-polygons-api.service';
import type { MunicipalityGeometry, IMunicipalityPolygonsStore } from '@/application/ports/repositories';

/**
 * Fixed polygons directory, cwd-relative on purpose — intentionally NOT
 * configurable via environment variable (see README). In Docker the WORKDIR
 * is /app, so this resolves to /app/data/municipality-polygons (host /data
 * bind-mounted there by compose); in dev (run from the api project root) it
 * resolves to <project>/data/municipality-polygons (gitignored). Functions
 * accept a dir override defaulting to this constant so tests can use tmp dirs.
 */
export const MUNICIPALITY_POLYGONS_DIR = join(process.cwd(), 'data', 'municipality-polygons');

const MEMORY_CACHE_MAX = 256;

// Module-level FIFO cache: oldest-inserted entry is evicted first. Keys are
// `${dir}:${codine5}` so the same codine in different dirs never collides.
const memoryCache = new Map<string, MunicipalityGeometry>();

function cacheKey(dir: string, codine5: string): string {
  return `${dir}:${codine5}`;
}

function remember(dir: string, codine5: string, geometry: MunicipalityGeometry): void {
  const key = cacheKey(dir, codine5);
  if (memoryCache.has(key)) {
    memoryCache.set(key, geometry);
    return;
  }
  if (memoryCache.size >= MEMORY_CACHE_MAX) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) memoryCache.delete(oldest);
  }
  memoryCache.set(key, geometry);
}

/**
 * Boundary validation for codines (this store is an exported port, so callers
 * cannot be trusted): only 1-5 digits after String(). Anything else is a
 * path-traversal / query-injection attempt and must never reach the
 * filesystem or an upstream request.
 */
function normalizeCodine(codine: unknown): string | null {
  const raw = String(codine).trim();
  return /^\d{1,5}$/.test(raw) ? raw.padStart(5, '0') : null;
}

/**
 * Validates a geometry-only payload: either a parsed geometry object or a
 * file path whose contents must parse to a Polygon/MultiPolygon with a
 * non-empty coordinates array. Anything unreadable/invalid is false
 * (treated as missing by callers).
 */
export async function isValidGeometryFile(filePathOrGeometry: unknown): Promise<boolean> {
  if (typeof filePathOrGeometry === 'string') {
    try {
      const parsed = JSON.parse(await readFile(filePathOrGeometry, 'utf8')) as unknown;
      return isValidPolygonGeometry(parsed);
    } catch {
      return false;
    }
  }
  return isValidPolygonGeometry(filePathOrGeometry);
}

export function isValidGeometry(value: unknown): boolean {
  return isValidPolygonGeometry(value);
}

/**
 * Atomically writes the geometry-only JSON for a codine: write to a tmp file
 * in the same directory, then rename over the target. The directory is
 * created recursively (host /data is bind-mounted to /app/data by compose,
 * this subdir is ours to create).
 */
export async function writeGeometryAtomic(
  codine5: string,
  geometry: MunicipalityGeometry,
  dir: string = MUNICIPALITY_POLYGONS_DIR,
): Promise<void> {
  // Invalid codine -> TypeError before any filesystem access (the download
  // job's per-file catch counts a throw as a failed file).
  const codine = normalizeCodine(codine5);
  if (!codine) {
    throw new TypeError(`Invalid municipality codine: ${JSON.stringify(String(codine5))}`);
  }
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${codine}.json`);
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(tmp, JSON.stringify(geometry), 'utf8');
    await rename(tmp, file);
  } catch (error) {
    // Best-effort: never leave an orphan tmp file behind on failure.
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

async function readGeometryFile(codine5: string, dir: string): Promise<MunicipalityGeometry | null> {
  try {
    const parsed = JSON.parse(await readFile(join(dir, `${codine5}.json`), 'utf8')) as unknown;
    return isValidPolygonGeometry(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Resolves a boundary geometry: memory FIFO cache -> valid disk file ->
 * on-demand single-codine IGN fetch (disk+memory populated; a disk write
 * failure is warn-only and still returns the geometry). Null when every
 * source fails — the caller surfaces that as 503.
 */
export async function getGeometry(
  codine5: string,
  dir: string = MUNICIPALITY_POLYGONS_DIR,
): Promise<MunicipalityGeometry | null> {
  // Invalid codine -> null without touching the filesystem or upstream.
  const codine = normalizeCodine(codine5);
  if (!codine) return null;

  const cached = memoryCache.get(cacheKey(dir, codine));
  if (cached) return cached;

  const onDisk = await readGeometryFile(codine, dir);
  if (onDisk) {
    remember(dir, codine, onDisk);
    return onDisk;
  }

  const fetched = await fetchPolygonGeometries([codine]);
  const geometry = fetched?.get(codine);
  if (!geometry) return null;

  remember(dir, codine, geometry);
  try {
    await writeGeometryAtomic(codine, geometry, dir);
  } catch (error) {
    // Disk is a cache, not the source of truth: serve the fetched geometry.
    logger.warn(`Failed to persist polygon for ${codine} (serving fetched geometry)`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return geometry;
}

export const municipalityPolygonsStore: IMunicipalityPolygonsStore = {
  getGeometry,
  isValidGeometryFile,
  writeGeometryAtomic,
};

export default municipalityPolygonsStore;
