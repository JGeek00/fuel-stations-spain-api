import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Shared mocks (hoisted by Vitest) ────────────────────────────────────────
import '@tests/test-utils/controller-mocks';
import {
  createMockResponse,
  createMockNext,
  createMockRequest,
} from '@tests/test-utils/controller-mocks';

// ── Imports (after mocks) ──────────────────────────────────────────────────

import { municipalitiesController } from '@/interfaces/http/controllers/municipalities.controller';
import { logger } from '@/shared/utils/logger';
import { municipalitiesRepository } from '@/infrastructure/persistence/MunicipalitiesRepository';
import { sendApiError, errorStatus } from '@/shared/errors/error-handler';
import * as centroidsModule from '@/infrastructure/persistence/MunicipalityCentroidsRepository';

// Centroids singleton (S1/D4): the extended use case gates on readiness and
// enriches rows with latitude/longitude, so existing cases seed a ready
// repository (dummy entry => seeded ids enrich to null). Their seed literals
// carry `latitude: null, longitude: null` to keep exact-equality assertions.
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

function clearCentroids() {
  const wipe = centroidsRepo.clear ?? centroidsRepo.reset ?? centroidsRepo.resetAll;
  if (typeof wipe === 'function') wipe.call(centroidsRepo);
  else centroidsRepo.replaceAll?.(new Map());
}

const mockLoggerError = vi.mocked(logger.error);
const mockSendApiError = vi.mocked(sendApiError);

// ── Tests ──────────────────────────────────────────────────────────────────

