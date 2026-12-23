import type {
  IMunicipalityCentroidsRepository,
  MunicipalityCentroid,
} from '@/application/ports/repositories';

/**
 * In-memory IGN municipality centroids — owns the Map and its readiness flag.
 * Readiness is true only after a complete valid load in this process; an
 * empty replaceAll (failed/empty upstream payload) never becomes ready.
 */
/** Diacritic-insensitive normalization (mirrors the usecase search one). */
function normalizeName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

function provincePrefix(provinceId: unknown): string {
  const raw = String(provinceId ?? '').trim();
  return /^\d+$/.test(raw) ? parseInt(raw, 10).toString().padStart(2, '0') : raw;
}

class MunicipalityCentroidsRepositoryImpl implements IMunicipalityCentroidsRepository {
  private centroids = new Map<number, MunicipalityCentroid>();
  // `${codinePrefix}|${normalizedNombre}` -> centroid. Minetur ids are
  // sequential (not codines), so usecases resolve via province+name here.
  private byProvinceAndName = new Map<string, MunicipalityCentroid>();
  private ready = false;

  replaceAll(centroids: Map<number, MunicipalityCentroid>): void {
    // Defense in depth at the port boundary: rows with non-finite
    // coordinates are dropped, and readiness requires >=1 valid row left.
    const valid = new Map<number, MunicipalityCentroid>();
    const byName = new Map<string, MunicipalityCentroid>();
    for (const [codine, centroid] of centroids) {
      if (centroid && Number.isFinite(centroid.latitude) && Number.isFinite(centroid.longitude)) {
        const stored = { ...centroid, codine: centroid.codine ?? codine };
        valid.set(codine, stored);
        const nombre = normalizeName(stored.nombre);
        if (nombre) {
          const prefix = String(codine).padStart(5, '0').slice(0, 2);
          byName.set(`${prefix}|${nombre}`, stored);
        }
      }
    }
    this.centroids = valid;
    this.byProvinceAndName = byName;
    this.ready = this.centroids.size > 0;
  }

  get(codine: number): MunicipalityCentroid | undefined {
    return this.centroids.get(codine);
  }

  getByProvinceAndName(provinceId: unknown, name: unknown): MunicipalityCentroid | undefined {
    return this.byProvinceAndName.get(`${provincePrefix(provinceId)}|${normalizeName(name)}`);
  }

  has(codine: number): boolean {
    return this.centroids.has(codine);
  }

  size(): number {
    return this.centroids.size;
  }

  isReady(): boolean {
    return this.ready;
  }

  clear(): void {
    this.centroids.clear();
    this.byProvinceAndName.clear();
    this.ready = false;
  }

  codines(): number[] {
    return [...this.centroids.keys()];
  }
}

export const municipalityCentroidsRepository = new MunicipalityCentroidsRepositoryImpl();
export default municipalityCentroidsRepository;
