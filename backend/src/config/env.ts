import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');
const backendEnvPath = path.join(rootDir, 'backend', '.env');
const rootEnvPath = path.join(rootDir, '.env');

// Authoritative backend/.env first, then optional root .env fallback (never overriding)
if (fs.existsSync(backendEnvPath)) {
  dotenv.config({ path: backendEnvPath });
}
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

export type AppMode = 'DEMO' | 'LIVE';
export type SupportedLang = 'en' | 'hi' | 'mr' | 'gu';
export type SalesImportMode = 'analytics_only' | 'inventory_affecting';

export function isPlaceholderOrEmpty(value?: string): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return /^(?:YOUR_|REPLACE_|ENTER_|PLACEHOLDER|<.*>)/i.test(trimmed);
}

function cleanSecret(value?: string): string {
  return isPlaceholderOrEmpty(value) ? '' : value!.trim();
}

export function timeToCron(timeStr: string): string {
  const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '0 21 * * *';
  const hh = Math.min(23, Math.max(0, Number(m[1])));
  const mm = Math.min(59, Math.max(0, Number(m[2])));
  return `${mm} ${hh} * * *`;
}

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_MODE: z.enum(['DEMO', 'LIVE']).default('LIVE'),
  DEFAULT_LANGUAGE: z.enum(['en', 'hi', 'mr', 'gu']).default('en'),
  TIMEZONE: z.string().min(1).default('Asia/Kolkata'),
  DEMO_DB_PATH: z.string().default('./data/kirana.demo.db'),
  LIVE_DB_PATH: z.string().default('./data/kirana.live.db'),
  BACKUP_DIR: z.string().default('./data/backups'),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  GEMINI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  MAX_AUDIO_SECONDS: z.coerce.number().int().min(5).max(300).default(60),
  SALES_SOURCE: z.string().default('local'),
  SALES_IMPORT_MODE: z.enum(['analytics_only', 'inventory_affecting']).default('analytics_only'),
  WHATSAPP_DATABASE_MODE: z.enum(['DEMO', 'LIVE']).default('LIVE'),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v25.0'),
  DAILY_REPORT_TIME: z.string().regex(/^\d{1,2}:\d{2}$/).default('21:00'),
});

const validatedEnv = EnvSchema.parse({
  NODE_ENV: process.env.NODE_ENV || 'development',
  HOST: process.env.HOST || process.env.BIND_HOST || '127.0.0.1',
  PORT: process.env.PORT || 3001,
  APP_MODE: process.env.APP_MODE || 'LIVE',
  DEFAULT_LANGUAGE: process.env.DEFAULT_LANGUAGE || 'en',
  TIMEZONE: process.env.TIMEZONE || 'Asia/Kolkata',
  DEMO_DB_PATH: process.env.DEMO_DB_PATH || process.env.DEMO_DATABASE_PATH || './data/kirana.demo.db',
  LIVE_DB_PATH: process.env.LIVE_DB_PATH || process.env.LIVE_DATABASE_PATH || './data/kirana.live.db',
  BACKUP_DIR: process.env.BACKUP_DIR || './data/backups',
  GEMINI_TIMEOUT_MS: process.env.GEMINI_TIMEOUT_MS || process.env.AI_TIMEOUT_MS || 30000,
  GEMINI_MAX_RETRIES: process.env.GEMINI_MAX_RETRIES || process.env.AI_MAX_RETRIES || 2,
  MAX_AUDIO_SECONDS: process.env.MAX_AUDIO_SECONDS || 60,
  SALES_SOURCE: process.env.SALES_SOURCE || 'local',
  SALES_IMPORT_MODE: process.env.SALES_IMPORT_MODE === 'inventory_affecting' ? 'inventory_affecting' : 'analytics_only',
  WHATSAPP_DATABASE_MODE: process.env.WHATSAPP_DATABASE_MODE === 'DEMO' ? 'DEMO' : 'LIVE',
  WHATSAPP_API_VERSION: process.env.WHATSAPP_API_VERSION || process.env.META_GRAPH_API_VERSION || 'v25.0',
  DAILY_REPORT_TIME: process.env.DAILY_REPORT_TIME || '21:00',
});

