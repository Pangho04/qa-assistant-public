import { runBackfill } from './r2-cost/backfill';
import { loadR2Config } from './r2-cost/config';
import { runCompensationConsumer } from './r2-cost/consumer';
import { purgeTombstones } from './r2-cost/retention';
import type { Env } from './shared/env';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function scheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  if (!env.DB) {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ event: 'r2_scheduled_skip', reason: 'no_db_binding' }));
    return;
  }

  const cfg = loadR2Config(env);

  // Gap-1: drive the resumable backfill until status='done' (then it self-returns).
  // waitUntil (not await) isolates a backfill failure from the rest of the tick;
  // the bucket guard skips it when REPORTS_BUCKET is unbound (runBackfill walks R2).
  if (env.REPORTS_BUCKET) {
    ctx.waitUntil(
      runBackfill(env.DB, env.REPORTS_BUCKET, cfg).catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.warn(JSON.stringify({ event: 'r2_backfill_error', error: String(err) }));
      }),
    );
  }

  ctx.waitUntil(
    purgeTombstones(env.DB, cfg.tombstoneRetentionDays).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.warn(JSON.stringify({ event: 'r2_purge_error', error: String(err) }));
    }),
  );

  // E1 compensation consumer task will be inserted here by Plan E1.
  ctx.waitUntil(
    runCompensationConsumer(env.DB, env.REPORTS_BUCKET, cfg).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.warn(JSON.stringify({ event: 'r2_consumer_error', error: String(err) }));
    }),
  );
}
