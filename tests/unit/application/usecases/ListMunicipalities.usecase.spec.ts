import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/shared/utils/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// RED target: listMunicipalitiesUseCase extended per D4 (S1+S3) plus the new
// MunicipalityCentroidsRepository singleton used for the readiness gate and
// latitude/longitude enrichment.
import { listMunicipalitiesUseCase } from '@/application/usecases/ListMunicipalities.usecase';
import { municipalitiesRepository } from '@/infrastructure/persistence/MunicipalitiesRepository';
import * as centroidsModule from '@/infrastructure/persistence/MunicipalityCentroidsRepository';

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
  expect(typeof centroidsRepo.replaceAll, 'centroids repo must expose replaceAll(Map)').toBe('function');
  centroidsRepo.replaceAll(new Map(entries));
}

function clearCentroids() {
  const wipe = centroidsRepo.clear ?? centroidsRepo.reset ?? centroidsRepo.resetAll;
  if (typeof wipe === 'function') wipe.call(centroidsRepo);
  else if (typeof centroidsRepo.replaceAll === 'function') centroidsRepo.replaceAll(new Map());
}

// Handles both the current sync signature and a possible async one.
async function callUseCase(filters?: Record<string, unknown>) {
  const result = listMunicipalitiesUseCase(filters as never);
  return await result;
}

function row(
  municipalityId: string,
  municipality: string,
  province: string,
  region = 'Andalucía',
  provinceId = '00',
) {
  return {
    municipalityId,
    provinceId,
    regionId: '00',
    municipality,
    province,
    region,
  };
}

const READY_DUMMY: Array<[number, { latitude: number; longitude: number }]> = [
  [99999, { latitude: 40.0, longitude: -3.0 }],
];

beforeEach(() => {
  clearCentroids();
  municipalitiesRepository.data = [];
});

afterEach(() => {
  clearCentroids();
  municipalitiesRepository.data = [];
});

describe('listMunicipalitiesUseCase readiness gate (S1/S3/D4)', () => {
  it('throws UPSTREAM_UNAVAILABLE when centroids are not ready (no search)', async () => {
    municipalitiesRepository.data = [row('28079', 'Madrid', 'Madrid', 'Comunidad de Madrid')];

    await expect(callUseCase()).rejects.toMatchObject({
      error: { code: 'UPSTREAM_UNAVAILABLE' },
    });
  });

  it('throws UPSTREAM_UNAVAILABLE when centroids are not ready (with search)', async () => {
    municipalitiesRepository.data = [row('14021', 'Córdoba', 'Córdoba')];

    await expect(callUseCase({ search: 'cordoba' })).rejects.toMatchObject({
      error: { code: 'UPSTREAM_UNAVAILABLE' },
    });
  });

  it('does not throw once centroids are ready', async () => {
    seedCentroids(READY_DUMMY);
    municipalitiesRepository.data = [row('28079', 'Madrid', 'Madrid', 'Comunidad de Madrid')];

    const result = await callUseCase();
    expect(result.municipalities).toHaveLength(1);
  });
});

