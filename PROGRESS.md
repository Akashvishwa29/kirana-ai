# Kirana AI — Development Progress (V7)

## Current Phase
Live Gemini Verified & Cloudflare Webhook Tunnel Active — Ready for Meta Dashboard Verification & User-Authorized Live WhatsApp Message Testing

## Completed Functionality
- **Phase 0 — Audit & Backup:** Initialized Git checkpoint (`efb0979`), created WAL-safe integrity-verified backups of `kirana.demo.db` and `kirana.live.db` under `data/backups/`.
- **Phase 1 — Core Inventory & Database:** Safe Migration v2, strictly read-only SQLite connection (`dbManager.getReadOnlyDb()`), physical stock count, opening stock setup, manual sales, atomic transactions, idempotency, and compensating Undo.
- **Phase 2 — Single Main Home Screen (Strict No-Graph UI):** Removed all charts/graphs/Recharts; single home screen with Scan Stock Bill, Check Stock, Ask Your AI, Today's Sales, and Daily WhatsApp Report bar.
- **Phase 3 — Complete 4-Language Support:** `react-i18next` + `i18next` (`en` default, `hi`, `mr`, `gu`, 103 keys each, 0 missing keys), regional fonts, and dynamic 4-locale `SpeechSynthesis` detection.
- **Phase 4 — Sales Database Integration:** Duplicate-safe CSV import (`analytics_only` default or baseline-authorized `inventory_affecting` with delta updates) and persistent `daily_summaries`.
- **Phase 5 & 6 — Strictly Read-Only AI, Quick Answers & Budget BI:** Read-only SQLite queries, prompt-injection/mutation refusal, Quick Answers without Gemini, budget-constrained purchase recommendations, and HTTP 429 quota/error handling.
- **Phase 7 & 8 — WhatsApp Integration & Webhook Hardening:**
  - `backend/.env` configured with `WHATSAPP_PHONE_NUMBER_ID=1531065163412553`, `WHATSAPP_BUSINESS_ACCOUNT_ID=4623987747877392`, `WHATSAPP_API_VERSION=v25.0`, `WHATSAPP_RECIPIENT_NUMBER=918429587080`, `WHATSAPP_ALLOWED_SENDERS=918429587080`, `ENABLE_WHATSAPP=false`, `ENABLE_DAILY_REPORTS=false`, `DAILY_REPORT_TIME=21:00`, and locally generated 48-char `WHATSAPP_VERIFY_TOKEN`.
  - Webhook GET challenge verification, POST raw-body HMAC-SHA256 validation, delivery status callback tracking (`statuses` -> `message_logs`), authorized sender filtering, `webhook_events` deduplication, 15 MB media validation & temp deletion, and tunnel guard blocking non-localhost access to private `/api/*` routes.
  - Added `npm run verify-env` (`backend/src/scripts/verifyIntegrations.ts`) to test Gemini & Meta Graph API connectivity safely without exposing secrets.

## Test Results
- `npm run build`: Passed (`backend` `tsc` + `frontend` `tsc -b && vite build`).
- `npm test`: **32/32** backend tests across 6 suites passed + `frontend` `tsc --noEmit` passed.
- `npm run verify-env`: Confirmed Gemini API connectivity (`49` `generateContent` models) and Meta Graph API connectivity (`+1 555-177-1921`, `verified_name: Test Number`, `id: 1531065163412553`).
- **Live Gemini Multimodal Tests (using `gemini-3-flash-preview` with fallback to `gemini-3.5-flash-lite` / `gemini-3.5-flash`):**
  - Printed supplier bill extraction (`samples/synthetic/printed-bill.png`): extracted supplier, invoice number, total, and all 5 line items while safely flagging unit/catalog ambiguity for user confirmation.
  - Handwritten Hindi/English slip extraction (`samples/synthetic/handwritten-slip.png`): extracted total and all 4 items, resolved Devanagari names (`तूर दाल`, `अमूल दूध`, `टाटा चाय`), and flagged undefined pack/packet sizes for review.
  - Spoken Hindi purchase command (`samples/synthetic/hi-purchase.wav`): transcribed Devanagari and extracted `Wheat Flour` (`5 kg`) and `Sugar` (`2 kg`).
  - Voice & text strictly read-only assistant (`hi-question.wav`, `en-question.wav`, EN/HI/MR/GU text, ₹5,000 Hinglish budget query, and mutation/SQL refusal): all answered from read-only SQLite data or refused mutations cleanly.
