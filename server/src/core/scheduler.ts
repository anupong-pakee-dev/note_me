import { type DB, type Row, nowIso } from '../db/index.ts';

export interface Job {
  name: string;
  /** Returns true when the job is due, given its last run time. */
  isDue: (lastRun: Date | null, now: Date) => boolean;
  run: () => Promise<string | void> | string | void;
}

export const every = (ms: number) => (last: Date | null, now: Date) => !last || now.getTime() - last.getTime() >= ms;

/** Due once a day at or after `hourUtc`. */
export const dailyAt = (hourUtc: number) => (last: Date | null, now: Date) => {
  const slot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc));
  if (now < slot) slot.setUTCDate(slot.getUTCDate() - 1);
  return !last || last < slot;
};

/** Small built-in scheduler; job runs are recorded in job_runs. */
export class Scheduler {
  private jobs = new Map<string, Job>();
  private timer: NodeJS.Timeout | undefined;
  private running = new Set<string>();
  private db: DB;
  private log: (msg: string, err?: unknown) => void;

  constructor(db: DB, log: (msg: string, err?: unknown) => void = () => {}) {
    this.db = db;
    this.log = log;
  }

  add(job: Job): void {
    this.jobs.set(job.name, job);
  }

  async lastRun(name: string): Promise<Row | undefined> {
    return await this.db.prepare('SELECT * FROM job_runs WHERE name = ?').get(name) as Row | undefined;
  }

  async runNow(name: string): Promise<void> {
    const job = this.jobs.get(name);
    if (!job || this.running.has(name)) return;
    this.running.add(name);
    let status = 'ok';
    let detail = '';
    try {
      detail = (await job.run()) ?? '';
    } catch (err) {
      status = 'error';
      detail = err instanceof Error ? err.message : String(err);
      this.log(`job ${name} failed`, err);
    } finally {
      this.running.delete(name);
    }
    await this.db
      .prepare(
        `INSERT INTO job_runs (name, last_run_at, last_status, detail) VALUES (?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET last_run_at = excluded.last_run_at, last_status = excluded.last_status, detail = excluded.detail`,
      )
      .run(name, nowIso(), status, detail);
  }

  async tick(now = new Date()): Promise<void> {
    for (const job of this.jobs.values()) {
      const row = await this.lastRun(job.name);
      const last = row ? new Date(String(row.last_run_at)) : null;
      if (job.isDue(last, now)) await this.runNow(job.name);
    }
  }

  /** Runs what is due every minute; where no process stays up (Vercel) tick() is called instead. */
  start(intervalMs = 60_000): void {
    this.stop();
    void this.tick();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
