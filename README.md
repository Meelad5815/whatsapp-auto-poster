# MRK WhatsApp Auto Poster

A self-hosted WhatsApp group posting dashboard for an account you control. The dashboard now uses a real WhatsApp Web.js client and server-side scheduler; it does not simulate QR codes, groups, or automation records.

## Requirements

- Node.js 18+
- A persistent Linux VPS or always-on computer with Chromium/Puppeteer dependencies
- A WhatsApp account that you control
- An admin token configured only in the server environment

This application is **not a Vercel/serverless deployment**: WhatsApp Web requires a long-lived browser process and persistent authentication storage. Do not run multiple replicas against the same WhatsApp session directory.

## Install and run

```bash
npm install
```

Set a long random admin token in the server environment (never commit it):

```bash
export ADMIN_TOKEN="$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))")"
npm start
```

Open `http://YOUR_SERVER:3000`. Enter the same admin token when prompted, then select **Connect WhatsApp** and scan the QR code from WhatsApp > Linked devices. The session is stored locally by whatsapp-web.js under `.wwebjs_auth/`.

For production, place the app behind HTTPS (for example, Nginx + Let's Encrypt), restrict inbound access, and run it under a process manager such as PM2 or systemd. Keep the server's `data/` and `.wwebjs_auth/` directories on persistent storage.

## Implemented API

All API routes except `GET /api/health` require the `x-admin-token` header.

- `POST /api/connect` — start WhatsApp client
- `GET /api/status` — connection state
- `GET /api/qrcode` — current link QR code
- `GET /api/groups` — actual groups from the connected account
- `POST /api/scrape` — preview public website content
- `GET/POST /api/automations` — list/create scheduled automations
- `PATCH/DELETE /api/automations/:id` — pause/resume/delete
- `POST /api/send` — send a manually written message to selected groups
- `POST /api/disconnect` — disconnect the WhatsApp client

Automation records are persisted in `data/automations.json`. The scheduler checks due work every minute using the Asia/Karachi timezone. Supported intervals are one-time, 5, 15, 30, 60, 360 and 1440 minutes. Messages are paced with a delay between sends and duplicate checks are tracked separately for each destination group.

## Security and operational notes

- Set `ADMIN_TOKEN` before exposing the dashboard. Without it, protected APIs remain disabled.
- Never share the admin token, QR code, or `.wwebjs_auth/` directory.
- Use this only for groups where you have permission to post. Avoid unsolicited bulk messages and respect group rules.
- WhatsApp Web.js is an unofficial web-client integration and can stop working or lead to account restrictions. For business-critical messaging, evaluate the official WhatsApp Business Platform and its approved messaging rules.
- Website extraction is intended for public pages. Do not use it to access private or authenticated content.
- Keep backups of `data/` and `.wwebjs_auth/`; do not put either directory in Git.

## Validation

```bash
npm run check
```
