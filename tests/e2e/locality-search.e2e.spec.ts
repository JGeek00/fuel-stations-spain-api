import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, readFile, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

vi.mock('@/shared/utils/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    banner: vi.fn(),
  },
}));

// Mocking seam: the test HTTP client below uses the global fetch, so the IGN
// polygons provider module is mocked instead (spread-actual preserves the
// shared isValidPolygonGeometry validator the real store imports from it).
vi.mock('@/infrastructure/providers/ign/ign-polygons-api.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/infrastructure/providers/ign/ign-polygons-api.service')>();
  return { ...actual, fetchPolygonGeometries: vi.fn() };
});

import { initExpress } from '@/express';
import { ensureMemorySchema } from '@/infrastructure/persistence/ensureMemorySchema';
import { fuelStationsTable, getMemoryDb, lastUpdatedTable } from '@/infrastructure/persistence/memory-db';
import { municipalitiesRepository } from '@/infrastructure/persistence/MunicipalitiesRepository';
import { municipalityCentroidsRepository } from '@/infrastructure/persistence/MunicipalityCentroidsRepository';
import { MUNICIPALITY_POLYGONS_DIR } from '@/infrastructure/persistence/MunicipalityPolygonsStore';
import { fetchPolygonGeometries, isValidPolygonGeometry } from '@/infrastructure/providers/ign/ign-polygons-api.service';
import type { Municipality } from '@/domain/entities/Municipality.model';
import type { MunicipalityGeometry } from '@/application/ports/repositories';
import { listenApp, closeTestServer, type TestServer } from './setup';

const mockFetchPolygonGeometries = vi.mocked(fetchPolygonGeometries);

let testServer: TestServer;

// Córdoba geometry served by the mocked provider. When a real dev/prod cache
// file for 14021 already exists in the polygons dir, the store serves it from
// disk/memory before ever calling the provider — so the mock geometry is
// seeded from that file's contents (deep-equal holds either way), but ONLY if
// it passes the store's own isValidPolygonGeometry validator: a parseable-but-
// invalid file (right type, open/short ring) would be rejected by the store as
// a cache miss while the mock served the same garbage back from the provider,
// passing vacuously. Invalid or absent cache file -> the small valid closed-
// ring fixture below is both the mock geometry and the expected geometry.
const CORDOBA_CENTROID = { latitude: 37.8797, longitude: -4.7798 };
const CORDOBA_GEOMETRY_FIXTURE: MunicipalityGeometry = {
  type: 'Polygon',
  coordinates: [[
    [-4.79, 37.87],
    [-4.77, 37.87],
    [-4.77, 37.89],
    [-4.79, 37.89],
    [-4.79, 37.87],
  ]],
};
let cordobaGeometry: MunicipalityGeometry = CORDOBA_GEOMETRY_FIXTURE;

// Small closed-ring geometry around (40, -3) written to disk for the
// disk-hit case (codine 77777, a fake codine with no provider data).
const DISK_GEOMETRY: MunicipalityGeometry = {
  type: 'Polygon',
  coordinates: [[
    [-3.01, 39.99],
    [-2.99, 39.99],
    [-2.99, 40.01],
    [-3.01, 40.01],
    [-3.01, 39.99],
  ]],
};

const BASE_MUNICIPALITIES: Municipality[] = [
  {
    municipalityId: '2063',
    provinceId: '14',
    regionId: '1',
    municipality: 'Córdoba',
    province: 'Córdoba',
    region: 'Andalucía',
  },
  {
    municipalityId: '4354',
    provinceId: '28',
    regionId: '7',
    municipality: 'Madrid',
    province: 'Madrid',
    region: 'Comunidad de Madrid',
  },
  {
    municipalityId: '7113',
    provinceId: '45',
    regionId: '8',
    municipality: 'Madridejos',
    province: 'Toledo',
    region: 'Castilla-La Mancha',
  },
  {
    municipalityId: '789',
    provinceId: '28',
    regionId: '7',
    municipality: 'Alcalá de Henares',
    province: 'Madrid',
    region: 'Comunidad de Madrid',
  },
  {
    // Tier-1 ranking fodder: name contains "mad" mid-word (Al-mad-én) while its
    // province (Ciudad Real) does not contain "mad" at all.
    municipalityId: '2563',
    provinceId: '13',
    regionId: '8',
    municipality: 'Almadén',
    province: 'Ciudad Real',
    region: 'Castilla-La Mancha',
  },
];

