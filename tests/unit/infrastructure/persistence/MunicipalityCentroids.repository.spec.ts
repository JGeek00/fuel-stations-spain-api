import { describe, it, expect, beforeEach, afterEach } from 'vitest';

// RED target: src/infrastructure/persistence/MunicipalityCentroidsRepository.ts (S1/D1).
// Assumption: the singleton is exported under a conventional name (mirroring
// municipalitiesRepository). isReady/size may be methods or getters and the
// wipe operation may be clear() (D1) or reset(); helpers accept all variants
// but fail loudly if none exists.
import * as centroidsModule from '@/infrastructure/persistence/MunicipalityCentroidsRepository';

function resolveRepo(mod: Record<string, unknown>): Record<string, any> {
  const candidates = [
    mod.municipalityCentroidsRepository,
    mod.centroidsRepository,
    mod.municipalityCentroidRepository,
    mod.default,
    mod.MunicipalityCentroidsRepository,
  ];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object') return candidate as Record<string, any>;
  }
  return {} as Record<string, any>;
}

const repo = resolveRepo(centroidsModule as Record<string, unknown>);

function isReady(): boolean {
  expect(repo.isReady, 'centroids repository must expose isReady (method or getter)').toBeDefined();
  return typeof repo.isReady === 'function' ? repo.isReady() : repo.isReady;
}

function size(): number {
  expect(repo.size, 'centroids repository must expose size (method or getter)').toBeDefined();
  return typeof repo.size === 'function' ? repo.size() : repo.size;
}

function clearRepo(): void {
  const wipe = repo.clear ?? repo.reset ?? repo.resetAll;
  if (typeof wipe === 'function') {
    wipe.call(repo);
  } else if (typeof repo.replaceAll === 'function') {
    repo.replaceAll(new Map());
  }
}

