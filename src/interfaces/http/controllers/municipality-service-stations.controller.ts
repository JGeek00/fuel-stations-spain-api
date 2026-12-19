import { NextFunction, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import * as Sentry from '@sentry/node';
import { logger } from '@/shared/utils/logger';
import {
  createInternalServerError,
  createValidationError,
  errorStatus,
  sendApiError,
} from '@/shared/errors/error-handler';
import { getMunicipalityServiceStationsUseCase } from '@/application/usecases/GetMunicipalityServiceStations.usecase';

interface MunicipalityServiceStationsQuery {
  distance?: string;
  coordinates?: string;
}

type MunicipalityServiceStationsRequest = Request<
  { municipalityId: string },
  Record<string, never>,
  Record<string, never>,
  MunicipalityServiceStationsQuery
>;

export const municipalityServiceStationsController = async (
  req: MunicipalityServiceStationsRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const errors = validationResult(req);

    if (!errors.isEmpty()) {
      throw createValidationError('Validation failed', errors.array());
    }

    const result = await getMunicipalityServiceStationsUseCase({
      municipalityId: Number(req.params.municipalityId),
      distance: req.query?.distance !== undefined ? Number(req.query.distance) : undefined,
      coordinates: req.query?.coordinates,
    });

    res.json(result);
  } catch (error) {
    if (error && typeof error === 'object' && 'error' in error) {
      const apiError = error as { error: { message: string; code: string; details?: unknown } };
      sendApiError(res, apiError, errorStatus(apiError.error.code));
    } else {
      Sentry.captureException(error);
      logger.error('Unexpected error in municipality service-stations endpoint', {
        error: error instanceof Error ? error.message : String(error),
      });
      next(createInternalServerError('Internal server error', error instanceof Error ? error : undefined));
    }
  }
};

export const getMunicipalityServiceStationsController = municipalityServiceStationsController;

export default municipalityServiceStationsController;