const BASE_CENTROIDS: Array<[number, { latitude: number; longitude: number; codine?: number; nombre?: string; provincia?: string }]> = [
  [14021, { ...CORDOBA_CENTROID, codine: 14021, nombre: 'Córdoba', provincia: 'Córdoba' }],
  [28079, { latitude: 40.4168, longitude: -3.7038, codine: 28079, nombre: 'Madrid', provincia: 'Madrid' }],
  [45094, { latitude: 39.5, longitude: -3.5, codine: 45094, nombre: 'Madridejos', provincia: 'Toledo' }],
  [28005, { latitude: 40.4823, longitude: -3.3638, codine: 28005, nombre: 'Alcalá de Henares', provincia: 'Madrid' }],
  [13015, { latitude: 38.8439, longitude: -4.2897, codine: 13015, nombre: 'Almadén', provincia: 'Ciudad Real' }],
  // Ready-marker so the centroids gate passes even where seeded ids have none.
  [99999, { latitude: 40, longitude: -3 }],
];

const seedMunicipalities = (
  extra: Municipality[] = [],
  extraCentroids: Array<[number, { latitude: number; longitude: number; codine?: number; nombre?: string; provincia?: string }]> = [],
) => {
  municipalitiesRepository.replaceAll(
    [...BASE_MUNICIPALITIES, ...extra] as unknown as Record<string, unknown>[],
  );
  municipalityCentroidsRepository.replaceAll(new Map([...BASE_CENTROIDS, ...extraCentroids]));
};

// FuelStation's interface does not declare `id`, so the seeded primary key is
// set directly (the adapter accepts a plain row object).
const seedRow = (stationId: string, latitude: number, longitude: number, municipalityId: number, locality: string) => ({
  id: crypto.randomUUID(),
  stationId,
  latitude,
  longitude,
  municipalityId,
  locality,
});

const seedStations = () => getMemoryDb().insert(fuelStationsTable).values([
  // ~1km north of the Córdoba centroid.
  seedRow('ES-COR-NEAR', 37.8897, -4.7798, 2063, 'Córdoba'),
  // ~54km north of the Córdoba centroid (outside even the clamped 50km bbox).
  seedRow('ES-COR-FAR', 38.3697, -4.7798, 2063, 'Córdoba'),
  seedRow('ES-MAD', 40.4168, -3.7038, 4354, 'Madrid'),
]);

// Snapshots of any pre-existing polygon files for the codines this spec
// touches, taken before the first request: files the spec creates/fetches are
// removed again in afterAll, pre-existing contents are restored untouched.
const TOUCHED_CODINES = ['14021', '77777', '88888'];
const polygonFileSnapshots = new Map<string, string | null>();
let polygonsDirExistedBefore = false;

const polygonFilePath = (codine5: string) => join(MUNICIPALITY_POLYGONS_DIR, `${codine5}.json`);

beforeAll(async () => {
  process.env.API_RESPONSE_LOGGING = 'false';

  ensureMemorySchema();

  polygonsDirExistedBefore = await stat(MUNICIPALITY_POLYGONS_DIR).then(() => true).catch(() => false);
  for (const codine of TOUCHED_CODINES) {
    polygonFileSnapshots.set(codine, await readFile(polygonFilePath(codine), 'utf8').catch(() => null));
  }
  const existingCordoba = polygonFileSnapshots.get('14021');
  if (existingCordoba) {
    try {
      const parsed = JSON.parse(existingCordoba) as unknown;
      // Adopt on-disk geometry only when fully valid (same validator the store
      // applies) — see the cordobaGeometry note above.
      if (isValidPolygonGeometry(parsed)) cordobaGeometry = parsed;
    } catch {
      // Unparseable cache file: the store treats it as missing and the mocked
      // provider fixture below is what gets served (and written over it).
    }
  }

  testServer = await listenApp(initExpress());
});

beforeEach(async () => {
  await getMemoryDb().delete(fuelStationsTable);
  await getMemoryDb().delete(lastUpdatedTable);
  await seedStations();
  // The service stores lastUpdated as an ISO string (SQLite has no DATE type).
  await getMemoryDb().insert(lastUpdatedTable).values({ lastUpdated: '2024-06-01T10:00:00.000Z' });

  seedMunicipalities();

  mockFetchPolygonGeometries.mockReset();
  mockFetchPolygonGeometries.mockResolvedValue(new Map([['14021', cordobaGeometry]]));
});

