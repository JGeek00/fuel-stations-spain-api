import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ── Mock the logger seam (RealtimeSync.job.spec pattern) ───────────────────
vi.mock('@/shared/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
// RED target: src/jobs/PolygonsDownload.job.ts runPolygonsDownloadNow (S2/D2).
// Assumption: the job accepts an optional polygons directory argument
// (runPolygonsDownloadNow(dir)) defaulting to MUNICIPALITY_POLYGONS_DIR, the
// same injectable-dir convention as the store (D2). Centroids are seeded
// directly into the MunicipalityCentroidsRepository singleton.
import * as jobModule from '@/jobs/PolygonsDownload.job';
import { logger } from '@/shared/utils/logger';
import * as centroidsModule from '@/infrastructure/persistence/MunicipalityCentroidsRepository';

const runPolygonsDownloadNow: (dir?: string) => Promise<unknown> =
  (jobModule as Record<string, any>).runPolygonsDownloadNow ??
  (jobModule as Record<string, any>).runPolygonDownloadNow ??
  (jobModule as Record<string, any>).downloadPolygonsNow ??
  (jobModule as Record<string, any>).default?.runPolygonsDownloadNow;

function resolveCentroidsRepo(): Record<string, any> {
  const mod = centroidsModule as Record<string, any>;
  const candidates = [
    mod.municipalityCentroidsRepository,
    mod.centroidsRepository,
    mod.default,
    mod.MunicipalityCentroidsRepository,
  ];
  return (candidates.find((c) => c && typeof c === 'object') ?? {}) as Record<string, any>;
}

const centroidsRepo = resolveCentroidsRepo();

function seedCentroids(codines: number[]) {
  centroidsRepo.replaceAll(
    new Map(codines.map((codine) => [codine, { latitude: 40.0, longitude: -3.0 }])),
  );
}

function clearCentroids() {
  const wipe = centroidsRepo.clear ?? centroidsRepo.reset ?? centroidsRepo.resetAll;
  if (typeof wipe === 'function') wipe.call(centroidsRepo);
  else centroidsRepo.replaceAll?.(new Map());
}

function polygonFor(codine5: string) {
  const n = parseInt(codine5, 10);
  const lon = -4 + (n % 1000) / 10000;
  const lat = 38 + (n % 100) / 100;
  return {
    type: 'Polygon',
    coordinates: [[[lon, lat], [lon + 0.01, lat], [lon + 0.01, lat + 0.01], [lon, lat + 0.01], [lon, lat]]],
  };
}

function parseCodinesFromUrl(rawUrl: unknown): string[] {
  const url = String(rawUrl);
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    decoded = url;
  }
  const inMatch = decoded.match(/IN\s*\(([^)]*)\)/i);
  if (inMatch) {
    return [...inMatch[1].matchAll(/\d{1,5}/g)].map((m) => m[0].padStart(5, '0'));
  }
  const eqMatch = decoded.match(/codine\s*=\s*'?\s*(\d{1,5})/i);
  if (eqMatch) return [eqMatch[1].padStart(5, '0')];
  return [];
}

function ignResponseFor(url: unknown) {
  const features = parseCodinesFromUrl(url).map((codine) => ({
    type: 'Feature',
    properties: { codine },
    geometry: polygonFor(codine),
  }));
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({ type: 'FeatureCollection', features }),
  };
}

function logText(): string {
  const lines: string[] = [];
  for (const level of ['info', 'warn', 'error'] as const) {
    for (const call of vi.mocked(logger[level]).mock.calls) {
      lines.push(
        call
          .map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg) ?? String(arg)))
          .join(' '),
      );
    }
  }
  return lines.join('\n');
}

function countMatches(pattern: RegExp): boolean {
  return pattern.test(logText());
}

let fetchMock: ReturnType<typeof vi.fn>;
const tmpDirs: string[] = [];