- **Cloudflare Tunnel & Webhook Verification:**
  - `cloudflared` tunnel active (`https://alpha-rebel-knowing-troy.trycloudflare.com/webhooks/whatsapp`), GET verification returned `200` on matching `WHATSAPP_VERIFY_TOKEN` and `403` on mismatched token, and private `/api/*` routes returned `403` through the tunnel.
  - `ENABLE_DAILY_REPORTS=false` remains disabled pending live WhatsApp verification and explicit user approval.

## Remaining User Actions
- Configure the Webhook Callback URL (`https://alpha-rebel-knowing-troy.trycloudflare.com/webhooks/whatsapp`) and Verify Token (from `backend/.env`) in the Meta App Dashboard and subscribe to `messages`.
- Authorize live outgoing & incoming WhatsApp message testing with `+918429587080`, then explicitly approve before setting `ENABLE_DAILY_REPORTS=true`.

## Codex takeover audit — 28 November 2026

Recovery checkpoint: `data/backups/codex-takeover-20261128-185338/` contains HOME-independent working-tree and index patches, an untracked-file archive, and separate SQLite online backups. Both backups passed `PRAGMA integrity_check`. The pre-existing Git HEAD was `efb0979`; pre-existing local changes were preserved. Both databases have migrations 1–3. DEMO has 18 products and 1,080 sales rows. LIVE has one shop, no products or sales rows, and one manual report with a Meta message ID marked SENT by legacy application code. The LIVE copy had no webhook events or delivery evidence for that report.

The existing V7 source and project documentation were inventoried. Some older setup/demo documents still describe removed pages. The repository has no separate V7 implementation plan. Stack confirmed: React, TypeScript, Vite, Tailwind 4, i18next, Express, better-sqlite3, Gemini REST, Meta Cloud API, Cloudflare Tunnel, and node-cron.

| Area | Takeover classification | Evidence |
| --- | --- | --- |
| Local frontend/backend | Verified working | Existing listeners returned HTTP 200; backend was in DEMO. |
| SQLite backup, migrations, mode separation | Verified working | SQLite online backups and regression suite; LIVE and DEMO data independently counted. |
| Product editing, opening stock, correction, count, transaction history, undo | Implemented but unverified | Backend and home-screen workflows exist; suite covers core operations, not every UI path. |
| Manual sales and CSV | Partially implemented | Existing manual operation, import, coverage and template; historical presentation needs verification. |
| Gemini credentials and configured model | Verified working | Live model-list HTTP request succeeded and included the configured model. |
| Bill OCR, corrections and voice | Implemented but unverified | Existing scanner and recorder; handover's prior live tests used synthetic media. Genuine samples still needed. |
| Read-only assistant, Quick Answers, forecast and budget | Verified working | Isolated tests for read-only SQLite, deterministic queries, fixture forecast and budget cap. Real predictive accuracy remains unmeasured. |
| Manual WhatsApp report | Broken | Legacy send records API acceptance as SENT, automatic delivery can submit free-form text without evidence of a window, and retry does not isolate concurrent or ambiguous outcomes. |
| Meta Graph API v25.0 | Verified working | Phone, account, phone membership, templates and subscribed-apps GET requests succeeded. Account has a Meta Test Number; report templates absent. |
| Public webhook and inbound WhatsApp | Partially implemented | Existing tunnel answered; challenge/signature code exists. WABA reports one app subscription; callback/real status, text, voice and photo events need evidence. |
| Scheduled reports | Partially implemented | Existing opt-in flag is off. Delivery path needs template/window rules and verified deduplication. |
| Four languages and responsive home | Partially implemented | i18next dictionaries and responsive layout exist; several modal strings remain hardcoded. |
| Security and secret handling | Partially implemented | Git ignores backend/.env; parameterized SQLite and signature tests passed. Public route boundary, media and delivery handling need tightening. |
| Actual authorized delivery / genuine inputs | Blocked by external configuration | Need a recipient-opened window or an approved report template, explicit send consent, webhook callback verification, and genuine samples. |

