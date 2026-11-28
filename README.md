# Kirana AI — Your Shop. Your AI Assistant.

A voice-first intelligent inventory & business assistant for small Indian kirana shops.

## Core Design
- **Single Main Home Screen** with 4 clear sections:
  1. **Scan Stock Bill** — Camera/upload bill reading with editable confirmation & duplicate protection.
  2. **Check Stock** — Simple status labels (*Buy Today*, *Buy Soon*, *Enough Stock*, *Not Selling*), multilingual search, Physical Stock Count, Manual Adjustments, Manual Sales, and Undo.
  3. **Ask Your AI** — Strictly read-only voice/text Q&A (read-only SQLite connection), Quick Answers (without Gemini), and Budget-based purchase recommendations.
  4. **Today's Sales** — Simple product-wise list, previous-day comparisons, completeness status, CSV import (`analytics_only` default or baseline-authorized `inventory_affecting`), and voice read-aloud.
- **Zero Graphs / Zero Jargon** in the shopkeeper interface.
- **4 Languages:** English (default), हिन्दी (`hi`), मराठी (`mr`), ગુજરાતી (`gu`).
- **Dual Isolated SQLite Databases:** `data/kirana.demo.db` (18 products, 60 synthetic days / 1,080 records) and `data/kirana.live.db` (default, your shop data).

## Startup Commands

```bash
npm run setup   # Install deps, run safe migrations, seed DEMO DB
npm run dev     # Start backend (127.0.0.1:3001) and frontend (127.0.0.1:5173)
npm run build   # Production build
npm test        # Run isolated backend tests and frontend typecheck
npm run backup  # WAL-safe SQLite backup
```

## Sales CSV Format
```csv
Date,Product,Quantity
2026-11-28,Wheat Flour,25
2026-11-28,Rice,18
```
Optional columns: `Unit`, `ExternalId`, `Amount`.

## Documentation
- [Setup Guide](docs/SETUP.md)
- [API Reference](docs/API.md)
- [Gemini AI & Offline Mode](docs/AI_MODELS.md)
- [Telegram Bot setup](docs/TELEGRAM.md)
- [Testing Guide](docs/TESTING.md)
- [Real Test Inputs Needed](docs/TEST_INPUTS_NEEDED.md)
