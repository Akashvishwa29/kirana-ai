# Testing Guide

## Automated Test Suite
Run all unit and simulated integration tests plus frontend TypeScript verification:
```bash
npm test
```

### Suite Breakdown
1. **Unit Tests (`backend/src/tests/normalization.test.ts`, `forecasting.test.ts`, `transactions.test.ts`, `backup.test.ts`):**
   - Devanagari numerals, Hindi fractions, unit conversion, ambiguous generic products (`"दाल"`), container rejection.
   - Multi-product purchase/sale, negative stock prevention, atomic rollback, idempotency replay & conflict, duplicate invoices, SHA-256 document hash, undo/double-reversal prevention, sales history date correction, Demo/Live isolation, stale cross-mode token rejection.
   - **Mandatory Section 24 Forecast Test**, dead-stock detection, insufficient coverage handling, festival multiplier applied once across mixed horizons, rolling-origin backtesting without leakage, working capital partial completeness.
   - WAL-safe SQLite backup & cross-mode restore prevention.
2. **Simulated Integration Tests (`backend/src/tests/integration.test.ts`):**
   - Express REST endpoints (`/api/dashboard`, `/api/command/text`, `/api/transactions/commit`).
   - Meta webhook HMAC-SHA256 signature verification & unauthorized rejection.
   - WhatsApp simulator conversation flow, external message ID deduplication, expired & repeated confirmations.
   - AI unavailability (503) graceful handling without inventory corruption.
3. **Real AI & Live WhatsApp Integration Tests:**
   - Require `GEMINI_API_KEY` and Meta WhatsApp Cloud API credentials + genuine shopkeeper voice/bill inputs listed in [TEST_INPUTS_NEEDED.md](TEST_INPUTS_NEEDED.md).
