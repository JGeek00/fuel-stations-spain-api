import { municipalitiesRepository } from '@/infrastructure/persistence/MunicipalitiesRepository';
import { municipalityCentroidsRepository } from '@/infrastructure/persistence/MunicipalityCentroidsRepository';
import type { ApiError } from '@/shared/errors/ErrorResponse.model';

export interface ListMunicipalitiesFilters {
  province?: string;
  region?: string;
  search?: string;
  limit?: number;
}

function upstreamUnavailable(message: string): ApiError {
  // Literal shape (same as createUpstreamUnavailableError): avoids depending on
  // that helper through partially-mocked error-handler modules in specs.
  return { error: { message, code: 'UPSTREAM_UNAVAILABLE' } };
}

/** Diacritic-insensitive normalization: NFD, strip combining marks, lowercase, trim. */
function normalize(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

function clampLimit(limit: number | undefined): number {
  const value = limit === undefined ? 20 : Number(limit);
  if (!Number.isFinite(value)) return 20;
  return Math.min(100, Math.max(1, Math.trunc(value)));
}

/**
 * Lists municipalities enriched with IGN centroid coordinates.
 * Gates on centroid readiness (503 UPSTREAM_UNAVAILABLE) — including the
 * no-search listing — so a coordinate-less list is never served as success.
 * Province/region filtering keeps the repository's lowercase-includes
 * semantics; text search (diacritic-insensitive, tier-ranked) lives here.
 */
export function listMunicipalitiesUseCase(filters?: ListMunicipalitiesFilters) {
  if (!municipalityCentroidsRepository.isReady()) {
    throw upstreamUnavailable('Municipality centroids are not available yet');
  }

  const rows = municipalitiesRepository.list({
    province: filters?.province,
    region: filters?.region,
  });

  const enriched: Array<Record<string, unknown> & { latitude: number | null; longitude: number | null }> = rows.map((row) => {
    // Minetur municipalityId is a sequential internal id, NOT the IGN codine:
    // resolve via (provinceId == codine prefix, normalized municipality name).
    const centroid = municipalityCentroidsRepository.getByProvinceAndName(row.provinceId, row.municipality);
    return {
      ...row,
      latitude: centroid?.latitude ?? null,
      longitude: centroid?.longitude ?? null,
    };
  });

  const search = normalize(filters?.search);
  if (!search) {
    return { municipalities: enriched };
  }

  const ranked = enriched
    .map((municipality) => {
      const name = normalize(municipality.municipality);
      const province = normalize(municipality.province);
      const tier = name.startsWith(search) ? 0 : name.includes(search) ? 1 : province.includes(search) ? 2 : -1;
      return { municipality, name, tier };
    })
    .filter((entry) => entry.tier >= 0)
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.name !== b.name) return a.name < b.name ? -1 : 1;
      return (
        parseInt(String(a.municipality.municipalityId ?? ''), 10) -
        parseInt(String(b.municipality.municipalityId ?? ''), 10)
      );
    });

  return { municipalities: ranked.slice(0, clampLimit(filters?.limit)).map((entry) => entry.municipality) };
}
