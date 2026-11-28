# Kirana AI setup

The app runs locally on Apple Silicon macOS with Node 24 and npm. The existing installation already has credentials in `backend/.env`. On a new installation, copy `backend/.env.example` to `backend/.env` and configure the integrations you intend to use.

Run these commands from the repository root.

```bash
npm run setup
npm run dev
```

Open [Kirana AI](http://127.0.0.1:5173). The localhost backend listens on port 3001. Restart by stopping the running development command with Control-C and rerunning `npm run dev`. If the existing listeners are healthy, reuse them. Use `npm run backup` to create consistent database backups and `npm test` to run isolated automated tests.

## Operate LIVE

- LIVE is the default. Confirm the mode badge, then open **Check Stock → Add Product** and enter the shop's own products, units and prices.
- Enter an opening quantity when creating a product. To verify a baseline for stock-deducting imports, use **Settings → Opening Stock Setup** before recording activity for that product. Use physical stock count or a manual adjustment for later corrections.
- Scan a supplier bill and review the product mapping, quantities, units and prices. Confirm the purchase to add stock. Use Check Stock to record sales and open transaction history for eligible undo operations.
- Open the sales panel to download the CSV template or view a business date. The default import records sales for analysis. Stock-deducting imports require a verified opening-stock baseline per product, a configured authoritative source, and explicit confirmation. Use consistent source names and external line IDs when correcting an import.
- DEMO has isolated sample records. Switch in Settings. LIVE and DEMO SQLite files are under `data/`; keep both files and their backups private.

For bot setup and report testing, see [Telegram setup](TELEGRAM.md). Daily Telegram delivery starts disabled.
