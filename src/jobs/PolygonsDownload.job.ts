import { join } from 'node:path';
import { logger } from '@/shared/utils/logger';
import { municipalityCentroidsRepository } from '@/infrastructure/persistence/MunicipalityCentroidsRepository';
import {
  MUNICIPALITY_POLYGONS_DIR,
  isValidGeometryFile,
  writeGeometryAtomic,
} from '@/infrastructure/persistence/MunicipalityPolygonsStore';
import { fetchPolygonGeometries, isValidPolygonGeometry } from '@/infrastructure/providers/ign/ign-polygons-api.service';

// IGN polygons are requested in IN-chunks of 100 codines (D2).
const CHUNK_SIZE = 100;

/** Polygons are a one-off startup download — there is no cron to register. */
export function registerPolygonsDownloadJob(): void {
  logger.info('  ⏰ Polygon download has no cron (startup-only step)');
}

/**
 * One-off startup job (awaited LAST in startScheduledJobs, before listen):
 * downloads every missing municipality polygon into MUNICIPALITY_POLYGONS_DIR.
 * Valid existing files are skipped (manual seeding = cache hits); corrupt
 * files are treated as missing and overwritten. Never throws — per-chunk and
 * per-file failures are logged and counted so startup always completes.
 */
export async function runPolygonsDownloadNow(dir: string = MUNICIPALITY_POLYGONS_DIR): Promise<void> {
  const startedAt = Date.now();
  let downloaded = 0;
  let skipped = 0;
  let failed = 0;

  try {
    if (!municipalityCentroidsRepository.isReady()) {
      logger.warn('Polygon download skipped: municipality centroids not ready');
      logger.info(
        `Polygon download complete: downloaded=${downloaded} skipped=${skipped} failed=${failed} durationMs=${Date.now() - startedAt}`,
      );
      return;
    }

    const expected = municipalityCentroidsRepository.codines().map((codine) => String(codine).padStart(5, '0'));
    const total = expected.length;

    const missing: string[] = [];
    for (const codine5 of expected) {
      if (await isValidGeometryFile(join(dir, `${codine5}.json`))) {
        skipped += 1;
      } else {
        missing.push(codine5);
      }
    }

    logger.info(`Polygon download start: missing=${missing.length} total=${total} skipped=${skipped}`);

    for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
      const chunk = missing.slice(i, i + CHUNK_SIZE);
      const geometries = await fetchPolygonGeometries(chunk);
      if (geometries === null) {
        failed += chunk.length;
        logger.error(`Polygon download chunk failed (${chunk.length} codines): ${chunk[0]}..${chunk[chunk.length - 1]}`);
      } else {
        for (const codine5 of chunk) {
          const geometry = geometries.get(codine5);
          if (!isValidPolygonGeometry(geometry)) {
            failed += 1;
            continue;
          }
          try {
            await writeGeometryAtomic(codine5, geometry, dir);
            downloaded += 1;
          } catch (error) {
            failed += 1;
            logger.warn(`Failed to write polygon ${codine5}`, {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      // Progress at least every chunk (and therefore at least every ~1000 files).
      logger.info(
        `Polygon download progress: downloaded=${downloaded} skipped=${skipped} failed=${failed} processed=${Math.min(i + CHUNK_SIZE, missing.length)}/${missing.length} total=${total}`,
      );
    }

    logger.info(
      `Polygon download complete: downloaded=${downloaded} skipped=${skipped} failed=${failed} durationMs=${Date.now() - startedAt}`,
    );
  } catch (error) {
    // Startup must never fail because of the polygons step.
    failed += 1;
    logger.error('Polygon download failed unexpectedly (startup continues)', {
      error: error instanceof Error ? error.message : String(error),
    });
    logger.info(
      `Polygon download complete: downloaded=${downloaded} skipped=${skipped} failed=${failed} durationMs=${Date.now() - startedAt}`,
    );
  }
}
