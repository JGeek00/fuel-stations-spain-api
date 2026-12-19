import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

// ── Mock the job modules and the persisted-db seam ──────────────────────────
vi.mock('@/jobs/RealtimeSync.job', () => ({
  registerRealtimeJob: vi.fn(),
  runRealtimeSyncNow: vi.fn(),
}));
vi.mock('@/jobs/HistoricBackfill.job', () => ({
  registerHistoricBackfillJob: vi.fn(),
  runHistoricBackfillNow: vi.fn(),
}));
// S2/D2: polygons download is awaited LAST in startScheduledJobs (no cron).
vi.mock('@/jobs/PolygonsDownload.job', () => ({
  registerPolygonsDownloadJob: vi.fn(),
  runPolygonsDownloadNow: vi.fn(),
}));
vi.mock('@/infrastructure/persistence/memory-db', () => ({
  isPersistedDbInitialized: vi.fn(),
}));

// ── Imports (after mocks) ───────────────────────────────────────────────────
import { startScheduledJobs, registerScheduledJobs } from '@/jobs/scheduler';
import { registerRealtimeJob, runRealtimeSyncNow } from '@/jobs/RealtimeSync.job';
import { registerHistoricBackfillJob, runHistoricBackfillNow } from '@/jobs/HistoricBackfill.job';
import { registerPolygonsDownloadJob, runPolygonsDownloadNow } from '@/jobs/PolygonsDownload.job';
import { isPersistedDbInitialized } from '@/infrastructure/persistence/memory-db';

const mockRunRealtime = vi.mocked(runRealtimeSyncNow) as Mock;
const mockRegisterRealtime = vi.mocked(registerRealtimeJob) as Mock;
const mockRunBackfill = vi.mocked(runHistoricBackfillNow) as Mock;
const mockRegisterBackfill = vi.mocked(registerHistoricBackfillJob) as Mock;
const mockIsPersistedInitialized = vi.mocked(isPersistedDbInitialized) as Mock;
const mockRunPolygons = vi.mocked(runPolygonsDownloadNow) as Mock;
const mockRegisterPolygons = vi.mocked(registerPolygonsDownloadJob) as Mock;

describe('jobs/scheduler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRunRealtime.mockResolvedValue(undefined);
    mockRunBackfill.mockResolvedValue(undefined);
    mockRunPolygons.mockResolvedValue(undefined);
  });

  describe('startScheduledJobs', () => {
    it('runs the initial realtime sync, then registers the realtime cron', async () => {
      mockIsPersistedInitialized.mockReturnValue(false);

      await startScheduledJobs();

      expect(mockRunRealtime).toHaveBeenCalledTimes(1);
      expect(mockRegisterRealtime).toHaveBeenCalledTimes(1);
      // Initial load happens BEFORE the cron registers, so the first tick
      // does not double-load while the first run is still in flight.
      expect(mockRunRealtime.mock.invocationCallOrder[0]).toBeLessThan(mockRegisterRealtime.mock.invocationCallOrder[0]);
    });

    it('also runs and registers the historic backfill when the persisted db is initialized', async () => {
      mockIsPersistedInitialized.mockReturnValue(true);

      await startScheduledJobs();

      expect(mockRunBackfill).toHaveBeenCalledTimes(1);
      expect(mockRegisterBackfill).toHaveBeenCalledTimes(1);
      expect(mockRunBackfill.mock.invocationCallOrder[0]).toBeGreaterThan(mockRegisterRealtime.mock.invocationCallOrder[0]);
      expect(mockRegisterBackfill.mock.invocationCallOrder[0]).toBeGreaterThan(mockRunBackfill.mock.invocationCallOrder[0]);
    });

    it('skips the historic backfill entirely without an initialized persisted db', async () => {
      mockIsPersistedInitialized.mockReturnValue(false);

      await startScheduledJobs();

      expect(mockRunBackfill).not.toHaveBeenCalled();
      expect(mockRegisterBackfill).not.toHaveBeenCalled();
    });

    it('awaits the polygons download LAST, after realtime sync and historic backfill (S2/D2)', async () => {
      mockIsPersistedInitialized.mockReturnValue(true);

      await startScheduledJobs();

      expect(mockRunPolygons).toHaveBeenCalledTimes(1);
      const polygonsOrder = mockRunPolygons.mock.invocationCallOrder[0];
      expect(polygonsOrder).toBeGreaterThan(mockRunRealtime.mock.invocationCallOrder[0]);
      expect(polygonsOrder).toBeGreaterThan(mockRegisterRealtime.mock.invocationCallOrder[0]);
      expect(polygonsOrder).toBeGreaterThan(mockRunBackfill.mock.invocationCallOrder[0]);
      expect(polygonsOrder).toBeGreaterThan(mockRegisterBackfill.mock.invocationCallOrder[0]);
    });

    it('still runs the polygons download last when there is no persisted db', async () => {
      mockIsPersistedInitialized.mockReturnValue(false);

      await startScheduledJobs();

      expect(mockRunPolygons).toHaveBeenCalledTimes(1);
      expect(mockRunPolygons.mock.invocationCallOrder[0]).toBeGreaterThan(
        mockRegisterRealtime.mock.invocationCallOrder[0],
      );
    });

    it('does not register a polygons cron (one-off startup download only, D2)', async () => {
      mockIsPersistedInitialized.mockReturnValue(true);

      await startScheduledJobs();

      expect(mockRegisterPolygons).not.toHaveBeenCalled();
    });
  });

  describe('registerScheduledJobs', () => {
    it('registers the realtime cron and skips the backfill without a persisted db', () => {
      mockIsPersistedInitialized.mockReturnValue(false);

      registerScheduledJobs();

      expect(mockRegisterRealtime).toHaveBeenCalledTimes(1);
      expect(mockRegisterBackfill).not.toHaveBeenCalled();
    });

    it('registers both crons when the persisted db is initialized', () => {
      mockIsPersistedInitialized.mockReturnValue(true);

      registerScheduledJobs();

      expect(mockRegisterRealtime).toHaveBeenCalledTimes(1);
      expect(mockRegisterBackfill).toHaveBeenCalledTimes(1);
    });
  });
});
