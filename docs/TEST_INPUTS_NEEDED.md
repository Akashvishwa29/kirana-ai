# Real AI Test Inputs Needed

Synthetic fixtures are used for automated unit and simulated integration tests and are clearly labeled. To verify real-world Gemini speech and bill recognition accuracy, please supply the following genuine inputs (place private samples in `samples/real/`, which is git-ignored):

1. Actual sales CSV sample (`Date, Product, Quantity`).
2. Printed English supplier bill (`.jpg` / `.png`).
3. Handwritten Hindi supplier bill.
4. Handwritten English supplier bill.
5. Marathi bill sample (when available).
6. Gujarati bill sample (when available).
7. English voice recording (`.webm` / `.m4a` / `.wav`).
8. Hindi voice recording.
9. Marathi voice recording.
10. Gujarati voice recording.
11. Hinglish voice recording.
12. `GEMINI_API_KEY` in `.env`.
13. Meta WhatsApp Cloud API credentials in `.env` after standalone website verification.
