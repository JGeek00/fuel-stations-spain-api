/**
 * Ports (interfaces) for the data layer.
 * Use cases depend on these, never on Drizzle or memory-db directly.
 */
export interface StationFilters {
  municipalityId?: number;
  provinceId?: number;
  regionId?: number;
  ids?: string[];
  boundingBox?: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  limit?: number;
  offset?: number;
}

export interface CheapestQuery {
  fuelType: string;
  latitude?: number;
  longitude?: number;
  distanceKm?: number;
  limit?: number;
}

export interface CompareQuery {
  fuelType: string;
  ids?: string[];
  municipalityId?: number;
  limit?: number;
}

export interface IStationRepository {
  query(filters: StationFilters): Promise<{ rows: Record<string, unknown>[]; count: number }>;
  findByStationId(stationId: string): Promise<Record<string, unknown> | null>;
  findCheapest(q: CheapestQuery): Promise<Record<string, unknown>[]>;
  compare(q: CompareQuery): Promise<Record<string, unknown>[]>;
  searchByLocation(lat: number, lon: number, distanceKm: number): Promise<Record<string, unknown>[]>;
  replaceAll(stations: Record<string, unknown>[], lastUpdatedISO: string): Promise<void>;
  getLastUpdated(): Promise<string | null>;
  count(): Promise<number>;
}

export interface IHistoricRepository {
  queryRange(stationId: string, startDate: string, endDate: string): Promise<Record<string, unknown>[]>;
  queryCurrent(stationId: string): Promise<Record<string, unknown> | null>;
}

export interface IMunicipalitiesRepository {
  list(filters?: { province?: string; region?: string; search?: string }): Record<string, unknown>[];
  replaceAll(data: Record<string, unknown>[]): void;
}

export interface MunicipalityCentroid {
  latitude: number;
  longitude: number;
  /** IGN 5-digit INE codine (map key). Minetur municipalityId is a sequential
   *  internal id, NOT a codine — never join on it. */
  codine?: number;
  /** IGN layer-7 display name (e.g. "Córdoba"); join key part 2 (see below). */
  nombre?: string;
  provincia?: string;
}

/** In-memory IGN municipality centroids (layer 7), keyed by numeric codine. */
export interface IMunicipalityCentroidsRepository {
  replaceAll(centroids: Map<number, MunicipalityCentroid>): void;
  get(codine: number): MunicipalityCentroid | undefined;
  /** Resolve a centroid by (INE province code, normalized municipality name):
   *  Minetur provinceId ("28") == codine prefix, name compared diacritic-
   *  insensitively across the systematic Minetur/IGN variants (article in
   *  parentheses vs prepended, bilingual '/' names, '-' vs '/').
   *  Undefined when no IGN row matches. */
  getByProvinceAndName(provinceId: unknown, name: unknown): MunicipalityCentroid | undefined;
  has(codine: number): boolean;
  size(): number;
  isReady(): boolean;
  clear(): void;
  codines(): number[];
}

export interface MunicipalityGeometry {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: unknown;
}

/** Municipality boundary geometries: memory cache -> disk -> on-demand IGN fetch. */
export interface IMunicipalityPolygonsStore {
  getGeometry(codine5: string, dir?: string): Promise<MunicipalityGeometry | null>;
  isValidGeometryFile(filePathOrGeometry: unknown): Promise<boolean>;
  writeGeometryAtomic(codine5: string, geometry: MunicipalityGeometry, dir?: string): Promise<void>;
}