export const config = {
  rootDir,
  useSupabase: process.env.KIRANA_USE_SUPABASE === 'true',
  backendEnvPath,
  nodeEnv: validatedEnv.NODE_ENV,
  port: validatedEnv.PORT,
  bindHost: validatedEnv.HOST,
  initialAppMode: (process.env.KIRANA_USE_SUPABASE === 'true' ? 'LIVE' : validatedEnv.APP_MODE) as AppMode,
  defaultLanguage: validatedEnv.DEFAULT_LANGUAGE as SupportedLang,
  timezone: validatedEnv.TIMEZONE,
  demoDbPath: path.resolve(rootDir, validatedEnv.DEMO_DB_PATH),
  liveDbPath: path.resolve(rootDir, validatedEnv.LIVE_DB_PATH),
  backupDir: path.resolve(rootDir, validatedEnv.BACKUP_DIR),
  uploadDir: path.resolve(rootDir, './uploads/tmp'),
  geminiApiKey: cleanSecret(process.env.GEMINI_API_KEY),
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3-flash-preview',
  geminiAudioModel: process.env.GEMINI_AUDIO_MODEL || process.env.GEMINI_MODEL || 'gemini-3-flash-preview',
  geminiVisionModel: process.env.GEMINI_VISION_MODEL || process.env.GEMINI_MODEL || 'gemini-3-flash-preview',
  aiTimeoutMs: validatedEnv.GEMINI_TIMEOUT_MS,
  aiMaxRetries: validatedEnv.GEMINI_MAX_RETRIES,
  maxAudioSeconds: validatedEnv.MAX_AUDIO_SECONDS,
  salesSource: validatedEnv.SALES_SOURCE,
  salesImportMode: validatedEnv.SALES_IMPORT_MODE as SalesImportMode,
  enableScheduler: (process.env.ENABLE_DAILY_REPORTS ?? process.env.ENABLE_SCHEDULER) === 'true',
  dailyReportTime: validatedEnv.DAILY_REPORT_TIME,
  dailyReportCron: process.env.DAILY_REPORT_CRON || timeToCron(validatedEnv.DAILY_REPORT_TIME),
  telegramBotToken: cleanSecret(process.env.TELEGRAM_BOT_TOKEN),
  telegramChatId: (process.env.TELEGRAM_CHAT_ID || '5417275479').trim(),
  enableWhatsapp: false,
  whatsappAccessToken: cleanSecret(process.env.WHATSAPP_ACCESS_TOKEN),
  whatsappPhoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
  whatsappBusinessAccountId: (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim(),
  whatsappVerifyToken: cleanSecret(process.env.WHATSAPP_VERIFY_TOKEN),
  whatsappTestRecipient: cleanSecret(process.env.WHATSAPP_RECIPIENT_NUMBER || process.env.WHATSAPP_TEST_RECIPIENT),
  whatsappAllowedSenders: (process.env.WHATSAPP_ALLOWED_SENDERS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !isPlaceholderOrEmpty(s)),
  whatsappDatabaseMode: validatedEnv.WHATSAPP_DATABASE_MODE as AppMode,
  metaAppSecret: cleanSecret(process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET),
  metaGraphApiVersion: validatedEnv.WHATSAPP_API_VERSION,
  whatsappTemplates: {
    en: process.env.WHATSAPP_TEMPLATE_EN || 'kirana_daily_report_en',
    hi: process.env.WHATSAPP_TEMPLATE_HI || 'kirana_daily_report_hi',
    mr: process.env.WHATSAPP_TEMPLATE_MR || 'kirana_daily_report_mr',
    gu: process.env.WHATSAPP_TEMPLATE_GU || 'kirana_daily_report_gu',
  },
  allowedOrigins: [
    'http://127.0.0.1:5173',
    'http://localhost:5173',
    'http://127.0.0.1:3001',
    'http://localhost:3001',
  ],
};
