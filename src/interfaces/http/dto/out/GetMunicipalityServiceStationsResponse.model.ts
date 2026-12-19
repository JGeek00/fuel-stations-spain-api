import { FuelStation } from "@/domain/entities/FuelStation.model";

export interface MunicipalityLocality {
  municipalityId: string;
  municipality: string;
  province: string;
  region: string;
  latitude: number;
  longitude: number;
  /** GeoJSON Point in [longitude, latitude] order. */
  centroid: {
    type: 'Point';
    coordinates: [number, number];
  };
}

export interface GetMunicipalityServiceStationsResponse {
  municipality: MunicipalityLocality;
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: unknown;
  };
  lastUpdated: Date;
  count: number;
  results: FuelStation[];
}
