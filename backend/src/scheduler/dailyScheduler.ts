import cron, { ScheduledTask } from 'node-cron';
import { config } from '../config/env.js';
import { dbManager } from '../database/db.js';
import { getShopSettingsMap } from '../forecasting/forecastEngine.js';
import { sendTelegramReport } from '../telegram/telegramReports.js';
import { telegramConfigured } from '../telegram/telegramBot.js';

let activeTask: ScheduledTask | null = null;

export async function runScheduledReportJob(): Promise<void> {
  if (!config.enableScheduler || !telegramConfigured()) return;
  await dbManager.withAsyncJobLock(() =>
    sendTelegramReport({ scheduled: true })
  );
}

export function startDailyScheduler(): void {
  if (!config.enableScheduler) return;
  const db = dbManager.getDb('LIVE');
  const settings = getShopSettingsMap(db, 1);
  const expr = settings.daily_report_cron || config.dailyReportCron;
  rescheduleDailyReport(expr);
}

export function rescheduleDailyReport(cronExpr: string): void {
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }
  if (!config.enableScheduler) return;
  if (!cron.validate(cronExpr)) return;

  activeTask = cron.schedule(
    cronExpr,
    () => {
      runScheduledReportJob().catch((err) => {
        console.error('Scheduled daily report could not run');
      });
    },
    { timezone: config.timezone }
  );
}

export function stopDailyScheduler(): void {
  if (activeTask) {
    activeTask.stop();
    activeTask = null;
  }
}