describe('MunicipalityCentroidsRepository (S1/D1)', () => {
  beforeEach(() => {
    clearRepo();
  });

  afterEach(() => {
    clearRepo();
  });

  describe('singleton pattern', () => {
    it('returns the same instance on every import', async () => {
      const first = resolveRepo((await import('@/infrastructure/persistence/MunicipalityCentroidsRepository')) as Record<string, unknown>);
      const second = resolveRepo((await import('@/infrastructure/persistence/MunicipalityCentroidsRepository')) as Record<string, unknown>);
      expect(first).toBe(second);
      expect(first).toBe(repo);
    });
  });

  describe('initial state', () => {
    it('is not ready and has size 0 initially', () => {
      expect(isReady()).toBe(false);
      expect(size()).toBe(0);
    });

    it('get() misses before any load', () => {
      expect(repo.get(28079) ?? null).toBeNull();
    });
  });

  describe('replaceAll / readiness', () => {
    it('becomes ready after replaceAll with a valid map', () => {
      repo.replaceAll(new Map([[28079, { latitude: 40.4168, longitude: -3.7038 }]]));

      expect(isReady()).toBe(true);
      expect(size()).toBe(1);
    });

    it('replaceAll with an empty map does NOT become ready', () => {
      repo.replaceAll(new Map([[28079, { latitude: 40.4168, longitude: -3.7038 }]]));
      expect(isReady()).toBe(true);

      repo.replaceAll(new Map());

      expect(isReady()).toBe(false);
      expect(size()).toBe(0);
    });

    it('replaceAll replaces the previous content entirely', () => {
      repo.replaceAll(new Map([[28079, { latitude: 40.4168, longitude: -3.7038 }]]));
      repo.replaceAll(new Map([[29054, { latitude: 36.72, longitude: -4.42 }]]));

      expect(size()).toBe(1);
      expect(repo.get(28079) ?? null).toBeNull();
      expect(repo.get(29054)).toEqual(expect.objectContaining({ latitude: 36.72, longitude: -4.42 }));
    });

    it('replaceAll drops non-finite coordinates and is ready only if a valid row remains', () => {
      repo.replaceAll(
        new Map([
          [28079, { latitude: Number.NaN, longitude: -3.7038 }],
          [29054, { latitude: 36.72, longitude: Number.POSITIVE_INFINITY }],
          [4002, { latitude: 37.18, longitude: -2.75 }],
        ]),
      );
      expect(isReady()).toBe(true);
      expect(size()).toBe(1);
      expect(repo.has(28079)).toBe(false);
      expect(repo.has(29054)).toBe(false);
      expect(repo.has(4002)).toBe(true);

      repo.replaceAll(new Map([[28079, { latitude: Number.NaN, longitude: Number.NaN }]]));
      expect(isReady()).toBe(false);
      expect(size()).toBe(0);
    });
  });

  describe('get / has', () => {
    it('get(28079) returns the stored centroid', () => {
      repo.replaceAll(new Map([[28079, { latitude: 40.4168, longitude: -3.7038 }]]));

      expect(repo.get(28079)).toEqual(
        expect.objectContaining({ latitude: 40.4168, longitude: -3.7038 }),
      );
    });

    it('keys are numeric: get(parseInt("04002")) hits the entry stored under 4002', () => {
      repo.replaceAll(new Map([[parseInt('04002', 10), { latitude: 37.18, longitude: -2.75 }]]));

      expect(repo.get(4002)).toEqual(
        expect.objectContaining({ latitude: 37.18, longitude: -2.75 }),
      );
      expect(repo.get(parseInt('04002', 10))).toEqual(
        expect.objectContaining({ latitude: 37.18, longitude: -2.75 }),
      );
    });

    it('exposes has() consistent with get()', () => {
      expect(typeof repo.has, 'D1 lists has() on the centroids repository port').toBe('function');

      repo.replaceAll(new Map([[28079, { latitude: 40.4168, longitude: -3.7038 }]]));

      expect(repo.has(28079)).toBe(true);
      expect(repo.has(99999)).toBe(false);
    });
  });

  describe('getByProvinceAndName (Minetur join: provinceId == codine prefix + normalized nombre)', () => {
    it('resolves Madrid by ("28", "Madrid") -> codine 28079 centroid', () => {
      repo.replaceAll(
        new Map([[28079, { latitude: 40.42, longitude: -3.7, codine: 28079, nombre: 'Madrid', provincia: 'Madrid' }]]),
      );

      expect(repo.getByProvinceAndName('28', 'Madrid')).toEqual(
        expect.objectContaining({ latitude: 40.42, longitude: -3.7, codine: 28079 }),
      );
    });

    it('is diacritic/case/whitespace-insensitive and accepts numeric provinceId', () => {
      repo.replaceAll(
        new Map([[14021, { latitude: 37.849, longitude: -4.702, codine: 14021, nombre: 'Córdoba', provincia: 'Córdoba' }]]),
      );

      expect(repo.getByProvinceAndName(14, '  CORDOBA ')).toEqual(
        expect.objectContaining({ codine: 14021 }),
      );
      expect(repo.getByProvinceAndName('14', 'cordoba')).toEqual(expect.objectContaining({ codine: 14021 }));
    });

    it('misses on wrong province prefix or unknown name', () => {
      repo.replaceAll(
        new Map([[14021, { latitude: 37.849, longitude: -4.702, codine: 14021, nombre: 'Córdoba' }]]),
      );

      expect(repo.getByProvinceAndName('28', 'Córdoba') ?? null).toBeNull();
      expect(repo.getByProvinceAndName('14', 'Madrid') ?? null).toBeNull();
    });
  });

  describe('clear / reset', () => {
    it('exposes a clear (or reset) operation', () => {
      expect(typeof (repo.clear ?? repo.reset ?? repo.resetAll)).toBe('function');
    });

    it('clear restores not-ready state', () => {
      repo.replaceAll(new Map([[28079, { latitude: 40.4168, longitude: -3.7038 }]]));
      expect(isReady()).toBe(true);

      clearRepo();

      expect(isReady()).toBe(false);
      expect(size()).toBe(0);
      expect(repo.get(28079) ?? null).toBeNull();
    });
  });
});
