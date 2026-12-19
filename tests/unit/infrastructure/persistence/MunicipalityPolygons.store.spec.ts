import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@/shared/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// RED target: src/infrastructure/persistence/MunicipalityPolygonsStore.ts (S2/S4, D2/D3).
// Assumptions (stated per task): the polygons directory comes from the exported
// constant / an explicit dir parameter — never from an env var. getGeometry,
// the geometry validator and the atomic writer are reached through whichever
// conventional export shape the implementer chooses (named function or store
// singleton); behaviour (disk hit / fetch / atomic write) is what's pinned.
type StoreModule = Record<string, any>;

async function loadStore(): Promise<StoreModule> {
  // Fresh module per test => fresh in-memory FIFO cache between cases.
  // Literal specifier (not a variable) so the @/ tsconfig alias resolves.
  vi.resetModules();
  return (await import('@/infrastructure/persistence/MunicipalityPolygonsStore')) as StoreModule;
}

function resolveGetGeometry(mod: StoreModule): (...args: never[]) => Promise<unknown> {
  const candidates = [
    mod.getGeometry,
    mod.municipalityPolygonsStore?.getGeometry,
    mod.polygonsStore?.getGeometry,
    mod.polygonStore?.getGeometry,
    mod.default?.getGeometry,
    typeof mod.MunicipalityPolygonsStore === 'function' ? undefined : mod.MunicipalityPolygonsStore?.getGeometry,
  ];
  const fn = candidates.find((c) => typeof c === 'function');
  expect(fn, 'MunicipalityPolygonsStore must export getGeometry (named or via store singleton)').toBeDefined();
  return fn as never;
}

const POLYGON = {
  type: 'Polygon',
  coordinates: [[[-3.75, 40.35], [-3.65, 40.35], [-3.65, 40.5], [-3.75, 40.5], [-3.75, 40.35]]],
};
const MULTI_POLYGON = {
  type: 'MultiPolygon',
  coordinates: [[[[-2.2, 37.1], [-2.1, 37.1], [-2.1, 37.2], [-2.2, 37.2], [-2.2, 37.1]]]],
};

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

let fetchMock: ReturnType<typeof vi.fn>;
const tmpDirs: string[] = [];

async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'municipality-polygons-'));
  tmpDirs.push(dir);
  return dir;
}

