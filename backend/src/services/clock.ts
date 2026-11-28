import type Database from 'better-sqlite3';
import { AppMode, config } from '../config/env.js';

export const DEFAULT_DEMO_DATE = '2026-11-05';

export function getRealIndiaDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function getLogicalDate(db: Database.Database, mode: AppMode, shopId = 1): string {
  if (mode === 'LIVE') {
    return getRealIndiaDate();
  }
  const row = db
    .prepare("SELECT value FROM settings WHERE shop_id = ? AND key = 'simulated_date'")
    .get(shopId) as { value: string } | undefined;
  return row?.value || DEFAULT_DEMO_DATE;
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function getCompletedDaysBefore(logicalToday: string, count: number): string[] {
  const days: string[] = [];
  for (let i = count; i >= 1; i--) {
    days.push(addDays(logicalToday, -i));
  }
  return days;
}

export function getDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun, 6=Sat
}

export function isWeekend(dateStr: string): boolean {
  const dow = getDayOfWeek(dateStr);
  return dow === 0 || dow === 6;
}

export function isValidIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
