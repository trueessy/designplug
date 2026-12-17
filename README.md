# DesignPlug — full-stack starter

This bundle upgrades the visual prototype into a backend-ready storefront starter.

## Included
- `public/index.html`: responsive storefront with catalogue, search, category filters, cart and custom-request UI.
- `server/index.js`: Express API, Paystack transaction initialization, server-side verification, signed webhook validation and protected download-link endpoint.
- `supabase/schema.sql`: products/orders tables, row-level security and payment-status RPC.
- `.env.example`: required server environment variables.

## Run locally
1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and fill in your own values.
3. Create a Supabase project. Run `supabase/schema.sql` in its SQL editor.
4. Create a **private** Storage bucket named `digital-products`.
5. Upload each original, customer-downloadable file to that private bucket. Save its object path in `products.file_path`; use a separate public preview image URL in `preview_url`.
6. Install and start:
   ```bash
   npm install
   npm start
   ```
7. Open `http://localhost:3000`.

## Paystack setup
- Start with Paystack **test** keys (`sk_test_...`) and test transactions.
- In Paystack dashboard, set webhook URL to `https://YOUR_DOMAIN/api/paystack/webhook`.
- Set `APP_URL` to your deployed HTTPS origin.
- Use the same Paystack secret key for API requests and webhook HMAC verification.
- Switch to live keys only after your business/payment account is approved and you have tested the full purchase-to-download flow.

## Critical security notes
- Never place `SUPABASE_SERVICE_ROLE_KEY` or `PAYSTACK_SECRET_KEY` in frontend JavaScript, a public repository, or a browser app.
- Do not trust prices or payment-success claims from the browser. The server reloads product prices and verifies the transaction with Paystack.
- Keep the `digital-products` bucket private. Signed URLs expire after 10 minutes.
- The sample download-link endpoint checks email + reference but does not prove email ownership. Before a public launch, add email OTP/magic-link verification or authenticated customer accounts and rate limiting.
- The admin UI in the supplied HTML is still a local demo. Do not expose product write/admin APIs until you add real Supabase Auth, server-verified admin roles, audit logs and input validation.
- The custom design form is UI-only and does not yet persist submissions. Add a server endpoint, spam protection and private reference-file storage.
- Add privacy policy, terms, refund policy, design licence terms and real support details.

## Deployment
Deploy the Node app to a host that supports a persistent Node server (e.g. Render, Railway, Fly.io or a VPS). Configure the environment variables in the host dashboard, not in source code. Point your domain to the host and enable HTTPS. The app serves the frontend from `public/`.

## Important current limitation
The existing sample catalogue is still rendered from browser-side sample data. The `/api/products` endpoint is ready, but the storefront needs a small frontend data-loading/admin implementation to use the database catalogue end-to-end. The demo admin and customer-account modals are placeholders. Do not advertise the site as fully operational until these pieces and email verification are completed.
