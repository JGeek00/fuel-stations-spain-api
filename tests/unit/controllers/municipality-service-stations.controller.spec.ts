import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';

// ── Shared mocks (hoisted by Vitest) ────────────────────────────────────────
import '@tests/test-utils/controller-mocks';
import {
  createMockResponse,
  createMockNext,
  createMockRequest,
} from '@tests/test-utils/controller-mocks';

// ── Geometry store seam ─────────────────────────────────────────────────────
// RED target: src/interfaces/http/controllers/municipality-service-stations.controller.ts
// feeding GET /municipalities/:municipalityId/service-stations (S4/D5), whose
// use case resolves the boundary via MunicipalityPolygonsStore.getGeometry.
// Assumption: the store module is mocked here (every export shape the use case
// might import points at the same spy). Disk-seeding/atomic-write behaviour of
// the real store is covered in MunicipalityPolygons.store.spec.ts; this spec
// pins the HTTP composition and the 404/503 delegation contract.
const hoisted = vi.hoisted(() => ({ getGeometry: vi.fn() }));

vi.mock('@/infrastructure/persistence/MunicipalityPolygonsStore', () => ({
  MUNICIPALITY_POLYGONS_DIR: join(process.cwd(), 'data', 'municipality-polygons'),
  getGeometry: hoisted.getGeometry,
  municipalityPolygonsStore: { getGeometry: hoisted.getGeometry },
  polygonsStore: { getGeometry: hoisted.getGeometry },
  isValidGeometryFile: vi.fn(() => true),
  writeGeometryAtomic: vi.fn(async () => undefined),
  default: { getGeometry: hoisted.getGeometry },
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import * as localityControllerModule from '@/interfaces/http/controllers/municipality-service-stations.controller';
import { municipalitiesRepository } from '@/infrastructure/persistence/MunicipalitiesRepository';
import { stationRepository } from '@/infrastructure/persistence/StationRepository';
import { errorStatus } from '@/shared/errors/error-handler';
import * as centroidsModule from '@/infrastructure/persistence/MunicipalityCentroidsRepository';

const handler: (req: any, res: any, next: any) => Promise<void> =
  (localityControllerModule as Record<string, any>).municipalityServiceStationsController ??
  (localityControllerModule as Record<string, any>).getMunicipalityServiceStationsController ??
  (localityControllerModule as Record<string, any>).default;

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

function seedCentroids(entries: Array<[number, { latitude: number; longitude: number }]>) {
  centroidsRepo.replaceAll(new Map(entries));
}

function clearCentroids() {
  const wipe = centroidsRepo.clear ?? centroidsRepo.reset ?? centroidsRepo.resetAll;
  if (typeof wipe === 'function') wipe.call(centroidsRepo);
  else centroidsRepo.replaceAll?.(new Map());
}

const MADRID_CENTROID = { latitude: 40.4168, longitude: -3.7038, codine: 28079, nombre: 'Madrid', provincia: 'Madrid' };
const POLYGON = {
  type: 'Polygon',
  coordinates: [[[-3.75, 40.35], [-3.65, 40.35], [-3.65, 40.5], [-3.75, 40.5], [-3.75, 40.35]]],
};

const SEEDED_STATIONS = [
  { stationId: 'ES-MAD', name: 'Madrid Centro', latitude: 40.4168, longitude: -3.7038 },
  { stationId: 'ES-OVR', name: 'Override Town', latitude: 41.5, longitude: -3.7 },
  // ~0.6 degrees north of the Madrid centroid (~66km): inside a broken 999km
  // radius, outside the clamped 50km radius.
  { stationId: 'ES-FAR', name: 'Far North', latitude: 41.02, longitude: -3.7038 },
];

function seedMadrid() {
  municipalitiesRepository.data = [
    {
      municipalityId: '4354',
      provinceId: '28',
      regionId: '13',
      municipality: 'Madrid',
      province: 'Madrid',
      region: 'Comunidad de Madrid',
    } as never,
  ];
  seedCentroids([[28079, MADRID_CENTROID]]);
}

function bodyOf(res: any): any {
  return res.json.mock.calls[0]?.[0] ?? res.send.mock.calls[0]?.[0];
}

function statusOf(res: any): number | undefined {
  const calls = res.status.mock.calls;
  return calls.length ? calls[calls.length - 1][0] : undefined;
}

let fetchMock: ReturnType<typeof vi.fn>;
let querySpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();

  // The shared controller-mocks errorStatus map has no UPSTREAM_UNAVAILABLE
  // entry yet (D6 adds 503 in the real module); override it here so the
  // post-D5/D6 controller (which delegates to errorStatus) maps correctly.
  vi.mocked(errorStatus).mockImplementation(
    (code: string) =>
      ({
        VALIDATION_ERROR: 400,
        BAD_REQUEST: 400,
        NOT_FOUND: 404,
        INTERNAL_ERROR: 500,
        UPSTREAM_UNAVAILABLE: 503,
      })[code] ?? 500,
  );

  hoisted.getGeometry.mockReset();
  hoisted.getGeometry.mockResolvedValue(POLYGON);

  fetchMock = vi.fn(async () => {
    throw new Error('fetch must not be called in this spec (store is mocked)');
  });
  vi.stubGlobal('fetch', fetchMock);

  // StationRepository seam: getStationsUseCase queries by boundingBox.
  // Replicate the bbox filtering against SEEDED_STATIONS (controller-mocks
  // provides calculateBoundingBox with radius/111.32 degrees).
  querySpy = vi.spyOn(stationRepository, 'query').mockImplementation(async (filters: any) => {
    let rows = [...SEEDED_STATIONS];
    if (filters?.boundingBox) {
      const bb = filters.boundingBox;
      rows = rows.filter(
        (r) => r.latitude >= bb.minLat && r.latitude <= bb.maxLat && r.longitude >= bb.minLon && r.longitude <= bb.maxLon,
      );
    } else if (filters?.municipalityId !== undefined) {
      rows = rows.filter((r) => Number((r as any).municipalityId) === Number(filters.municipalityId));
    }
    return { rows: rows as never, count: rows.length };
  });
  vi.spyOn(stationRepository, 'getLastUpdated').mockResolvedValue('2024-06-15T10:30:00.000Z' as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearCentroids();
  municipalitiesRepository.data = [];
});

describe('municipalityServiceStationsController (S4/D5)', () => {
  it('exposes a request handler', () => {
    expect(typeof handler).toBe('function');
  });

  it('returns 404 NOT_FOUND for an unknown municipality id', async () => {
    seedMadrid();
    const req = createMockRequest({ params: { municipalityId: '99999' } });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    expect(statusOf(res)).toBe(404);
    expect(bodyOf(res)).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: 'NOT_FOUND' }) }),
    );
  });

  it('returns 503 UPSTREAM_UNAVAILABLE when centroids are not ready', async () => {
    seedMadrid();
    clearCentroids();
    const req = createMockRequest({ params: { municipalityId: '4354' } });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    expect(statusOf(res)).toBe(503);
    expect(bodyOf(res)).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: 'UPSTREAM_UNAVAILABLE' }) }),
    );
  });

  it('returns 503 when the municipality is known but has no centroid', async () => {
    seedMadrid();
    seedCentroids([[29054, { latitude: 36.72, longitude: -4.42 }]]); // ready, but no 28079
    const req = createMockRequest({ params: { municipalityId: '4354' } });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    expect(statusOf(res)).toBe(503);
    expect(bodyOf(res)).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: 'UPSTREAM_UNAVAILABLE' }) }),
    );
  });

  it('returns 503 when geometry resolution fails (store null + no disk fallback)', async () => {
    seedMadrid();
    hoisted.getGeometry.mockResolvedValue(null);
    const req = createMockRequest({ params: { municipalityId: '4354' } });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    expect(statusOf(res)).toBe(503);
    expect(bodyOf(res)).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: 'UPSTREAM_UNAVAILABLE' }) }),
    );
  });

  it('composes 200: municipality + centroid Point [lon,lat] + geometry + delegated stations fields', async () => {
    seedMadrid();
    const req = createMockRequest({ params: { municipalityId: '4354' } });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    // 200 either via bare res.json(...) or an explicit res.status(200).
    expect([undefined, 200]).toContain(statusOf(res));
    const body = bodyOf(res);
    expect(body).toBeDefined();
    expect(body.municipality).toEqual(
      expect.objectContaining({
        municipality: 'Madrid',
        province: 'Madrid',
        region: 'Comunidad de Madrid',
        latitude: MADRID_CENTROID.latitude,
        longitude: MADRID_CENTROID.longitude,
      }),
    );
    expect(String(body.municipality.municipalityId)).toBe('4354');
    // GeoJSON order is [longitude, latitude] — asserted exactly.
    expect(body.municipality.centroid).toEqual({
      type: 'Point',
      coordinates: [MADRID_CENTROID.longitude, MADRID_CENTROID.latitude],
    });
    expect(body.geometry).toEqual(POLYGON);
    expect(body.lastUpdated).toBe('2024-06-15T10:30:00.000Z');
    expect(body.count).toBe(1);
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-MAD']);

    const geometryCodineArgs = hoisted.getGeometry.mock.calls.map((c: any[]) => String(c[0]));
    expect(geometryCodineArgs).toContain('28079');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('coordinates override recenters the stations query (centroid in payload unchanged)', async () => {
    seedMadrid();
    const req = createMockRequest({
      params: { municipalityId: '4354' },
      query: { coordinates: '41.5,-3.7' },
    });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    const body = bodyOf(res);
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-OVR']);
    expect(body.municipality.centroid).toEqual({
      type: 'Point',
      coordinates: [MADRID_CENTROID.longitude, MADRID_CENTROID.latitude],
    });
  });

  it('whitespace-only coordinates count as absent and fall back to the centroid (HTTP validation also passes trimmed-empty; see municipalities.validation.spec)', async () => {
    seedMadrid();
    const req = createMockRequest({
      params: { municipalityId: '4354' },
      query: { coordinates: '   ' },
    });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    const body = bodyOf(res);
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-MAD']);
  });

  it('inherits the distance clamp from getStationsUseCase (distance=999 behaves as 50)', async () => {
    seedMadrid();
    const req = createMockRequest({
      params: { municipalityId: '4354' },
      query: { distance: '999' },
    });
    const res = createMockResponse();
    const next = createMockNext();

    await handler(req, res, next);

    const body = bodyOf(res);
    // ES-FAR (~66km away) must stay excluded under the 50km clamp.
    expect(body.results.map((r: any) => r.id)).toEqual(['ES-MAD']);

    const filters = (querySpy.mock.calls as any[]).map((c) => c[0]).filter((f) => f?.boundingBox);
    expect(filters.length).toBeGreaterThan(0);
    const spanLat = filters[0].boundingBox.maxLat - filters[0].boundingBox.minLat;
    // Clamped 50km with the mocked bbox (radius/111.32 deg) => span ~0.898.
    // An unclamped 999km radius would produce a span of ~17.9.
    expect(spanLat).toBeLessThan(1.1);
  });
});
