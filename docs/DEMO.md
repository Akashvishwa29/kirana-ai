# Demo Script (Hackathon Walkthrough)

1. Open `http://127.0.0.1:5173` and click **Open Dashboard** (`/dashboard`). Verify the **DEMO MODE** banner and simulated date `2026-11-05`.
2. Show the 5 summary cards, Inventory Health chart, 14-day sales trend, and Working Capital Insights (noting 16/18 price completeness).
3. Open **Inventory** (`/inventory`) and show Hindi/English search (e.g. `आटा`, `Chawal`, `Incense Sticks` dead stock).
4. Open **AI Assistant** (`/assistant`), select **Add Stock**, and either:
   - Record a real Hindi voice command (when `GEMINI_API_KEY` is configured), OR
   - Enter/click sample text: `"आज पांच किलो आटा, दस किलो चावल और तीन किलो अरहर दाल आई है।"`
5. Inspect the editable confirmation table, click **Confirm & Update Stock**, and hear optional `SpeechSynthesis` confirmation if Hindi/English voice is available.
6. Switch to **Photo / Bill** tab to scan a handwritten supplier slip (with `GEMINI_API_KEY`), confirm, and re-upload the exact same image to demonstrate SHA-256 duplicate protection.
7. Switch to **Record Sale**, enter `"डेढ़ किलो बेसन बेच दिया।"`, confirm, and verify stock & sales history updates.
8. Open **Demand Forecast** (`/forecast`), compare **Normal (1.0x)** vs **Festival Scenario (1.5x)**, view backtesting metrics (with synthetic disclaimer), and generate/copy/share the WhatsApp-ready supplier reorder list.
9. Click **Undo** on a recent transaction on Dashboard or **Transactions** (`/transactions`) to demonstrate compensating reversal and sales-history correction.
10. Open **WhatsApp** (`/whatsapp`) to test the clearly labeled **WhatsApp Simulator** (`"आज पांच किलो आटा आया है"` -> `"हाँ"`, or `"report"`).
11. Restart the backend server and refresh the browser to confirm SQLite WAL persistence.
