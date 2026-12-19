import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type municipalitiesRepository from '@/infrastructure/persistence/MunicipalitiesRepository';
import { listMunicipalitiesUseCase } from '@/application/usecases/ListMunicipalities.usecase';
import { logger } from '@/shared/utils/logger';

export function listMunicipalitiesTool(server: McpServer, _municipalitiesRepository: typeof municipalitiesRepository): void {
  server.registerTool(
    'list_municipalities',
    {
      title: 'List Municipalities',
      description:
        'List Spanish municipalities with optional filters for province, region, or text search. Returns municipality IDs, names, province, and autonomous community (region).',
      inputSchema: {
        province: z.string().optional().describe('Filter by province name'),
        region: z.string().optional().describe('Filter by autonomous community (region) name'),
        search: z.string().optional().describe('Search by municipality name (partial match)'),
      },
    },
    async (args) => {
      try {
        const result = listMunicipalitiesUseCase({
          province: args.province,
          region: args.region,
          search: args.search,
        });
        const municipalities = result.municipalities;
        return {
          content: [{ type: 'text', text: JSON.stringify({ count: municipalities.length, municipalities }, null, 2) }],
        };
      } catch (error) {
        // ApiError ({error:{message,code}}) stringifies to '[object Object]';
        // surface message + code instead. Other throws keep `${error}`.
        const apiError =
          error && typeof error === 'object' && 'error' in error
            ? (error as { error?: { message?: unknown; code?: unknown } }).error
            : undefined;
        const detail =
          apiError && typeof apiError.message === 'string' && typeof apiError.code === 'string'
            ? `${apiError.message} (${apiError.code})`
            : `${error}`;
        logger.error('Error listing municipalities', { error: detail });
        return {
          content: [{ type: 'text', text: `Error listing municipalities: ${detail}` }],
          isError: true,
        };
      }
    }
  );
}
