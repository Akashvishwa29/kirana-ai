# REST API Reference (V7)

All responses include `mode` (`"DEMO"` | `"LIVE"`) and `X-Kirana-Mode` header.

- `GET /api/health` — Server status, active DB mode, logical date, Gemini/Telegram configuration flags.
- `GET /api/products?search=&status=&archived=` — Multilingual product search, stock, simple status, and recommendations.
- `POST /api/products`, `PATCH /api/products/:id`, `POST /api/products/:id/aliases` — Product & alias management.
- `POST /api/inventory/physical-count` — Compare actual shelf count vs recorded stock and apply confirmed `ADJUSTMENT`.
- `POST /api/inventory/opening-stock` — Set opening stock & baseline date.
- `POST /api/ai/extract/image`, `POST /api/ai/extract/voice`, `POST /api/command/text` — Bill/command extraction with preview token.
- `POST /api/transactions/commit` & `POST /api/transactions/:id/reverse` — Atomic inventory mutations & compensating Undo reversals.
- `GET /api/sales/today?date=YYYY-MM-DD&lang=en|hi|mr|gu` — Today's product-wise sales, compatible-unit top sellers, yesterday comparison, data completeness,, recorded revenue, and insights.
- `POST /api/sales/import-csv` & `GET /api/sales/imports` — Duplicate-safe CSV sales import (`analytics_only` default or baseline-authorized `inventory_affecting`).
- `POST /api/sales/close-day` — Mark business day coverage `COMPLETE`.
- `POST /api/assistant/ask` — Strictly read-only AI voice/text Q&A (uses read-only SQLite connection).
- `POST /api/assistant/quick-answer` — Predefined read-only Quick Answers (`TODAY_SALES`, `BEST_SELLERS`, `WHAT_TO_BUY`, `LOW_STOCK`, `WEEKLY_SALES`) without Gemini.
- `POST /api/assistant/budget` — Budget-constrained purchase planner (`budget_inr`).
- `GET /api/reports/daily?generate=true&lang=en|hi|mr|gu` — Daily report generation & logs.
- `GET /api/settings`, `PATCH /api/settings`, `POST /api/mode`, `POST /api/backup`, `GET /api/backups`, `POST /api/restore`, `POST /api/demo/reset`.

- `GET /api/telegram/report-preview?lang=en` returns the LIVE report, private-chat verification, and the exact message and preview hash.
- `POST /api/telegram/send-report` accepts `lang`, `confirm: true`, and the corresponding `preview_hash`.
- `POST /api/inventory/opening-stock` takes `confirm: true`, a baseline date and product quantities. For established LIVE stock, use a physical count or adjustment.
- Product create/update accepts `unit_conversions`. Keys are lowercase unit names and values are quantities in the product's base units. For example, `{"box": 12}` means one box contains 12 pieces for a piece-based product.
