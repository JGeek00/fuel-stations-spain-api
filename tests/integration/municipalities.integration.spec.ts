import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

vi.mock('@/shared/utils/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    banner: vi.fn(),
  },
}));

// The typia transform does not run under vitest (esbuild), so the runtime
// module cannot assert — same treatment as tests/unit/services/data-provider-api.service.spec.ts
vi.mock('typia', () => ({
  default: {
    assert: vi.fn((value: unknown) => value),
  },
}));

import { realtimeDataService } from '@/infrastructure/sync/realtime-data.service';
import { municipalitiesController } from '@/interfaces/http/controllers/municipalities.controller';
import { municipalitiesRepository } from '@/infrastructure/persistence/MunicipalitiesRepository';
import { municipalityCentroidsRepository } from '@/infrastructure/persistence/MunicipalityCentroidsRepository';
import { logger } from '@/shared/utils/logger';
import { municipalitiesResponse, stubProviderFetch } from './helpers';

const next: NextFunction = () => {};

const createMockRes = (): Response => {
  const res = {} as Response;
  res.status = vi.fn().mockReturnThis();
  res.send = vi.fn().mockReturnValue(res);
  return res;
};

describe('MunicipalitiesRepository (integration, real service + controller)', () => {
  beforeEach(() => {
    municipalitiesRepository.replaceAll([]);
    // Ready centroids (unrelated codine) so the gate passes; 4354 (Madrid, province 28) gets null lat/lon: no IGN nombre match seeded.
    municipalityCentroidsRepository.replaceAll(new Map([[99999, { latitude: 40, longitude: -3 }]]));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    municipalitiesRepository.replaceAll([]);
    municipalityCentroidsRepository.clear();
  });

  it('is populated by realtimeDataService.loadMunicipalities with renamed keys', async () => {
    stubProviderFetch({ municipalities: municipalitiesResponse() });

    await realtimeDataService.loadMunicipalities();

    expect(municipalitiesRepository.data).toEqual([
      {
        municipalityId: '4354',
        provinceId: '28',
        regionId: '29',
        municipality: 'Madrid',
        province: 'MADRID',
        region: 'Madrid',
      },
    ]);
  });

  it('stays untouched when the provider fetch fails', async () => {
    const previous = [{ municipalityId: '1', provinceId: '1', regionId: '1', municipality: 'X', province: 'X', region: 'X' }];
    municipalitiesRepository.replaceAll(previous);
    stubProviderFetch({ reject: new Error('Network down') });

    await realtimeDataService.loadMunicipalities();

    expect(municipalitiesRepository.data).toBe(previous);
    expect(logger.error).toHaveBeenCalled();
  });

  it('municipalitiesController serves the repository data', async () => {
    stubProviderFetch({ municipalities: municipalitiesResponse() });
    await realtimeDataService.loadMunicipalities();

    const res = createMockRes();
    await municipalitiesController({} as Request, res, next);

    expect(res.send).toHaveBeenCalledWith({
      municipalities: municipalitiesRepository.data.map((m) => ({ ...m, latitude: null, longitude: null })),
    });
  });
});
