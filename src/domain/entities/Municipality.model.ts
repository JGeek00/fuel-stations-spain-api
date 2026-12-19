export interface Municipality {
  municipalityId: string;
  provinceId: string;
  regionId: string;
  municipality: string;
  province: string;
  region: string;
  // Enriched by the list usecase from the IGN centroids join (null when the
  // ready centroids map has no entry for this codine). Optional on the raw
  // stored rows, which predate the enrichment.
  latitude?: number | null;
  longitude?: number | null;
}