beforeEach(() => {
  fetchMock = vi.fn(async (url: unknown) => ignResponseFor(url));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const EXPECTED_POLYGONS_DIR = join(process.cwd(), 'data', 'municipality-polygons');

describe('MUNICIPALITY_POLYGONS_DIR (D2: cwd-relative fixed path, NO env var)', () => {
  it('exports the cwd-relative data/municipality-polygons constant', async () => {
    const mod = await loadStore();
    expect(mod.MUNICIPALITY_POLYGONS_DIR).toBe(EXPECTED_POLYGONS_DIR);
  });

  it('ignores env vars that try to redirect the polygons directory', async () => {
    const previous = {
      MUNICIPALITY_POLYGONS_DIR: process.env.MUNICIPALITY_POLYGONS_DIR,
      POLYGONS_DIR: process.env.POLYGONS_DIR,
    };
    process.env.MUNICIPALITY_POLYGONS_DIR = '/bogus/env/path';
    process.env.POLYGONS_DIR = '/bogus/env/path';
    try {
      const mod = await loadStore();
      expect(mod.MUNICIPALITY_POLYGONS_DIR).toBe(EXPECTED_POLYGONS_DIR);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('getGeometry (memory FIFO -> disk -> on-demand IGN fetch, D3)', () => {
  it('returns a manually seeded valid file with ZERO fetch calls', async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, '04002.json'), JSON.stringify(POLYGON), 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('04002', dir);

    expect(geometry).toEqual(POLYGON);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a seeded MultiPolygon as-is with zero fetch calls', async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, '29054.json'), JSON.stringify(MULTI_POLYGON), 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('29054', dir);

    expect(geometry).toEqual(MULTI_POLYGON);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('memory cache is keyed by dir: same codine in a different dir is not served from the other dir', async () => {
    const dirA = await makeTmpDir();
    const dirB = await makeTmpDir();
    await writeFile(join(dirA, '28079.json'), JSON.stringify(POLYGON), 'utf8');
    await writeFile(join(dirB, '28079.json'), JSON.stringify(MULTI_POLYGON), 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());
    const call = getGeometry as (c: string, d: string) => Promise<unknown>;

    expect(await call('28079', dirA)).toEqual(POLYGON);
    expect(await call('28079', dirB)).toEqual(MULTI_POLYGON);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a corrupt seeded file as a miss, refetches and rewrites it atomically', async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, '14021.json'), '{ this is not json', 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('14021', dir);

    expect(geometry).toEqual(polygonFor('14021'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const onDisk = JSON.parse(await readFile(join(dir, '14021.json'), 'utf8'));
    expect(onDisk).toEqual(polygonFor('14021'));
    const leftovers = (await readdir(dir)).filter((f) => f.includes('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('treats a seeded file with a non-Polygon/MultiPolygon geometry as a miss', async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, '41091.json'), JSON.stringify({ type: 'Point', coordinates: [-5.99, 37.38] }), 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('41091', dir);

    expect(geometry).toEqual(polygonFor('41091'));
    expect(JSON.parse(await readFile(join(dir, '41091.json'), 'utf8'))).toEqual(polygonFor('41091'));
  });

  it('on fetch success: returns geometry, writes geometry-only disk file, then serves from memory (fetch once)', async () => {
    const dir = await makeTmpDir();
    const getGeometry = resolveGetGeometry(await loadStore());
    const call = getGeometry as (c: string, d: string) => Promise<unknown>;

    const first = await call('23050', dir);
    expect(first).toEqual(polygonFor('23050'));
    expect(JSON.parse(await readFile(join(dir, '23050.json'), 'utf8'))).toEqual(polygonFor('23050'));

    const second = await call('23050', dir);
    expect(second).toEqual(polygonFor('23050'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns null and writes NO file when fetch fails and nothing is on disk', async () => {
    const dir = await makeTmpDir();
    fetchMock.mockRejectedValue(new Error('IGN is down'));
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('06001', dir);

    expect(geometry).toBeNull();
    await expect(stat(join(dir, '06001.json'))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it('still returns the fetched geometry when the disk write fails (warn-only)', async () => {
    const dir = await makeTmpDir();
    // File-as-dir trick: the "directory" is a regular file, so reads/writes under
    // it fail with ENOTDIR while the fetch path must still succeed.
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'i am a file, not a directory', 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('50123', blocker);

    expect(geometry).toEqual(polygonFor('50123'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats a seeded degenerate single-position ring ({coordinates:[[[-3.7,40.4]]]}) as a miss and refetches', async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, '11005.json'), JSON.stringify({ type: 'Polygon', coordinates: [[[-3.7, 40.4]]] }), 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('11005', dir);

    expect(geometry).toEqual(polygonFor('11005'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(join(dir, '11005.json'), 'utf8'))).toEqual(polygonFor('11005'));
  });

  it('rejects a seeded closed ring with out-of-range latitude (999) as a miss and refetches', async () => {
    const dir = await makeTmpDir();
    const outOfRange = {
      type: 'Polygon',
      coordinates: [[[-3.7, 999], [-3.6, 40.4], [-3.6, 40.5], [-3.7, 999]]],
    };
    await writeFile(join(dir, '11006.json'), JSON.stringify(outOfRange), 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('11006', dir);

    expect(geometry).toEqual(polygonFor('11006'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(join(dir, '11006.json'), 'utf8'))).toEqual(polygonFor('11006'));
  });

  it('treats a seeded file with improperly nested coordinates ({coordinates:[123]}) as a miss', async () => {
    const dir = await makeTmpDir();
    await writeFile(join(dir, '11003.json'), JSON.stringify({ type: 'Polygon', coordinates: [123] }), 'utf8');
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('11003', dir);

    expect(geometry).toEqual(polygonFor('11003'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(join(dir, '11003.json'), 'utf8'))).toEqual(polygonFor('11003'));
  });

  it('returns null and writes no file when the IGN response reports exceededTransferLimit', async () => {
    const dir = await makeTmpDir();
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        type: 'FeatureCollection',
        exceededTransferLimit: true,
        features: [{ type: 'Feature', properties: { codine: '11004' }, geometry: polygonFor('11004') }],
      }),
    });
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('11004', dir);

    expect(geometry).toBeNull();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('codine validation at the store boundary (path traversal / injection)', () => {
  it("getGeometry('../../etc/passwd') returns null with zero fetch calls", async () => {
    const dir = await makeTmpDir();
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)('../../etc/passwd', dir);

    expect(geometry).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getGeometry with a quote-injection codine returns null with zero fetch calls', async () => {
    const dir = await makeTmpDir();
    const getGeometry = resolveGetGeometry(await loadStore());

    const geometry = await (getGeometry as (c: string, d: string) => Promise<unknown>)("28079')OR('1'='1", dir);

    expect(geometry).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('writeGeometryAtomic with a traversal codine rejects and creates no file outside the dir', async () => {
    const base = await makeTmpDir();
    const dir = join(base, 'store');
    await mkdir(dir, { recursive: true });
    const mod = await loadStore();
    const writer = mod.writeGeometryAtomic as (c: string, g: unknown, d: string) => Promise<unknown>;
    expect(typeof writer).toBe('function');

    const before = await readdir(base);
    await expect(writer('../evil', POLYGON, dir)).rejects.toThrow();
    await expect(writer('../../etc/passwd', POLYGON, dir)).rejects.toThrow();
    const after = await readdir(base);

    expect(after).toEqual(before);
    await expect(stat(join(base, 'evil.json'))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('geometry validate/write helpers (D2)', () => {
  it('exposes a geometry validator accepting Polygon/MultiPolygon and rejecting invalid input', async () => {
    const mod = await loadStore();
    const validator =
      mod.isValidGeometryFile ?? mod.validateGeometryFile ?? mod.isValidGeometry ?? mod.validateGeometry;
    expect(typeof validator, 'store must export a geometry validator helper').toBe('function');

    const dir = await makeTmpDir();
    const validFile = join(dir, '11001.json');
    const corruptFile = join(dir, '11002.json');
    await writeFile(validFile, JSON.stringify(POLYGON), 'utf8');
    await writeFile(corruptFile, '{"type":"Point","coordinates":[0,0]}', 'utf8');

    // Helper may take a parsed geometry or a file path; accept either contract.
    const tryCall = async (arg: unknown) => {
      try {
        return await validator(arg);
      } catch {
        return undefined;
      }
    };
    const validObject = await tryCall(POLYGON);
    const validPath = await tryCall(validFile);
    expect(validObject === true || validPath === true).toBe(true);

    const invalidObject = await tryCall({ type: 'Point', coordinates: [0, 0] });
    const invalidPath = await tryCall(corruptFile);
    expect(invalidObject === false || invalidPath === false).toBe(true);

    // Deep validation (shared by provider acceptance + store): degenerate
    // single-position ring, unclosed ring, and out-of-range latitude 999.
    expect(await tryCall({ type: 'Polygon', coordinates: [[[-3.7, 40.4]]] })).toBe(false);
    expect(
      await tryCall({
        type: 'Polygon',
        coordinates: [[[-3.7, 40.4], [-3.6, 40.4], [-3.6, 40.5], [-3.7, 40.5]]],
      }),
    ).toBe(false);
    expect(
      await tryCall({
        type: 'Polygon',
        coordinates: [[[-3.7, 999], [-3.6, 40.4], [-3.6, 40.5], [-3.7, 999]]],
      }),
    ).toBe(false);
  });

  it('exposes an atomic geometry writer', async () => {
    const mod = await loadStore();
    const writer =
      mod.writeGeometryAtomic ?? mod.writeGeometry ?? mod.writeGeometryFile ?? mod.saveGeometry;
    expect(typeof writer, 'store must export an atomic geometry write helper').toBe('function');
  });
});