describe('listMunicipalitiesUseCase enrichment (S1/D4)', () => {
  beforeEach(() => {
    seedCentroids([
      [28079, { latitude: 40.4168, longitude: -3.7038, codine: 28079, nombre: 'Madrid', provincia: 'Madrid' } as never],
      [14021, { latitude: 37.88, longitude: -4.78, codine: 14021, nombre: 'Córdoba', provincia: 'Córdoba' } as never],
      [4002, { latitude: 37.18, longitude: -2.75, codine: 4002, nombre: 'Abla', provincia: 'Almería' } as never],
    ]);
  });

  it('joins latitude/longitude by provinceId + normalized name (ids are sequential, not codines)', async () => {
    municipalitiesRepository.data = [
      row('4354', 'Madrid', 'Madrid', 'Comunidad de Madrid', '28'),
      row('2063', 'Córdoba', 'Córdoba', 'Andalucía', '14'),
    ];

    const { municipalities } = await callUseCase();

    expect(municipalities.find((m: any) => m.municipality === 'Madrid')).toEqual(
      expect.objectContaining({ latitude: 40.4168, longitude: -3.7038 }),
    );
    expect(municipalities.find((m: any) => m.municipality === 'Córdoba')).toEqual(
      expect.objectContaining({ latitude: 37.88, longitude: -4.78 }),
    );
  });

  it('joins by province+name with real Minetur/IGN shapes (sequential ids are NOT codines)', async () => {
    // Real live shapes: Minetur Madrid id "4354" provinceId "28"; IGN codine
    // 28079 nombre "Madrid" provincia "Madrid". Córdoba: Minetur "2063"/"14"
    // -> IGN codine 14021 (37.849,-4.702), NOT codine 02063 (wrong town).
    seedCentroids([
      [28079, { latitude: 40.42, longitude: -3.7, codine: 28079, nombre: 'Madrid', provincia: 'Madrid' } as never],
      [14021, { latitude: 37.849, longitude: -4.702, codine: 14021, nombre: 'Córdoba', provincia: 'Córdoba' } as never],
    ]);
    municipalitiesRepository.data = [
      { municipalityId: '4354', provinceId: '28', regionId: '13', municipality: 'Madrid', province: 'MADRID', region: 'Madrid' },
      { municipalityId: '2063', provinceId: '14', regionId: '01', municipality: 'Córdoba', province: 'CÓRDOBA', region: 'Andalucia' },
    ] as never;

    const { municipalities } = await callUseCase();

    expect(municipalities.find((m: any) => m.municipality === 'Madrid')).toEqual(
      expect.objectContaining({ latitude: 40.42, longitude: -3.7 }),
    );
    expect(municipalities.find((m: any) => m.municipality === 'Córdoba')).toEqual(
      expect.objectContaining({ latitude: 37.849, longitude: -4.702 }),
    );
  });

  it('resolves the codine prefix from provinceId "04" for the Abla row (any sequential id)', async () => {
    municipalitiesRepository.data = [row('04002', 'Abla', 'Almería', 'Andalucía', '04')];

    const { municipalities } = await callUseCase();

    expect(municipalities[0]).toEqual(
      expect.objectContaining({ latitude: 37.18, longitude: -2.75 }),
    );
  });

  it('yields null latitude/longitude when ready but the codine is absent', async () => {
    municipalitiesRepository.data = [row('05999', 'Nowhere', 'Nowhere Province')];

    const { municipalities } = await callUseCase();

    expect(municipalities[0]).toEqual(
      expect.objectContaining({ latitude: null, longitude: null }),
    );
  });
});

describe('listMunicipalitiesUseCase search normalization (S3/D4)', () => {
  beforeEach(() => {
    seedCentroids(READY_DUMMY);
  });

  it('matches unaccented query against accented names: "cordoba" -> "Córdoba"', async () => {
    municipalitiesRepository.data = [row('14021', 'Córdoba', 'Córdoba'), row('28079', 'Madrid', 'Madrid')];

    const { municipalities } = await callUseCase({ search: 'cordoba' });

    expect(municipalities.map((m: any) => m.municipality)).toContain('Córdoba');
  });

  it('matches accented query against unaccented names: "córdoba" -> "Cordoba"', async () => {
    municipalitiesRepository.data = [row('14021', 'Cordoba', 'Cordoba'), row('28079', 'Madrid', 'Madrid')];

    const { municipalities } = await callUseCase({ search: 'córdoba' });

    expect(municipalities.map((m: any) => m.municipality)).toContain('Cordoba');
  });

  it('is case-insensitive: "CORDOBA" and "JAÉN" match', async () => {
    municipalitiesRepository.data = [
      row('14021', 'Córdoba', 'Córdoba'),
      row('23050', 'Jaén', 'Jaén'),
    ];

    const upper = await callUseCase({ search: 'CORDOBA' });
    expect(upper.municipalities.map((m: any) => m.municipality)).toContain('Córdoba');

    const jaen = await callUseCase({ search: 'JAÉN' });
    expect(jaen.municipalities.map((m: any) => m.municipality)).toContain('Jaén');

    const jaenPlain = await callUseCase({ search: 'jaen' });
    expect(jaenPlain.municipalities.map((m: any) => m.municipality)).toContain('Jaén');
  });

  it('trims surrounding whitespace in the search term', async () => {
    municipalitiesRepository.data = [row('14021', 'Córdoba', 'Córdoba')];

    const { municipalities } = await callUseCase({ search: '  cordoba  ' });

    expect(municipalities.map((m: any) => m.municipality)).toContain('Córdoba');
  });

  it('returns an empty list when nothing matches', async () => {
    municipalitiesRepository.data = [row('28079', 'Madrid', 'Madrid')];

    const { municipalities } = await callUseCase({ search: 'zzzz-not-a-place' });

    expect(municipalities).toEqual([]);
  });
});