Baseline regression suite: 33/33 backend tests and frontend typecheck passed. Some test paths loaded local integration credentials, so subsequent tests must explicitly isolate provider calls.

## Codex implementation and verification

### WhatsApp root cause and current state

- Meta Graph v25.0 returned HTTP 200 for the configured phone and account. The phone is Meta's Test Number. The configured access token and App Secret were verified together using Meta's app-secret proof. They authenticate as **Kirana Assistant**, app ID ending **3814**.
- The account has one subscribed app and it is a different app. Reading **Kirana Assistant** subscriptions returned HTTP 200 with no WhatsApp callback and no `messages` field. This explains why the local app had no signed receipt or customer-service window. The earlier report's Meta ID proves API acceptance only. Its provider-side delivery result is unknowable from existing evidence.
- Meta returned no approved report template for `en`, `hi`, `mr`, or `gu`. The migration reclassified the old application-written SENT state as ACCEPTED. The manual workflow locks the report preview and route, records acceptance and genuine callbacks separately, and blocks retries after ambiguous outcomes.
- User authorized one actual report test. It has not been submitted because there is no verified inbound window and no approved report template. Dashboard action is pending. Daily sending stays disabled.
- The existing Cloudflare process was reused. The public webhook responded without credentials and rejected the incomplete challenge with HTTP 403. Public health and product routes returned 403. Automatic approval review blocked sending the Verify Token to the unverified public endpoint. Local matched and mismatched challenge tests passed. Verification with Meta itself must be done through the Dashboard.
- Documented actual URL, test number, Dashboard callback verification, account subscription, message field, template approval and restart steps in [WhatsApp guide](docs/WHATSAPP.md).

### Application and test evidence

| Acceptance area | Classification | Evidence |
| --- | --- | --- |
| Frontend and backend startup | Verified working | Existing localhost listeners reused. Browser loaded the LIVE page and the report dialog. Production build passed. |
| LIVE isolation, migrations, restart | Verified working | Independent files with SQLite integrity checks. Isolated HTTP test reopened the backend and recovered inventory and sales. Product aliases verified through search. Genuine LIVE reports had no product or sales data. |
| Create/edit products, opening stock and units | Verified working for exercised paths | Isolated HTTP product creation and per-product opening confirmation using four configured boxes. Build and regression covered product units, aliases and manual baseline. Full product-edit browser walkthrough pending. |
| Supplier purchase and bill review | Verified working with synthetic documents | Real Gemini extracted 5 printed and 4 handwritten lines. Isolated real-Gemini test corrected an extracted quantity, committed stock, and rejected the same file. Bill date, rate, line total and document total are editable. Genuine printed, handwritten and regional bills are pending. |
| Physical count, manual adjustment, transaction history, undo | Verified working in isolated regression | Exact counts, atomic mutations, negative-stock rollback, sales reversal, idempotency and history oracles. Full browser walkthrough pending. |
| Manual sales and CSV | Verified working in isolated regression | Manual sale recorded ₹120.00 from the configured actual-price field, undo removed the sale, analytics import preserved stock and rejected duplicates. Date history and CSV template built. Genuine CSV and LIVE source configuration pending. |
| AI text, Quick Answers and grounding | Verified working | Four languages pass offline Quick Answer tests; isolated HTTP answer returned 8 kg exactly from SQLite. Read-only SQLite and mutation rejection tested. |
| Audio | Partially verified | Real Gemini classified the synthetic Hindi WAV as STOCK_CHECK and returned a deterministic result. Actual microphone speech, regional voice samples and device voice playback await hands-on verification. |
| Forecast and budget | Verified working for deterministic inputs | Mandatory output 6 units/day, 2 days remaining, 5-day horizon, 30 expected, 18 raw and 20 rounded, Critical. Budget excludes missing prices and respects the cap. No predictive accuracy claim for LIVE without reliable history. |
| Four languages and responsive layout | Partially verified | Browser switched settings EN/MR/GU/HI and restored the existing Hindi preference. AI occupied the left and sales the right at laptop width. At the browser's effective 520 px mobile width sales came below AI with no horizontal overflow. Static dictionary keys match; remaining strings and native-language quality still need review. |
| Manual WhatsApp preview and status handling | Verified working locally | LIVE snapshot preview, accepted vs delivered, signed status, late-event ordering, unsafe retry protection. Actual delivery blocked by Meta setup. |
| WhatsApp inbound text, voice and bills | Partially implemented / blocked externally | Scoped signature, sender authorization, persistent event jobs, bounded media retrieval, read-only conversation and bill-token confirmation implemented. Mocked signed text ran; actual Meta text, voice and photo delivery awaits callback setup and test inputs. |
| Scheduled reports | Verified working in isolated tests | Concurrent triggers produced one Meta stub submission for the business day. The flag is still off. Actual scheduled send awaits explicit approval after real delivery. |
| Secret handling | Verified for local changes | Credentials remained in ignored backend/.env. Runtime output masks the recipient and excludes secrets. Public business routes blocked. |
| Genuine data and input requirements | Blocked by user inputs | Need a genuine sales CSV, supplier bill samples and regional voice notes. No real POS source was supplied. |

