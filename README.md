# Aviator Signal Analyzer Pro — Telegram Integration

Zero-modification, backend-secured Telegram Bot API integration for Netlify (`https://astounding-boba-26b297.netlify.app`).

## Project Structure

- `public/index.html` — Exact original website markup, styles, and JavaScript (only adds `<script src="/telegram-bridge.js" defer></script>` before `</body>`).
- `public/telegram-bridge.js` — Non-intrusive client hook that:
  - Listens only to real clicks on `#analyzeBtn` (skips the automatic `DOMContentLoaded` startup run).
  - Cancels pending sends if `Reset` is clicked before completion.
  - Waits until generation succeeds (`disabled` transitions `true → false` and result placeholders are replaced).
  - Deduplicates repeat results via `sessionStorage` + in-flight guards.
  - Retries once on transient network/5xx errors using the same `idempotencyKey`.
  - Confirms delivery via console logs, custom DOM events (`telegram:sent`, `telegram:duplicate`, `telegram:error`), and a brief auto-fading bottom-right toast (`SHOW_TOAST = true`).
- `netlify/functions/send-telegram.js` — Zero-dependency Netlify Function backend that:
  - Keeps `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHANNEL_ID` exclusively on the server (`process.env`).
  - Validates payloads, rejects incomplete/placeholder states, and checks same-origin requests.
  - Escapes HTML safely and preserves exact original result formatting with aligned `<pre>` timetable columns and generation timestamp.
  - Blocks duplicate messages using both `idempotencyKey` and SHA-256 content fingerprints, plus concurrent in-flight coalescing.
  - Retries transient `429` / `5xx` / timeout failures and redacts bot tokens from all errors.
- `netlify.toml` — Netlify build & functions config.
- `tests/integration.test.js` — Automated Node test suite (`npm test`).

## Security First

Because a bot token was shared in chat, **revoke and regenerate it in `@BotFather`** (`/mybots` → select bot → `API Token` → `Revoke current token`) before going live. Never put the token in HTML, JS, or Git.

## Setup & Deploy to Netlify

1. **Add your bot to your Telegram channel**:
   - Open your Telegram channel → **Administrators** → **Add Admin**.
   - Add your bot and grant **Post Messages** permission.
   - Note your channel ID:
     - Public channel: `@your_channel_username`
     - Private channel: numeric ID starting with `-100` (e.g. `-1001234567890`).

2. **Set Environment Variables in Netlify**:
   Go to **Netlify Dashboard → Your Site → Site configuration → Environment variables** and add:
   - `TELEGRAM_BOT_TOKEN` = your (rotated) BotFather token
   - `TELEGRAM_CHANNEL_ID` = `@your_channel_username` or `-100...`
   - `DISPLAY_TIMEZONE` = `UTC` (default, or e.g. `Asia/Kolkata` to include an extra local timestamp line)
   - *(Optional)* `ALLOWED_ORIGIN` = `https://astounding-boba-26b297.netlify.app`

3. **Deploy this folder to Netlify**:
   - Push this folder to a Git repository connected to Netlify, **or** deploy via Netlify CLI:
     ```bash
     npx netlify-cli deploy --prod
     ```
   - `netlify.toml` automatically publishes `public/` and deploys `netlify/functions/send-telegram.js` at `/.netlify/functions/send-telegram`.
   - Note: Plain manual drag-and-drop in the Netlify UI does **not** deploy serverless functions—use Git or `netlify-cli` so the backend function is active.

4. **Test**:
   - Run local unit tests anytime: `npm test`
   - Open your deployed site, click **GENERATE SIGNAL & TIME**, wait ~1 second for generation to lock, and confirm the toast/console message and Telegram channel post.
   - *Note on deduplication:* Client `sessionStorage` + backend in-memory TTL cache (15 min) prevent duplicates on warm function instances. If multiple users hit cold serverless instances concurrently and you need global cross-instance deduplication, plug a persistent store (e.g. Netlify Blobs or Upstash Redis) into `seenByKey` / `seenByFingerprint`.
