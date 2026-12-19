import { describe, it, expect } from 'vitest';
import { FieldValidationError, validationResult } from 'express-validator';
import type { Request } from 'express';
import { municipalityServiceStationsValidations } from '@/interfaces/http/validations/municipalities.validation';

/**
 * Helper to run the locality-stations validation chains against a mock
 * Express request (same chain.run pattern as service-stations.validation.spec).
 * municipalityId param is valid by default so only coordinates errors surface.
 */
async function runValidations(query: Record<string, unknown>, params: Record<string, unknown> = { municipalityId: '28079' }) {
  const mockReq = {
    query,
    body: {},
    params,
    cookies: {},
    headers: {},
  } as Request;

  for (const chain of municipalityServiceStationsValidations) {
    await chain.run(mockReq);
  }

  return validationResult(mockReq);
}

function coordinatesErrors(result: ReturnType<typeof validationResult>) {
  return result.array().filter(
    (e): e is FieldValidationError => e.type === 'field' && e.path === 'coordinates',
  );
}

describe('municipalityServiceStationsValidations coordinates', () => {
  it('treats whitespace-only coordinates as absent (valid, falls back to centroid)', async () => {
    const result = await runValidations({ coordinates: '   ' });
    expect(coordinatesErrors(result)).toHaveLength(0);
  });

  it('treats empty-string coordinates as absent (valid)', async () => {
    const result = await runValidations({ coordinates: '' });
    expect(coordinatesErrors(result)).toHaveLength(0);
  });

  it('succeeds when coordinates is omitted', async () => {
    const result = await runValidations({});
    expect(coordinatesErrors(result)).toHaveLength(0);
  });

  it('succeeds with valid coordinates', async () => {
    const result = await runValidations({ coordinates: '40.4168,-3.7038' });
    expect(coordinatesErrors(result)).toHaveLength(0);
  });

  it("fails when coordinates is 'abc' (non-empty invalid still 400)", async () => {
    const result = await runValidations({ coordinates: 'abc' });
    expect(coordinatesErrors(result).length).toBeGreaterThan(0);
  });

  it('fails when latitude is not a number', async () => {
    const result = await runValidations({ coordinates: 'abc,-3.7038' });
    expect(coordinatesErrors(result).length).toBeGreaterThan(0);
    expect(coordinatesErrors(result)[0].msg).toBe('Latitude must be a number between -90 and 90');
  });
});
