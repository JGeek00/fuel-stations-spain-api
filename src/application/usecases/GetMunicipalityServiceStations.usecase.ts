import { municipalitiesRepository } from '@/infrastructure/persistence/MunicipalitiesRepository';
import { municipalityCentroidsRepository } from '@/infrastructure/persistence/MunicipalityCentroidsRepository';
import { municipalityPolygonsStore } from '@/infrastructure/persistence/MunicipalityPolygonsStore';
import { getStationsUseCase } from '@/application/usecases/GetStations.usecase';
import { createNotFoundError } from '@/shared/errors/error-handler';
import type { ApiError } from '@/shared/errors/ErrorResponse.model';

export interface GetMunicipalityServiceStationsInput {
  municipalityId: number;
  distance?: number;
  coordinates?: string;
}

function upstreamUnavailable(message: string): ApiError {
  // Literal shape (same as createUpstreamUnavailableError): avoids depending on
  // that helper through partially-mocked error-handler modules in specs.
  return { error: { message, code: 'UPSTREAM_UNAVAILABLE' } };
}

/**
 * Locality stations: resolves the municipality's IGN centroid + boundary
 * geometry and delegates the stations query verbatim to getStationsUseCase
 * (same bbox/clamp/response shape as GET /service-stations?coordinates=…).
 * Unknown id -> 404; centroids not ready / no centroid / no geometry -> 503.
 */
export async function getMunicipalityServiceStationsUseCase(input: GetMunicipalityServiceStationsInput) {
  const municipalityId = Number(input.municipalityId);
  const municipality = municipalitiesRepository
    .list()
    .find((row) => parseInt(String(row.municipalityId ?? ''), 10) === municipalityId);

  if (!municipality) {
    throw createNotFoundError('Municipality not found');
  }

  if (!municipalityCentroidsRepository.isReady()) {
    throw upstreamUnavailable('Municipality centroids are not available yet');
  }
  const centroid = municipalityCentroidsRepository.get(municipalityId);
  if (!centroid) {
    throw upstreamUnavailable('Municipality centroid is not available');
  }

  // Coordinates that trim to empty count as absent (use the centroid).
  const coordinates = typeof input.coordinates === 'string' ? input.coordinates.trim() : input.coordinates;
  const center = coordinates ? coordinates : `${centroid.latitude},${centroid.longitude}`;
  const stations = await getStationsUseCase({ coordinates: center, distance: input.distance });

  const codine5 = String(municipalityId).padStart(5, '0');
  const geometry = await municipalityPolygonsStore.getGeometry(codine5);
  if (!geometry) {
    throw upstreamUnavailable('Municipality boundary geometry is not available');
  }

  return {
    municipality: {
      municipalityId: String(municipality.municipalityId),
      municipality: String(municipality.municipality ?? ''),
      province: String(municipality.province ?? ''),
      region: String(municipality.region ?? ''),
      latitude: centroid.latitude,
      longitude: centroid.longitude,
      centroid: {
        type: 'Point' as const,
        coordinates: [centroid.longitude, centroid.latitude] as [number, number],
      },
    },
    geometry,
    lastUpdated: stations.lastUpdated,
    count: stations.count,
    results: stations.results,
  };
}
