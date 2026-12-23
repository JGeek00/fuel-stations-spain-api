import { IGN_UNIDADES_ADMINISTRATIVAS_BASE_URL } from '@/shared/config/constants';
import { logger } from '@/shared/utils/logger';
import type { MunicipalityCentroid } from '@/application/ports/repositories';

// IGN SignA layer 7 "Centroides - Municipios" (CC-BY 4.0, IGN/CNIG).
const CENTROIDS_LAYER_URL = `${IGN_UNIDADES_ADMINISTRATIVAS_BASE_URL}/7/query`;
const PAGE_SIZE = 10000;
// Hard cap on pages fetched in one load: the server may cap pages far below
// PAGE_SIZE, and a server ignoring resultOffset would loop forever otherwise.
const MAX_PAGES = 100;

// Spain bounding box used to drop corrupt upstream rows (mainland + islands).
const LAT_MIN = 27;
const LAT_MAX = 44;
const LON_MIN = -19;
const LON_MAX = 5;

function timeoutSignal(ms: number): AbortSignal | undefined {
  const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout;
  return typeof timeout === 'function' ? timeout(ms) : undefined;
}

interface CentroidFeature {
  properties?: {
    codine?: unknown;
    nombre?: unknown;
    provincia?: unknown;
    latitud?: unknown;
    longitud?: unknown;
    // Some payloads spell the fields latitude/longitude; accept both.
    latitude?: unknown;
    longitude?: unknown;
  };
}

/**
 * Fetches every IGN municipality centroid, paginating while the server
 * reports exceededTransferLimit. Returns a Map keyed by numeric codine
 * (parseInt of the 5-digit INE code), or null on any failure — including
 * zero valid rows, which the caller treats as "not ready" (503), never as
 * an empty-but-usable dataset.
 */
export async function fetchAllCentroids(): Promise<Map<number, MunicipalityCentroid> | null> {
  const centroids = new Map<number, MunicipalityCentroid>();
  // Raw (parseable) codines seen on previous pages, valid rows or not: a
  // later page entirely within this set means the server is repeating a
  // page instead of advancing.
  const seenCodines = new Set<number>();
  let offset = 0;
  let pages = 0;

  try {
    for (;;) {
      pages += 1;
      if (pages > MAX_PAGES) {
        logger.error(`IGN centroids pagination exceeded ${MAX_PAGES} pages (offset=${offset}); treating load as failed`);
        return null;
      }
      // encodeURIComponent (%20 spaces) rather than URLSearchParams (+ spaces).
      const entries: Record<string, string> = {
        where: "entidad_territorial='Municipio'",
        returnGeometry: 'false',
        outFields: 'codine,nombre,provincia,latitud,longitud',
        orderByFields: 'codine ASC',
        resultRecordCount: String(PAGE_SIZE),
        resultOffset: String(offset),
        f: 'geojson',
      };
      const query = Object.entries(entries)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join('&');
      const response = await fetch(`${CENTROIDS_LAYER_URL}?${query}`, {
        signal: timeoutSignal(10000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      const data = (await response.json()) as {
        features?: CentroidFeature[];
        exceededTransferLimit?: boolean;
      };
      if (!Array.isArray(data?.features)) {
        throw new Error('IGN centroids payload has no features array');
      }

      const pageCodines = new Set<number>();
      for (const feature of data.features) {
        const props = feature?.properties;
        if (!props) continue;
        const codineRaw = String(props.codine ?? '').trim();
        if (!/^\d+$/.test(codineRaw)) continue;
        const codine = parseInt(codineRaw, 10);
        if (codine < 0 || codine > 99999) continue;
        pageCodines.add(codine);
        if (centroids.has(codine)) continue;
        const latitude = Number(props.latitud ?? props.latitude);
        const longitude = Number(props.longitud ?? props.longitude);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
        if (latitude < LAT_MIN || latitude > LAT_MAX || longitude < LON_MIN || longitude > LON_MAX) continue;
        const nombre = typeof props.nombre === 'string' ? props.nombre.trim() : undefined;
        const provincia = typeof props.provincia === 'string' ? props.provincia.trim() : undefined;
        centroids.set(codine, { latitude, longitude, codine, nombre, provincia });
      }
      // Snapshot before adding this page: repeated iff every codine on this
      // page was already seen on a previous page.
      const repeatedPage = pageCodines.size > 0 && [...pageCodines].every((codine) => seenCodines.has(codine));
      for (const codine of pageCodines) seenCodines.add(codine);

      // The server may return far fewer rows per page than requested, so the
      // next offset advances by the rows actually received, not PAGE_SIZE.
      offset += data.features.length;
      if (!data.exceededTransferLimit) break;
      if (data.features.length === 0) {
        // Empty page while more was promised: the accumulated map may be
        // partial, so fail closed (never mark it ready).
        logger.error(`IGN centroids empty page at offset=${offset} but exceededTransferLimit is true; treating load as failed`);
        return null;
      }
      if (repeatedPage) {
        // Server is repeating a page (ignoring resultOffset): partial data
        // must never be marked ready, so fail the whole load. A page of
        // all-invalid rows with fresh codines does not trip this (the page
        // cap still bounds the loop).
        logger.error(`IGN centroids page at offset=${offset} repeats codines from previous pages but exceededTransferLimit is true; treating load as failed`);
        return null;
      }
    }
  } catch (error) {
    logger.error(error);
    return null;
  }

  // Zero valid rows = failure: readiness must never flip on an empty load.
  return centroids.size > 0 ? centroids : null;
}
