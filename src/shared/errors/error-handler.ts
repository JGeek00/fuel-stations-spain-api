import type { Response } from 'express';
import type { ApiError } from '@/shared/errors/ErrorResponse.model';

const isDevelopment = process.env.NODE_ENV !== 'production';

/**
 * Creates a validation error (400).
 * Use for express-validator results or business validation failures.
 */
export function createValidationError(message: string, details?: unknown): ApiError {
  return {
    error: {
      message,
      code: 'VALIDATION_ERROR',
      details: details !== undefined ? details : undefined,
    },
  };
}

/**
 * Creates a bad request error (400).
 * Use for malformed requests (e.g., offset >= limit).
 */
export function createBadRequestError(message: string): ApiError {
  return {
    error: {
      message,
      code: 'BAD_REQUEST',
    },
  };
}

/**
 * Creates a not found error (404).
 */
export function createNotFoundError(message = 'Not found'): ApiError {
  return {
    error: {
      message,
      code: 'NOT_FOUND',
    },
  };
}

/**
 * Creates an upstream unavailable error (503).
 * Use when a required upstream dataset (e.g. IGN centroids) is not available
 * in this process, so serving partial data would be wrong.
 */
export function createUpstreamUnavailableError(message = 'Upstream data unavailable'): ApiError {
  return {
    error: {
      message,
      code: 'UPSTREAM_UNAVAILABLE',
    },
  };
}

/**
 * Creates an internal server error (500).
 * In development mode, includes the stack trace in details.
 */
export function createInternalServerError(message = 'Internal server error', error?: unknown): ApiError {
  const apiError: ApiError = {
    error: {
      message: isDevelopment ? message : 'Internal server error',
      code: 'INTERNAL_ERROR',
    },
  };

  if (isDevelopment && error instanceof Error) {
    apiError.error.details = error.stack;
  }

  return apiError;
}

/**
 * Sends a normalized API error response.
 */
export function sendApiError(res: Response, apiError: ApiError, statusCode: number): void {
  res.status(statusCode).json(apiError);
}

/**
 * Extracts the HTTP status code for a given error code.
 */
export function errorStatus(code: string): number {
  switch (code) {
    case 'VALIDATION_ERROR':
    case 'BAD_REQUEST':
      return 400;
    case 'NOT_FOUND':
      return 404;
    case 'UPSTREAM_UNAVAILABLE':
      return 503;
    case 'INTERNAL_ERROR':
      return 500;
    default:
      return 500;
  }
}