describe('GET /municipalities search (e2e over real HTTP)', () => {
  it('1. search=cordoba matches Córdoba diacritic-insensitively with seeded centroid lat/lon', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities?search=cordoba`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    const cordoba = body.municipalities.find((m: any) => m.municipalityId === '2063');
    expect(cordoba).toBeDefined();
    expect(cordoba.municipality).toBe('Córdoba');
    expect(cordoba.latitude).toBe(37.8797);
    expect(cordoba.longitude).toBe(-4.7798);
  });

  it('2. search=CÓRDOBA (uppercase + accents) still matches Córdoba', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities?search=${encodeURIComponent('CÓRDOBA')}`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    const cordoba = body.municipalities.find((m: any) => m.municipalityId === '2063');
    expect(cordoba).toBeDefined();
    expect(cordoba.latitude).toBe(37.8797);
    expect(cordoba.longitude).toBe(-4.7798);
  });

  it('3. ranking: startsWith(name) > contains(name) > contains(province), exact order', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities?search=mad`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    const names = body.municipalities.map((m: any) => m.municipality);
    // Tier 0 (name starts with "mad"), alphabetical: Madrid < Madridejos.
    // Tier 1 (name contains "mad" mid-word, province does not): Almadén.
    // Tier 2 (province "Madrid" contains "mad"): Alcalá de Henares last.
    expect(names).toHaveLength(4);
    expect(names).toEqual(['Madrid', 'Madridejos', 'Almadén', 'Alcalá de Henares']);
  });

  it('4. default limit with search is 20', async () => {
    const sanRows: Municipality[] = Array.from({ length: 25 }, (_, i) => ({
      municipalityId: String(99001 + i),
      provinceId: '99',
      regionId: '99',
      municipality: `San Test${String(i + 1).padStart(2, '0')}`,
      province: 'Testland',
      region: 'Testland',
    }));
    seedMunicipalities(sanRows);

    const response = await fetch(`${testServer.baseUrl}/municipalities?search=san`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.municipalities).toHaveLength(20);
  });

  it('5. explicit limit=5 returns 5 results', async () => {
    const sanRows: Municipality[] = Array.from({ length: 25 }, (_, i) => ({
      municipalityId: String(99001 + i),
      provinceId: '99',
      regionId: '99',
      municipality: `San Test${String(i + 1).padStart(2, '0')}`,
      province: 'Testland',
      region: 'Testland',
    }));
    seedMunicipalities(sanRows);

    const response = await fetch(`${testServer.baseUrl}/municipalities?search=san&limit=5`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.municipalities).toHaveLength(5);
  });

  it('6. no search returns all seeded municipalities enriched with lat/lon', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.municipalities).toHaveLength(BASE_MUNICIPALITIES.length);
    for (const item of body.municipalities) {
      expect(item).toHaveProperty('latitude');
      expect(item).toHaveProperty('longitude');
      expect(typeof item.latitude).toBe('number');
      expect(typeof item.longitude).toBe('number');
    }
    const cordoba = body.municipalities.find((m: any) => m.municipalityId === '2063');
    expect(cordoba.latitude).toBe(37.8797);
    expect(cordoba.longitude).toBe(-4.7798);
  });

  it('7. invalid limit/search params -> 400 VALIDATION_ERROR', async () => {
    const badUrls = [
      '/municipalities?search=san&limit=0',
      '/municipalities?search=san&limit=101',
      '/municipalities?search=san&limit=abc',
      `/municipalities?search=${'a'.repeat(101)}`,
    ];
    for (const url of badUrls) {
      const response = await fetch(`${testServer.baseUrl}${url}`);

      expect(response.status).toBe(400);
      const body: any = await response.json();
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(Array.isArray(body.error.details)).toBe(true);
    }
  });

  it('8. centroids not ready -> 503 UPSTREAM_UNAVAILABLE', async () => {
    municipalityCentroidsRepository.clear();

    const response = await fetch(`${testServer.baseUrl}/municipalities?search=mad`);

    expect(response.status).toBe(503);
    const body: any = await response.json();
    expect(body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(body.error.message).toBe('Municipality centroids are not available yet');
  });

  it('9. ready-but-absent centroid in search -> latitude/longitude null (not 503)', async () => {
    // Repos are ready (dummy 99999 centroid in BASE_CENTROIDS) but 55555 has no
    // centroid entry: search must still find it, with null lat/lon.
    seedMunicipalities([{
      municipalityId: '55555',
      provinceId: '55',
      regionId: '55',
      municipality: 'Nowhereville',
      province: 'Testland',
      region: 'Testland',
    }]);

    const response = await fetch(`${testServer.baseUrl}/municipalities?search=nowhere`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.municipalities).toHaveLength(1);
    expect(body.municipalities[0].municipalityId).toBe('55555');
    expect(body.municipalities[0].latitude).toBeNull();
    expect(body.municipalities[0].longitude).toBeNull();
  });

  it('10. DISABLE_MUNICIPALITIES=true -> GET /municipalities 404 Endpoint not found', async () => {
    process.env.DISABLE_MUNICIPALITIES = 'true';
    try {
      const response = await fetch(`${testServer.baseUrl}/municipalities?search=mad`);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: { message: 'Endpoint not found', code: 'NOT_FOUND' },
      });
    } finally {
      delete process.env.DISABLE_MUNICIPALITIES;
    }
  });
});

describe('GET /municipalities/{id}/service-stations (e2e over real HTTP)', () => {
  it('11. happy path: municipality summary + centroid Point + geometry + near stations only', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities/2063/service-stations`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect([...Object.keys(body)].sort()).toEqual(
      ['count', 'geometry', 'lastUpdated', 'municipality', 'results'].sort(),
    );
    expect(body.municipality).toEqual({
      municipalityId: '2063',
      municipality: 'Córdoba',
      province: 'Córdoba',
      region: 'Andalucía',
      latitude: 37.8797,
      longitude: -4.7798,
      centroid: { type: 'Point', coordinates: [-4.7798, 37.8797] },
    });
    expect(body.geometry).toEqual(cordobaGeometry);
    expect(body.lastUpdated).toBe('2024-06-01T10:00:00.000Z');
    expect(body.count).toBe(1);
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-COR-NEAR']);
  });

  it('12. distance=999 is clamped to 50: the ~54km station stays excluded', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities/2063/service-stations?distance=999`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.count).toBe(1);
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-COR-NEAR']);
  });

  it('13. coordinates override centers the search there; municipality stays Córdoba', async () => {
    const response = await fetch(
      `${testServer.baseUrl}/municipalities/2063/service-stations?coordinates=40.4168,-3.7038&distance=10`,
    );

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-MAD']);
    expect(body.municipality.municipalityId).toBe('2063');
    expect(body.municipality.municipality).toBe('Córdoba');
    expect(body.municipality.latitude).toBe(37.8797);
    expect(body.municipality.longitude).toBe(-4.7798);
    expect(body.municipality.centroid).toEqual({ type: 'Point', coordinates: [-4.7798, 37.8797] });
  });

  it('14. whitespace-only coordinates count as absent (centroid is used)', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities/2063/service-stations?coordinates=%20%20`);

    expect(response.status).toBe(200);
    const body: any = await response.json();
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-COR-NEAR']);
  });

  it('15. invalid distance/coordinates -> 400 VALIDATION_ERROR', async () => {
    const badUrls = [
      '/municipalities/2063/service-stations?distance=abc',
      '/municipalities/2063/service-stations?coordinates=abc,-3',
    ];
    for (const url of badUrls) {
      const response = await fetch(`${testServer.baseUrl}${url}`);

      expect(response.status).toBe(400);
      const body: any = await response.json();
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(Array.isArray(body.error.details)).toBe(true);
    }
  });

  it('16. unknown municipality id -> 404 NOT_FOUND (99999 is only the dummy centroid codine)', async () => {
    const response = await fetch(`${testServer.baseUrl}/municipalities/99999/service-stations`);

    expect(response.status).toBe(404);
    const body: any = await response.json();
    expect(body.error).toMatchObject({ message: 'Municipality not found', code: 'NOT_FOUND' });
  });

  it('17. centroids not ready -> 503 UPSTREAM_UNAVAILABLE', async () => {
    municipalityCentroidsRepository.clear();

    const response = await fetch(`${testServer.baseUrl}/municipalities/2063/service-stations`);

    expect(response.status).toBe(503);
    const body: any = await response.json();
    expect(body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(body.error.message).toBe('Municipality centroids are not available yet');
  });

  it('18. geometry unavailable (provider null, no disk file) -> 503 UPSTREAM_UNAVAILABLE', async () => {
    seedMunicipalities(
      [{
        municipalityId: '8801',
        provinceId: '88',
        regionId: '88',
        municipality: 'Villa Test',
        province: 'Testland',
        region: 'Testland',
      }],
      [[88888, { latitude: 40, longitude: -3, codine: 88888, nombre: 'Villa Test' }]],
    );
    await rm(polygonFilePath('88888'), { force: true });
    mockFetchPolygonGeometries.mockResolvedValue(null);

    const response = await fetch(`${testServer.baseUrl}/municipalities/8801/service-stations`);

    expect(response.status).toBe(503);
    const body: any = await response.json();
    expect(body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(body.error.message).toBe('Municipality boundary geometry is not available');
    expect(mockFetchPolygonGeometries).toHaveBeenCalledWith(['88888']);
    expect(mockFetchPolygonGeometries).toHaveBeenCalledTimes(1);
  });

  it('19. warm disk geometry is served with zero provider calls', async () => {
    seedMunicipalities(
      [{
        municipalityId: '7701',
        provinceId: '77',
        regionId: '77',
        municipality: 'Diskville',
        province: 'Testland',
        region: 'Testland',
      }],
      [[77777, { latitude: 40, longitude: -3, codine: 77777, nombre: 'Diskville' }]],
    );
    await getMemoryDb().insert(fuelStationsTable).values([
      seedRow('ES-DISK', 40.01, -3.01, 7701, 'Diskville'),
    ]);
    await mkdir(MUNICIPALITY_POLYGONS_DIR, { recursive: true });
    await writeFile(polygonFilePath('77777'), JSON.stringify(DISK_GEOMETRY), 'utf8');
    // Would 503 if called: the on-disk file must satisfy the request alone.
    mockFetchPolygonGeometries.mockResolvedValue(null);
    mockFetchPolygonGeometries.mockClear();

    try {
      const response = await fetch(`${testServer.baseUrl}/municipalities/7701/service-stations`);

      expect(response.status).toBe(200);
      const body: any = await response.json();
      expect(body.geometry).toEqual(DISK_GEOMETRY);
      expect(body.results.map((r: any) => r.id)).toEqual(['ES-DISK']);
      expect(mockFetchPolygonGeometries).not.toHaveBeenCalledWith(['77777']);
      expect(mockFetchPolygonGeometries).toHaveBeenCalledTimes(0);
    } finally {
      await rm(polygonFilePath('77777'), { force: true });
    }
  });

  it('20. DISABLE_MUNICIPALITIES=true -> locality endpoint 404 Endpoint not found', async () => {
    process.env.DISABLE_MUNICIPALITIES = 'true';
    try {
      const response = await fetch(`${testServer.baseUrl}/municipalities/2063/service-stations`);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: { message: 'Endpoint not found', code: 'NOT_FOUND' },
      });
    } finally {
      delete process.env.DISABLE_MUNICIPALITIES;
    }
  });

  it('21. known id without centroid (repos ready) -> 503, geometry never fetched', async () => {
    // 66666 is seeded as a municipality but has no centroid entry; the dummy
    // 99999 centroid keeps the repository ready, so this is the no-centroid-for-
    // known-id branch — which precedes any geometry fetch in the usecase.
    seedMunicipalities([{
      municipalityId: '66666',
      provinceId: '66',
      regionId: '66',
      municipality: 'Centroidlessville',
      province: 'Testland',
      region: 'Testland',
    }]);
    mockFetchPolygonGeometries.mockClear();

    const response = await fetch(`${testServer.baseUrl}/municipalities/66666/service-stations`);

    expect(response.status).toBe(503);
    const body: any = await response.json();
    expect(body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(body.error.message).toBe('Municipality centroid is not available');
    expect(mockFetchPolygonGeometries).not.toHaveBeenCalled();
  });
});

afterAll(async () => {
  // Restore the real polygons dir: remove files this spec created via the
  // provider fetch, restore any pre-existing contents it overwrote.
  for (const codine of TOUCHED_CODINES) {
    const original = polygonFileSnapshots.get(codine);
    const file = polygonFilePath(codine);
    if (original === null || original === undefined) {
      await rm(file, { force: true });
    } else {
      await mkdir(MUNICIPALITY_POLYGONS_DIR, { recursive: true });
      await writeFile(file, original, 'utf8');
    }
  }
  if (!polygonsDirExistedBefore) {
    const remaining = await readdir(MUNICIPALITY_POLYGONS_DIR).catch(() => null);
    if (remaining !== null && remaining.length === 0) {
      await rmdir(MUNICIPALITY_POLYGONS_DIR).catch(() => undefined);
    }
  }

  municipalitiesRepository.replaceAll([]);
  municipalityCentroidsRepository.clear();
  await closeTestServer(testServer);
});
