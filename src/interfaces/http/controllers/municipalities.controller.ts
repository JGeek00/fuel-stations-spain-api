import { NextFunction, Request, Response } from "express";
import { validationResult } from "express-validator";
import { GetMunicipalitiesResponse } from "@/interfaces/http/dto/out/GetMunicipalitiesResponse.model";
import {
  createInternalServerError,
  createValidationError,
  errorStatus,
  sendApiError,
} from '@/shared/errors/error-handler';
import { logger } from '@/shared/utils/logger';
import { listMunicipalitiesUseCase } from '@/application/usecases/ListMunicipalities.usecase';

interface MunicipalitiesQuery {
  province?: string;
  region?: string;
  search?: string;
  limit?: string;
}

export const municipalitiesController = async (
  req: Request,
  res: Response<GetMunicipalitiesResponse>,
  next: NextFunction
): Promise<void> => {
  const query = (req.query ?? {}) as unknown as MunicipalitiesQuery;
  try {
    const errors = validationResult(req);

    if (!errors.isEmpty()) {
      throw createValidationError('Validation failed', errors.array());
    }

    const data = listMunicipalitiesUseCase({
      province: query.province,
      region: query.region,
      search: query.search,
      limit: query.limit !== undefined ? Number(query.limit) : undefined,
    }).municipalities;
    res.send({
      municipalities: data as unknown as GetMunicipalitiesResponse['municipalities'],
    })
  } catch (error) {
    if (error && typeof error === 'object' && 'error' in error) {
      const apiError = error as { error: { message: string; code: string; details?: unknown }; code?: string };
      sendApiError(res, apiError, errorStatus(apiError.error.code));
    } else {
      logger.error('Unexpected error in municipalities endpoint', { error: error instanceof Error ? error.message : String(error) });
      next(createInternalServerError('Internal server error', error instanceof Error ? error : undefined));
    }
  }
}