describe('municipalitiesController', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.DISABLE_MUNICIPALITIES;
    // Shared controller-mocks errorStatus lacks UPSTREAM_UNAVAILABLE (D6 adds
    // 503 in the real module); override so the refactored controller maps it.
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
    centroidsRepo.replaceAll?.(new Map([[99999, { latitude: 40.0, longitude: -3.0 }]]));
  });

  afterEach(() => {
    // Reset the repository store through its setter (module-level state).
    municipalitiesRepository.data = [];
    clearCentroids();
  });

  describe('DISABLE_MUNICIPALITIES flag', () => {
    // The disabled-endpoint 404/500 behavior moved to the endpoint-disabled
    // middleware (tests/unit/middlewares/endpoint-disabled.middleware.spec.ts);
    // the controller itself never short-circuits on the flag.

    it('does not block when DISABLE_MUNICIPALITIES is false', async () => {
      municipalitiesRepository.data = [
        {
          municipalityId: '01',
          provinceId: '01',
          regionId: '01',
          municipality: 'Madrid',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
      ];
      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({
        municipalities: expect.arrayContaining([
          expect.objectContaining({ municipality: 'Madrid' }),
        ]),
      });
    });

    it('proceeds normally by default', async () => {
      municipalitiesRepository.data = [];
      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({ municipalities: [] });
    });
  });

  describe('response format', () => {
    it('returns municipalities wrapped in response object', async () => {
      const municipalities = [
        {
          municipalityId: '01',
          provinceId: '01',
          regionId: '01',
          municipality: 'Madrid',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '02',
          provinceId: '08',
          regionId: '08',
          municipality: 'Barcelona',
          province: 'Barcelona',
          region: 'Cataluña',
          latitude: null,
          longitude: null,
        },
      ];
      municipalitiesRepository.data = municipalities;

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({
        municipalities,
      });
    });

    it('returns empty municipalities array when no data', async () => {
      municipalitiesRepository.data = [];

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({ municipalities: [] });
    });

    it('returns all municipalities from repository', async () => {
      const municipalities = [
        {
          municipalityId: '01',
          provinceId: '01',
          regionId: '01',
          municipality: 'Madrid',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '08',
          provinceId: '08',
          regionId: '08',
          municipality: 'Barcelona',
          province: 'Barcelona',
          region: 'Cataluña',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '29',
          provinceId: '29',
          regionId: '29',
          municipality: 'Granada',
          province: 'Granada',
          region: 'Andalucía',
          latitude: null,
          longitude: null,
        },
      ];
      municipalitiesRepository.data = municipalities;

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({
        municipalities,
      });
    });
  });

  describe('error handling', () => {
    // The controller reads through listMunicipalitiesUseCase -> repository.list();
    // failures are simulated by making list() throw.
    function makeListThrow(value: unknown) {
      const listSpy = vi.spyOn(municipalitiesRepository, 'list').mockImplementation(() => {
        throw value;
      });
      return listSpy;
    }

    it('sends NOT_FOUND (404) for NOT_FOUND errors', async () => {
      const listSpy = makeListThrow({ error: { message: 'Not found', code: 'NOT_FOUND' } });

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.status).toHaveBeenCalledWith(404);
      listSpy.mockRestore();
    });

    it('sends 500 for an error code that is neither NOT_FOUND nor INTERNAL_ERROR', async () => {
      const listSpy = makeListThrow({ error: { message: 'Other failure', code: 'SOME_OTHER_CODE' } });

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.status).toHaveBeenCalledWith(500);
      listSpy.mockRestore();
    });

    it('sends INTERNAL_ERROR (500) for INTERNAL_ERROR errors', async () => {
      const listSpy = makeListThrow({ error: { message: 'Internal error', code: 'INTERNAL_ERROR' } });

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.status).toHaveBeenCalledWith(500);
      listSpy.mockRestore();
    });

    it('handles unexpected errors by logging and passing to next', async () => {
      const listSpy = makeListThrow(new Error('Unexpected repository error'));

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(mockLoggerError).toHaveBeenCalledWith(
        'Unexpected error in municipalities endpoint',
        { error: 'Unexpected repository error' }
      );
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'INTERNAL_ERROR' }),
        })
      );
      listSpy.mockRestore();
    });

    it('handles non-Error unexpected exceptions (string)', async () => {
      const listSpy = makeListThrow('String error');

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(mockLoggerError).toHaveBeenCalledWith(
        'Unexpected error in municipalities endpoint',
        { error: 'String error' }
      );
      expect(next).toHaveBeenCalled();
      listSpy.mockRestore();
    });

    it('handles null unexpected exceptions', async () => {
      const listSpy = makeListThrow(null);

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(mockLoggerError).toHaveBeenCalled();
      expect(next).toHaveBeenCalled();
      listSpy.mockRestore();
    });

    it('handles undefined unexpected exceptions', async () => {
      const listSpy = makeListThrow(undefined);

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(mockLoggerError).toHaveBeenCalled();
      expect(next).toHaveBeenCalled();
      listSpy.mockRestore();
    });
  });

  describe('edge cases', () => {
    it('handles municipalityId with various formats', async () => {
      const municipalities = [
        {
          municipalityId: '1',
          provinceId: '01',
          regionId: '01',
          municipality: 'Alovera',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '01001',
          provinceId: '01',
          regionId: '01',
          municipality: 'Madrid',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
      ];
      municipalitiesRepository.data = municipalities;

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({
        municipalities,
      });
    });

    it('returns data with special characters in municipality names', async () => {
      const municipalities = [
        {
          municipalityId: '02',
          provinceId: '28',
          regionId: '28',
          municipality: 'Alcalá de Henares',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '03',
          provinceId: '43',
          regionId: '51',
          municipality: 'Vitoria-Gasteiz',
          province: 'Araba/Álava',
          region: 'País Vasco',
          latitude: null,
          longitude: null,
        },
      ];
      municipalitiesRepository.data = municipalities;

      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({
        municipalities,
      });
    });
  });

  describe('search/limit query passthrough and 503 gate (S3/D4/D5)', () => {
    it('passes search through to the use case and returns enriched matches', async () => {
      centroidsRepo.replaceAll(
        new Map([
          [14021, { latitude: 37.88, longitude: -4.78, codine: 14021, nombre: 'Córdoba', provincia: 'Córdoba' }],
          [28079, { latitude: 40.4168, longitude: -3.7038, codine: 28079, nombre: 'Madrid', provincia: 'Madrid' }],
        ]),
      );
      municipalitiesRepository.data = [
        {
          municipalityId: '2063',
          provinceId: '14',
          regionId: '01',
          municipality: 'Córdoba',
          province: 'Córdoba',
          region: 'Andalucía',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '4354',
          provinceId: '28',
          regionId: '13',
          municipality: 'Madrid',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
      ];
      const req = createMockRequest({ query: { search: 'cordoba' } });
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.send).toHaveBeenCalledWith({
        municipalities: [
          expect.objectContaining({
            municipality: 'Córdoba',
            latitude: 37.88,
            longitude: -4.78,
          }),
        ],
      });
    });

    it('passes limit through to the use case when searching', async () => {
      municipalitiesRepository.data = [
        {
          municipalityId: '23001',
          provinceId: '23',
          regionId: '01',
          municipality: 'Aldea01',
          province: 'Jaén',
          region: 'Andalucía',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '23002',
          provinceId: '23',
          regionId: '01',
          municipality: 'Aldea02',
          province: 'Jaén',
          region: 'Andalucía',
          latitude: null,
          longitude: null,
        },
        {
          municipalityId: '23003',
          provinceId: '23',
          regionId: '01',
          municipality: 'Aldea03',
          province: 'Jaén',
          region: 'Andalucía',
          latitude: null,
          longitude: null,
        },
      ];
      const req = createMockRequest({ query: { search: 'aldea', limit: '2' } });
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      const sent = (res.send as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(sent.municipalities).toHaveLength(2);
      expect(sent.municipalities.map((m: any) => m.municipality)).toEqual(['Aldea01', 'Aldea02']);
    });

    it('maps UPSTREAM_UNAVAILABLE to HTTP 503 when centroids are not ready', async () => {
      clearCentroids();
      municipalitiesRepository.data = [
        {
          municipalityId: '4354',
          provinceId: '28',
          regionId: '13',
          municipality: 'Madrid',
          province: 'Madrid',
          region: 'Comunidad de Madrid',
          latitude: null,
          longitude: null,
        },
      ];
      const req = createMockRequest();
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'UPSTREAM_UNAVAILABLE' }),
        }),
      );
    });

    it('maps UPSTREAM_UNAVAILABLE to HTTP 503 also when searching', async () => {
      clearCentroids();
      const req = createMockRequest({ query: { search: 'cordoba' } });
      const res = createMockResponse();
      const next = createMockNext();

      await municipalitiesController(req, res, next);

      expect(res.status).toHaveBeenCalledWith(503);
    });
  });
});