async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'polygons-download-'));
  tmpDirs.push(dir);
  return dir;
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock = vi.fn(async (url: unknown) => ignResponseFor(url));
  vi.stubGlobal('fetch', fetchMock);
  clearCentroids();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  clearCentroids();
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('runPolygonsDownloadNow (S2/D2)', () => {
  it('exposes runPolygonsDownloadNow as a function', () => {
    expect(typeof runPolygonsDownloadNow).toBe('function');
  });

  it('fresh dir: downloads all missing codines, writes geometry-only files and logs progress + summary', async () => {
    seedCentroids([28079, 4002, 10037]);
    const dir = await makeTmpDir();

    await runPolygonsDownloadNow(dir);

    for (const codine5 of ['28079', '04002', '10037']) {
      const content = JSON.parse(await readFile(join(dir, `${codine5}.json`), 'utf8'));
      expect(content).toEqual(polygonFor(codine5));
    }
    expect((await readdir(dir)).filter((f) => f.includes('.tmp'))).toEqual([]);

    const infoLines = vi.mocked(logger.info).mock.calls;
    // Start line (missing/total), at least one progress line, final summary.
    expect(infoLines.length >= 3 || /progress/i.test(logText())).toBe(true);
    expect(countMatches(/((missing|total)[^\d]{0,30}3|3[^\d]{0,30}(missing|total))/i)).toBe(true);
    expect(countMatches(/(downloaded[^\d]{0,20}3|3[^\d]{0,20}downloaded)/i)).toBe(true);
    expect(countMatches(/skipped/i)).toBe(true);
    expect(countMatches(/failed/i)).toBe(true);
  });

  it('warm dir with valid seeded files: zero polygon fetches, everything skipped', async () => {
    seedCentroids([28079, 4002, 10037]);
    const dir = await makeTmpDir();
    const seeded: Record<string, string> = {};
    for (const codine5 of ['28079', '04002', '10037']) {
      seeded[codine5] = JSON.stringify(polygonFor(codine5));
      await writeFile(join(dir, `${codine5}.json`), seeded[codine5], 'utf8');
    }

    await runPolygonsDownloadNow(dir);

    expect(fetchMock).not.toHaveBeenCalled();
    for (const codine5 of ['28079', '04002', '10037']) {
      expect(await readFile(join(dir, `${codine5}.json`), 'utf8')).toBe(seeded[codine5]);
    }
    expect(countMatches(/(skipped[^\d]{0,20}3|3[^\d]{0,20}skipped)/i)).toBe(true);
  });

  it('corrupt seeded file is redownloaded and overwritten', async () => {
    seedCentroids([28079, 4002, 10037]);
    const dir = await makeTmpDir();
    await writeFile(join(dir, '28079.json'), '{corrupt', 'utf8');
    const valid04002 = JSON.stringify(polygonFor('04002'));
    const valid10037 = JSON.stringify(polygonFor('10037'));
    await writeFile(join(dir, '04002.json'), valid04002, 'utf8');
    await writeFile(join(dir, '10037.json'), valid10037, 'utf8');

    await runPolygonsDownloadNow(dir);

    expect(JSON.parse(await readFile(join(dir, '28079.json'), 'utf8'))).toEqual(polygonFor('28079'));
    expect(await readFile(join(dir, '04002.json'), 'utf8')).toBe(valid04002);
    expect(await readFile(join(dir, '10037.json'), 'utf8')).toBe(valid10037);
    const fetchedCodines = fetchMock.mock.calls.flatMap((c: any[]) => parseCodinesFromUrl(c[0]));
    expect(fetchedCodines).toContain('28079');
    expect(fetchedCodines).not.toContain('04002');
    expect(fetchedCodines).not.toContain('10037');
  });

  it('manually seeded valid file is left untouched and excluded from fetches', async () => {
    seedCentroids([28079, 4002, 10037]);
    const dir = await makeTmpDir();
    const sentinel = JSON.stringify({
      type: 'Polygon',
      coordinates: [[[-9.9, 43.9], [-9.8, 43.9], [-9.8, 44.0], [-9.9, 44.0], [-9.9, 43.9]]],
    });
    await writeFile(join(dir, '28079.json'), sentinel, 'utf8');

    await runPolygonsDownloadNow(dir);

    expect(await readFile(join(dir, '28079.json'), 'utf8')).toBe(sentinel);
    const fetchedCodines = fetchMock.mock.calls.flatMap((c: any[]) => parseCodinesFromUrl(c[0]));
    expect(fetchedCodines).not.toContain('28079');
    expect(fetchedCodines).toEqual(expect.arrayContaining(['04002', '10037']));
  });

  it('one failing fetch chunk: failed counted, later chunks still processed, job resolves (never throws)', async () => {
    // 101 codines force more than one 100-codine chunk (D2) while staying
    // cheap; the stub rejects only the first fetch call, so a per-codine
    // implementation (first call = first codine) also satisfies this case.
    const codines = Array.from({ length: 101 }, (_, i) => 10001 + i);
    seedCentroids(codines);
    const dir = await makeTmpDir();

    let callCount = 0;
    fetchMock.mockImplementation(async (url: unknown) => {
      callCount += 1;
      if (callCount === 1) throw new Error('chunk request failed');
      return ignResponseFor(url);
    });

    await expect(runPolygonsDownloadNow(dir)).resolves.toBeUndefined();

    expect(countMatches(/(failed[^\d]{0,20}[1-9]|downloaded[^\d]{0,20}[1-9])/i)).toBe(true);
    // The second chunk (last codine) must have been processed despite the failure.
    const last = JSON.parse(await readFile(join(dir, '10101.json'), 'utf8'));
    expect(last).toEqual(polygonFor('10101'));
  });

  it('centroids not ready: warns, resolves, zero fetches and no files written', async () => {
    clearCentroids();
    const dir = await makeTmpDir();

    await expect(runPolygonsDownloadNow(dir)).resolves.toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
    expect(countMatches(/centroid/i)).toBe(true);
    expect(countMatches(/(not ready|skip)/i)).toBe(true);
  });
});
