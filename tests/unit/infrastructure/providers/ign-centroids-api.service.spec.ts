import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Silence the real logger (provider mirrors DataProviderApiService logger.error usage).
vi.mock('@/shared/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// RED target: src/infrastructure/providers/ign/ign-centroids-api.service.ts (S1/D1).
// Assumption: fetchAllCentroids() resolves to rows (array {codine,latitude,longitude})
// or an equivalent Map<number,{latitude,longitude}>; the normalizer below accepts
// either so the test pins content, not the container type chosen by the implementer.
import * as ignModule from '@/infrastructure/providers/ign/ign-centroids-api.service';

const fetchAllCentroids: (...args: unknown[]) => Promise<unknown> =
  (ignModule as Record<string, unknown>).fetchAllCentroids as never ??
  ((ignModule as Record<string, unknown>).default as Record<string, unknown> | undefined)?.fetchAllCentroids as never;

interface CentroidRow {
  codine: number;
  latitude: number;
  longitude: number;
}

function normalizeRows(result: unknown): CentroidRow[] | null {
  if (result === null || result === undefined) return null;
  if (result instanceof Map) {
    return [...result.entries()].map(([codine, v]) => {
      const row = v as Record<string, unknown>;
      return {
        codine: Number(codine),
        latitude: Number(row.latitude ?? row.latitud ?? row.lat),
        longitude: Number(row.longitude ?? row.longitud ?? row.lon ?? row.lng),
      };
    });
  }
  if (Array.isArray(result)) {
    return result.map((item) => {
      const row = item as Record<string, unknown>;
      return {
        codine: Number(row.codine ?? row.codine5 ?? row.municipalityId ?? row.id),
        latitude: Number(row.latitude ?? row.latitud ?? row.lat),
        longitude: Number(row.longitude ?? row.longitud ?? row.lon ?? row.lng),
      };
    });
  }
  if (typeof result === 'object') {
    return Object.entries(result as Record<string, unknown>).map(([codine, v]) => {
      const row = v as Record<string, unknown>;
      return {
        codine: Number(codine),
        latitude: Number(row?.latitude ?? row?.latitud ?? row?.lat),
        longitude: Number(row?.longitude ?? row?.longitud ?? row?.lon ?? row?.lng),
      };
    });
  }
  return null;
}

function feature(codine: string, latitud: unknown, longitud: unknown, nombre?: string, provincia?: string) {
  return {
    type: 'Feature',
    geometry: null,
    properties: { codine, nombre, provincia, latitud, longitud, latitude: latitud, longitude: longitud },
  };
}

function okResponse(body: unknown) {
  return { ok: true, status: 200, statusText: 'OK', json: async () => body };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('fetchAllCentroids (IGN layer 7 centroids, S1/D1)', () => {
  it('exposes fetchAllCentroids as a function', () => {
    expect(typeof fetchAllCentroids).toBe('function');
  });

  it('returns rows {codine,latitude,longitude} for a valid single page', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        type: 'FeatureCollection',
        exceededTransferLimit: false,
        features: [
          feature('28079', 40.4168, -3.7038, 'Madrid', 'Madrid'),
          feature('04002', 37.18, -2.75, 'Abla', 'Almería'),
        ],
      }),
    );

    const result = await fetchAllCentroids();
    const rows = normalizeRows(result);

    expect(rows).not.toBeNull();
    expect(rows).toHaveLength(2);
    // nombre/provincia are carried (join key with Minetur rows; see S1 fix).
    expect((result as Map<number, unknown>).get(28079)).toEqual(
      expect.objectContaining({ codine: 28079, nombre: 'Madrid', provincia: 'Madrid' }),
    );
    expect(rows!.find((r) => r.codine === 28079)).toEqual(
      expect.objectContaining({ latitude: 40.4168, longitude: -3.7038 }),
    );
    // '04002' is joined later by parseInt, so it must surface as numeric 4002.
    expect(rows!.find((r) => r.codine === 4002)).toEqual(
      expect.objectContaining({ latitude: 37.18, longitude: -2.75 }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes an AbortSignal (10s timeout) to fetch', async () => {
    fetchMock.mockResolvedValue(
      okResponse({ features: [feature('28079', 40.4168, -3.7038)], exceededTransferLimit: false }),
    );

    await fetchAllCentroids();

    const init = fetchMock.mock.calls[0][1] as Record<string, unknown> | undefined;
    expect(init?.signal).toBeDefined();
  });

  it('merges pages while exceededTransferLimit is true', async () => {
    fetchMock
      .mockResolvedValueOnce(
        okResponse({
          features: [feature('28079', 40.4168, -3.7038)],
          exceededTransferLimit: true,
        }),
      )
      .mockResolvedValueOnce(
        okResponse({
          features: [feature('29054', 36.72, -4.42)],
          exceededTransferLimit: false,
        }),
      )
      .mockResolvedValue(okResponse({ features: [], exceededTransferLimit: false }));

    const rows = normalizeRows(await fetchAllCentroids());

    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(rows!.map((r) => r.codine)).toEqual(expect.arrayContaining([28079, 29054]));
    expect(rows!.find((r) => r.codine === 29054)?.latitude).toBeCloseTo(36.72);
  });

  it('returns null on HTTP non-2xx', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      json: async () => ({}),
    });

    await expect(fetchAllCentroids()).resolves.toBeNull();
  });

  it('returns null when fetch rejects (timeout/abort)', async () => {
    const timeoutError = new Error('The operation was aborted due to timeout');
    timeoutError.name = 'TimeoutError';
    fetchMock.mockRejectedValue(timeoutError);

    await expect(fetchAllCentroids()).resolves.toBeNull();
  });

  it('returns null on malformed JSON', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    });

    await expect(fetchAllCentroids()).resolves.toBeNull();
  });

  it('returns null when the payload has no features', async () => {
    fetchMock.mockResolvedValue(okResponse({ type: 'FeatureCollection' }));

    await expect(fetchAllCentroids()).resolves.toBeNull();
  });

  it('keeps valid rows and drops invalid rows (non-numeric codine, NaN, out-of-Spain-bbox)', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        exceededTransferLimit: false,
        features: [
          feature('ABC', 40.4, -3.7), // non-numeric codine
          feature('28079', 40.4168, -3.7038), // valid
          feature('99999', Number.NaN, -3.7), // NaN latitude
          feature('11001', 99, -3.7), // latitude outside Spain bbox
          feature('12001', 40.4, 100), // longitude outside Spain bbox
          feature('13001', 'not-a-number', -3.7), // non-numeric latitude
          feature('04002', 37.18, -2.75), // valid
        ],
      }),
    );

    const rows = normalizeRows(await fetchAllCentroids());

    expect(rows).not.toBeNull();
    expect(rows!.map((r) => r.codine).sort((a, b) => a - b)).toEqual([4002, 28079]);
  });

  it('returns null when zero valid rows remain (0 valid rows = failure, S1)', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        exceededTransferLimit: false,
        features: [feature('ABC', 40.4, -3.7), feature('11001', 99, -3.7)],
      }),
    );

    await expect(fetchAllCentroids()).resolves.toBeNull();
  });

  it('returns null for an empty feature list', async () => {
    fetchMock.mockResolvedValue(okResponse({ features: [], exceededTransferLimit: false }));

    await expect(fetchAllCentroids()).resolves.toBeNull();
  });

  it('advances resultOffset by rows actually returned when the server caps pages below PAGE_SIZE', async () => {
    // Server caps pages at 2 rows (requested PAGE_SIZE is 10000) and honors
    // resultOffset; offsetting by PAGE_SIZE would skip codines 10003+.
    const dataset = ['10001', '10002', '10003', '10004', '10005'].map((codine) => feature(codine, 40.4, -3.7));
    const requestedOffsets: number[] = [];
    fetchMock.mockImplementation(async (url: unknown) => {
      const decoded = decodeURIComponent(String(url));
      const offsetMatch = decoded.match(/resultOffset=(\d+)/);
      const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
      requestedOffsets.push(offset);
      const page = dataset.slice(offset, offset + 2);
      return okResponse({
        features: page,
        exceededTransferLimit: offset + page.length < dataset.length,
      });
    });

    const rows = normalizeRows(await fetchAllCentroids());

    expect(requestedOffsets).toEqual([0, 2, 4]);
    expect(rows).not.toBeNull();
    expect(rows!.map((r) => r.codine).sort((a, b) => a - b)).toEqual([10001, 10002, 10003, 10004, 10005]);
  });

  it('returns null and terminates when the server ignores resultOffset and repeats a page forever', async () => {
    const page = [feature('28079', 40.4168, -3.7038), feature('29054', 36.72, -4.42)];
    fetchMock.mockResolvedValue(okResponse({ features: page, exceededTransferLimit: true }));

    await expect(fetchAllCentroids()).resolves.toBeNull();
    // Bounded: the repeated-codines safeguard trips on the repeated page (2 calls).
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('returns null when an empty page arrives while exceededTransferLimit is true (no partial success)', async () => {
    fetchMock
      .mockResolvedValueOnce(
        okResponse({ features: [feature('28079', 40.4168, -3.7038)], exceededTransferLimit: true }),
      )
      .mockResolvedValueOnce(okResponse({ features: [], exceededTransferLimit: true }));

    await expect(fetchAllCentroids()).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not abort on an all-invalid page with fresh codines; a later valid page still merges', async () => {
    fetchMock
      .mockResolvedValueOnce(
        okResponse({
          features: [feature('11001', 99, -3.7), feature('12001', 40.4, 100)],
          exceededTransferLimit: true,
        }),
      )
      .mockResolvedValueOnce(
        okResponse({ features: [feature('28079', 40.4168, -3.7038)], exceededTransferLimit: false }),
      );

    const rows = normalizeRows(await fetchAllCentroids());

    expect(rows).not.toBeNull();
    expect(rows!.map((r) => r.codine)).toEqual([28079]);
  });
});
