# Telegram report setup

1. Create a Telegram bot with [@BotFather](https://t.me/BotFather).
2. Enter its token as `TELEGRAM_BOT_TOKEN` in the ignored local `backend/.env` file. The private chat allowlist is `TELEGRAM_CHAT_ID=5417275479`.
3. Open the bot in that private Telegram account and press **Start**, then run `npm run verify-env` from the project root. The check calls Telegram's `getMe` and `getChat` without printing the token.
4. Start or restart Kirana AI. Choose **Send report to Telegram** on the home screen, review the LIVE report and confirm. An accepted Telegram message ID is recorded in the existing report log.
5. In the bot chat, use `/report`, `/stock` or `/stock rice`, type an inventory question, send a voice note, or upload a bill photo. Bills with complete recognized purchase details show **Confirm** and **Cancel**. Check uncertain bill details in the website scanner.

Telegram uses long polling from the local backend. If an existing webhook or another poller is using the same bot, disconnect it before starting Kirana AI. The backend needs to stay running to receive messages.

`ENABLE_DAILY_REPORTS=false` is the default. After a successful live test and explicit approval, set it to `true` and restart the backend. The report uses the existing daily schedule, which defaults to 9:00 PM Asia/Kolkata.

[Telegram Bot API](https://core.telegram.org/bots/api)
