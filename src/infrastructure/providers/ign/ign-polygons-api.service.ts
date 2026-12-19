import { IGN_UNIDADES_ADMINISTRATIVAS_BASE_URL } from '@/shared/config/constants';
import { logger } from '@/shared/utils/logger';
import type { MunicipalityGeometry } from '@/application/ports/repositories';

// IGN SignA layer 15 "Municipios" polygons (CC-BY 4.0, IGN/CNIG), simplified
// server-side: maxAllowableOffset + geometryPrecision keep payloads small.
const POLYGONS_LAYER_URL = `${IGN_UNIDADES_ADMINISTRATIVAS_BASE_URL}/15/query`;

function timeoutSignal(ms: number): AbortSignal | undefined {
  const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout;
  return typeof timeout === 'function' ? timeout(ms) : undefined;
}

function isFinitePosition(value: unknown): boolean {
  // GeoJSON position: [lon, lat, ...]; lon in [-180,180], lat in [-90,90],
  // every ordinate (including any beyond the first two) finite.
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate)) &&
    value[0] >= -180 &&
    value[0] <= 180 &&
    value[1] >= -90 &&
    value[1] <= 90
  );
}

function isValidRing(value: unknown): boolean {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isFinitePosition)) return false;
  // Closed ring: first position deep-equal to the last.
  const first = value[0] as unknown[];
  const last = value[value.length - 1] as unknown[];
  return first.length === last.length && first.every((coordinate, index) => coordinate === last[index]);
}

function isValidPolygonCoordinates(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(isValidRing);
}

export function isValidPolygonGeometry(value: unknown): value is MunicipalityGeometry {
  if (!value || typeof value !== 'object') return false;
  const geometry = value as { type?: unknown; coordinates?: unknown };
  if (geometry.type === 'Polygon') {
    return isValidPolygonCoordinates(geometry.coordinates);
  }
  if (geometry.type === 'MultiPolygon') {
    return (
      Array.isArray(geometry.coordinates) &&
      geometry.coordinates.length > 0 &&
      geometry.coordinates.every(isValidPolygonCoordinates)
    );
  }
  return false;
}

/**
 * Fetches boundary geometries for one chunk of 5-digit codines (callers chunk
 * by 100). Returns geometries keyed by padded codine, or null on failure.
 * Codines without a (valid) feature are simply absent from the map.
 */
export async function fetchPolygonGeometries(
  codines5: string[],
): Promise<Map<string, MunicipalityGeometry> | null> {
  const geometries = new Map<string, MunicipalityGeometry>();
  if (codines5.length === 0) return geometries;

  // Defense in depth at the query boundary: codines are interpolated into a
  // WHERE ... IN (...) clause, so any entry that is not 1-5 digits fails the
  // whole request instead of being sent upstream (or filtered silently).
  const codines: string[] = [];
  for (const codine of codines5) {
    const normalized = String(codine).trim();
    if (!/^\d{1,5}$/.test(normalized)) {
      logger.error(`IGN polygons request rejected: invalid codine ${JSON.stringify(String(codine))}`);
      return null;
    }
    codines.push(normalized.padStart(5, '0'));
  }

  try {
    const inList = codines.map((codine) => `'${codine}'`).join(',');
    // encodeURIComponent (%20 spaces) rather than URLSearchParams (+ spaces):
    // both are valid form encoding, %20 keeps the where clause unambiguous.
    const entries: Record<string, string> = {
      where: `codine IN (${inList})`,
      outFields: 'codine',
      returnGeometry: 'true',
      outSR: '4326',
      maxAllowableOffset: '0.0005',
      geometryPrecision: '5',
      f: 'geojson',
    };
    const query = Object.entries(entries)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&');
    const response = await fetch(`${POLYGONS_LAYER_URL}?${query}`, {
      signal: timeoutSignal(15000),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    const data = (await response.json()) as {
      features?: Array<{ properties?: { codine?: unknown }; geometry?: unknown }>;
      exceededTransferLimit?: boolean;
    };
    if (!Array.isArray(data?.features)) {
      throw new Error('IGN polygons payload has no features array');
    }
    if (data.exceededTransferLimit) {
      // A truncated chunk would silently drop codines; fail the chunk so the
      // job counts it failed (single-codine fetches are unaffected in practice).
      throw new Error('IGN polygons payload exceeded transfer limit');
    }

    for (const feature of data.features) {
      const codineRaw = String(feature?.properties?.codine ?? '').trim();
      if (!/^\d{1,5}$/.test(codineRaw)) continue;
      if (!isValidPolygonGeometry(feature.geometry)) continue;
      geometries.set(codineRaw.padStart(5, '0'), feature.geometry);
    }
    return geometries;
  } catch (error) {
    logger.error(error);
    return null;
  }
}
