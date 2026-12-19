import { param, query } from 'express-validator';

export const municipalitiesValidations = [
  query('search')
    .optional()
    .trim()
    .isLength({ max: 100 })
    .withMessage('Search parameter must be at most 100 characters'),
  query('limit')
    .isInt({ min: 1, max: 100 })
    .optional()
    .withMessage('Limit parameter must be an int value between 1 and 100'),
  query('province').optional().isString().withMessage('Province parameter must be a string'),
  query('region').optional().isString().withMessage('Region parameter must be a string'),
];

// Coordinates validator mirrors service-stations.validation.ts.
export const municipalityServiceStationsValidations = [
  param('municipalityId').isInt().withMessage('MunicipalityId parameter must be an int value'),
  query('distance').isInt().optional().withMessage('Distance must be a number (min 10 Km, max 50 Km)'),
  query('coordinates')
    .optional()
    .custom((value) => {
      // Trimmed-empty counts as absent (the usecase trims and falls back to
      // the centroid); non-empty invalid values still fail below.
      if (typeof value === 'string' && value.trim() === '') return true;
      const [latitude, longitude] = value.split(',');
      if (!latitude || !longitude) {
        throw new Error('Both latitude and longitude are required');
      }
      const lat = parseFloat(latitude);
      if (isNaN(lat) || lat < -90 || lat > 90) {
        throw new Error('Latitude must be a number between -90 and 90');
      }
      const lon = parseFloat(longitude);
      if (isNaN(lon) || lon < -180 || lon > 180) {
        throw new Error('Longitude must be a number between -180 and 180');
      }
      return true;
    }),
];
