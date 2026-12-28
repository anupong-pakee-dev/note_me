import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../../core/errors.ts';
import type { AppContext } from '../../context.ts';

/** Called once a day by Vercel Cron (vercel.json), which sends CRON_SECRET; no browser session. */
export const CRON_PATH = '/cron';

const digest = (s: string) => crypto.createHash('sha256').update(s).digest();

export function cronRoutes(app: FastifyInstance, ctx: AppContext, secret: string): void {
  app.get(CRON_PATH, async (req) => {
    if (!crypto.timingSafeEqual(digest(String(req.headers.authorization ?? '')), digest(`Bearer ${secret}`))) throw new AppError(401, 'AUTH_REQUIRED');
    await ctx.scheduler.tick();
    return { ok: true };
  });
}
