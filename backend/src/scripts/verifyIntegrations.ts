import { config } from '../config/env.js';
import { listAvailableGeminiModels, isGeminiConfigured } from '../ai/geminiService.js';
import { verifyTelegramConnection } from '../telegram/telegramBot.js';

async function main() {
  console.log('Configuration:', {
    file: config.backendEnvPath,
    mode: config.initialAppMode,
    timezone: config.timezone,
    dailyReports: config.enableScheduler,
  });

  if (isGeminiConfigured()) {
    const result = await listAvailableGeminiModels();
    const configured = [...new Set([config.geminiModel, config.geminiAudioModel, config.geminiVisionModel])];
    console.log('Gemini:', {
      modelListAvailable: !result.error,
      models: result.models.length,
      configuredModels: configured.map((name) => ({
        name, available: result.models.includes(name),
      })),
    });
  } else {
    console.log('Gemini: key missing or empty.');
  }

  const telegram = await verifyTelegramConnection();
  console.log('Telegram:', telegram);
  if (!telegram.chat_verified) process.exitCode = 1;
}

main().catch(() => {
  console.error('Integration verification could not complete. Check connectivity or run again.');
  process.exitCode = 1;
});
