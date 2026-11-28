# Gemini AI Models & Offline Mode

## Configuration
Model names are configurable via `.env`:
- `GEMINI_API_KEY`: Google Gemini API key (kept strictly server-side).
- `GEMINI_MODEL` (default `gemini-2.5-flash`): Text command parsing and verified daily report summaries.
- `GEMINI_AUDIO_MODEL` (default `gemini-2.5-flash`): Audio transcription and structured item extraction.
- `GEMINI_VISION_MODEL` (default `gemini-2.5-flash`): Handwritten and printed bill image extraction.

Use `GET /api/ai/models` (when `GEMINI_API_KEY` is configured) to inspect models currently available on your API account.

## Safety & Determinism
- Gemini outputs are strictly validated with Zod (`GeminiExtractionSchema`).
- Product resolution, unit conversion to integer base units, duplicate detection, stock updates, and demand forecasting are executed 100% deterministically by backend TypeScript services.
- Uploaded bill text/images are framed as untrusted data so embedded instructions are ignored.
- Report explanations validate every numeric claim against deterministic source values and fall back to templates on any mismatch.

## Offline Mode
Without `GEMINI_API_KEY`:
- Text commands work via the local deterministic parser (`LOCAL_DETERMINISTIC`), supporting Hindi, Hinglish, English, Devanagari numerals, fractional expressions, and queries.
- Live voice audio and bill image scanning return HTTP 503 clearly without fabricating transcriptions or OCR results.