describe('listMunicipalitiesUseCase ranking (S3/D4)', () => {
  beforeEach(() => {
    seedCentroids(READY_DUMMY);
    municipalitiesRepository.data = [
      row('14021', 'Córdoba', 'Córdoba'),
      row('14099', 'Cordobana', 'Sevilla'),
      row('41999', 'Puebla de Córdoba', 'Sevilla'),
      row('14022', 'Almodóvar del Río', 'Córdoba'),
      row('14016', 'Baena', 'Córdoba'),
      row('41001', 'Écija', 'Sevilla'),
    ];
  });

  it('ranks startsWith(municipality) > contains(municipality) > contains(province), alphabetical tiebreak', async () => {
    const { municipalities } = await callUseCase({ search: 'cordoba' });

    expect(municipalities.map((m: any) => m.municipality)).toEqual([
      'Córdoba', // tier 0, alphabetical before Cordobana
      'Cordobana', // tier 0
      'Puebla de Córdoba', // tier 1 (name contains)
      'Almodóvar del Río', // tier 2 (province), alphabetical before Baena
      'Baena', // tier 2
    ]);
  });
});

describe('listMunicipalitiesUseCase limit handling (S3/D4)', () => {
  beforeEach(() => {
    seedCentroids(READY_DUMMY);
    municipalitiesRepository.data = Array.from({ length: 25 }, (_, i) =>
      row(`230${String(i + 1).padStart(2, '0')}`, `Aldea${String(i + 1).padStart(2, '0')}`, 'Jaén'),
    );
  });

  it('defaults to limit 20 when search is present', async () => {
    const { municipalities } = await callUseCase({ search: 'aldea' });

    expect(municipalities).toHaveLength(20);
  });

  it('explicit limit slices the ranked results', async () => {
    const { municipalities } = await callUseCase({ search: 'aldea', limit: 3 });

    expect(municipalities.map((m: any) => m.municipality)).toEqual(['Aldea01', 'Aldea02', 'Aldea03']);
  });

  it('no-search listing returns all enriched municipalities (back-compat)', async () => {
    const { municipalities } = await callUseCase();

    expect(municipalities).toHaveLength(25);
    expect(municipalities[0]).toEqual(
      expect.objectContaining({ latitude: null, longitude: null }),
    );
  });
});

describe('listMunicipalitiesUseCase province/region filters (unchanged, S3/D4)', () => {
  beforeEach(() => {
    seedCentroids(READY_DUMMY);
    municipalitiesRepository.data = [
      row('23050', 'Jaén', 'Jaén'),
      row('23400', 'Úbeda', 'Jaén'),
      row('28079', 'Madrid', 'Madrid', 'Comunidad de Madrid'),
    ];
  });

  it('filters by province case-insensitively when no search is given', async () => {
    const { municipalities } = await callUseCase({ province: 'JAÉN' });

    expect(municipalities.map((m: any) => m.municipality).sort()).toEqual(['Jaén', 'Úbeda']);
  });

  it('filters by region when no search is given', async () => {
    const { municipalities } = await callUseCase({ region: 'comunidad de madrid' });

    expect(municipalities.map((m: any) => m.municipality)).toEqual(['Madrid']);
  });

  it('combines province filter with search', async () => {
    const { municipalities } = await callUseCase({ province: 'Jaén', search: 'ubeda' });

    expect(municipalities.map((m: any) => m.municipality)).toEqual(['Úbeda']);
  });
});