A first Gemini smoke request created one temporary synthetic preview in genuine LIVE. The preview was removed by its exact synthetic SHA-256. No product, transaction, or sales fixture was written. All later Gemini tests used disposable SQLite databases.

See [setup and LIVE operations](docs/SETUP.md), [API reference](docs/API.md), and [WhatsApp setup](docs/WHATSAPP.md).

## Authorized WhatsApp test follow-up

The recipient confirmed sending “Hi” from the configured phone. The replacement token was verified for the Meta Test Number. A single Hindi LIVE report was submitted using Meta's recipient-initiated test flow. Meta accepted the request and the message ID was saved in the LIVE report and message logs. Meta still showed no WhatsApp callback on Kirana Assistant, so delivery is awaiting recipient confirmation or signed delivery evidence. Scheduled reports remain disabled.

Meta verified the Dashboard callback and active messages field for Kirana Assistant. After explicit user approval, the app was subscribed to the verified test-only WhatsApp Business Account. A read-back confirmed the new subscription and the prior subscriptions. End-to-end webhook delivery still needs a fresh inbound message from the test recipient.

A new inbound greeting arrived and Kirana AI opened the verified customer-service window. The user explicitly authorized one resend. Meta returned a message ID and then sent a signed FAILED webhook with code `131031` for that exact message. Meta Health Status returned `BLOCKED` for the WhatsApp and Business accounts. It lists business verification incomplete (`141010`), missing business profile information (legal name, country, website), and a payment-method error for business-initiated conversations (`141006`). The WhatsApp callback and reporting pipeline handled the actual failure. Account remediation requires action in Meta Business Suite. No payment or further sends were attempted.

## Telegram replacement

Telegram replaced the active WhatsApp UI, webhook and scheduled-send adapter. Reports and the existing 9 PM IST scheduler use LIVE data for the configured private Telegram chat. The existing SQLite message/confirmation tables support deduplication and bill confirmation. Focused tests covered authorization, report preview and submission, private routing, duplicate prevention, voice and bill confirmation with stubbed providers. Live verification awaits the bot token in the ignored backend environment file. Scheduled delivery stays disabled pending approval.

Telegram live setup follow-up. The token was saved to the ignored environment file. Telegram verified the bot identity and configured private chat and reported no webhook. The running app sent one LIVE test report and recorded Telegram's returned message ID. Automated reports remain disabled. Incoming polling verification is awaiting a real bot command from the authorized chat.

## Supabase cutover

The running backend now uses Supabase as the authoritative source for inventory and sales. Existing queries use an in-memory SQLite projection, and the on-disk LIVE SQLite file is opened read-only for the existing shop preferences. The installed receipt RPC owns purchases, sales, and their deduplication. The running API returned the 20 existing products. An isolated app loaded all 200 historical sales and exercised the AI and Telegram read paths. Successful mutations were simulated locally. Live rejection tests compare both existing tables before and after. Product editing, imports, adjustments, undo, and live transaction history are not ported. New local preferences and chat/report bookkeeping in the projection are ephemeral across restarts.
