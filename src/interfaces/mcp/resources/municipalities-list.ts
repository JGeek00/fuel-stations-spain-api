import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type municipalitiesRepository from '@/infrastructure/persistence/MunicipalitiesRepository';
import { listMunicipalitiesUseCase } from '@/application/usecases/ListMunicipalities.usecase';
import { logger } from '@/shared/utils/logger';

export function registerMunicipalitiesResource(server: McpServer, _municipalitiesStore: typeof municipalitiesRepository): void {
  server.registerResource(
    'municipalities-list',
    'fuelstations://municipalities/all',
    {
      description: 'Complete list of all Spanish municipalities with their IDs, province, and autonomous community (region).',
      mimeType: 'application/json',
    },
    async () => {
      try {
        const result = listMunicipalitiesUseCase();
        return {
          contents: [
            {
              uri: 'fuelstations://municipalities/all',
              mimeType: 'application/json',
              text: JSON.stringify({ count: result.municipalities.length, municipalities: result.municipalities }, null, 2),
            },
          ],
        };
      } catch (error) {
        // Propagate like the sibling database-info resource (no catch there):
        // ApiError-shaped failures become an Error carrying message + code so
        // e.g. the centroids gate surfaces UPSTREAM_UNAVAILABLE; any other
        // error is rethrown as-is.
        const apiError =
          error && typeof error === 'object' && 'error' in error
            ? (error as { error?: { message?: unknown; code?: unknown } }).error
            : undefined;
        if (apiError && typeof apiError.message === 'string' && typeof apiError.code === 'string') {
          logger.error('Error listing municipalities', { error: apiError.message });
          throw new Error(`${apiError.message} (${apiError.code})`);
        }
        throw error;
      }
    }
  );
}
