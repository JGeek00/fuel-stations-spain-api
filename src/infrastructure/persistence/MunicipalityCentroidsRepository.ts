import type {
  IMunicipalityCentroidsRepository,
  MunicipalityCentroid,
} from '@/application/ports/repositories';

/**
 * In-memory IGN municipality centroids — owns the Map and its readiness flag.
 * Readiness is true only after a complete valid load in this process; an
 * empty replaceAll (failed/empty upstream payload) never becomes ready.
 */
class MunicipalityCentroidsRepositoryImpl implements IMunicipalityCentroidsRepository {
  private centroids = new Map<number, MunicipalityCentroid>();
  private ready = false;

  replaceAll(centroids: Map<number, MunicipalityCentroid>): void {
    // Defense in depth at the port boundary: rows with non-finite
    // coordinates are dropped, and readiness requires >=1 valid row left.
    const valid = new Map<number, MunicipalityCentroid>();
    for (const [codine, centroid] of centroids) {
      if (centroid && Number.isFinite(centroid.latitude) && Number.isFinite(centroid.longitude)) {
        valid.set(codine, centroid);
      }
    }
    this.centroids = valid;
    this.ready = this.centroids.size > 0;
  }

  get(codine: number): MunicipalityCentroid | undefined {
    return this.centroids.get(codine);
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
    this.ready = false;
  }

  codines(): number[] {
    return [...this.centroids.keys()];
  }
}

export const municipalityCentroidsRepository = new MunicipalityCentroidsRepositoryImpl();
export default municipalityCentroidsRepository;
