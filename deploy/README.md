# Deploying dodo on a Mac behind Cloudflare Tunnel + Access

1. Tunnel: `cloudflared tunnel create dodo`, then a proxied CNAME `<host>` → `<tunnel-id>.cfargotunnel.com`
   in the zone of `<host>` (`cloudflared tunnel route dns` only works for the zone your `cert.pem` was issued for).
   Config: see `cloudflared.example.yml` (put it in `~/.cloudflared/dodo.yml`).
2. Access (Zero Trust → Access → Applications → Self-hosted): domain `<host>`, identity provider Google
   (and/or One-time PIN), policy "Allow" with the members' emails. Copy the application's **AUD tag**.
3. `data/config.json`: `"auth": {"mode": "cloudflare", "teamDomain": "<team>.cloudflareaccess.com", "aud": "<AUD tag>"}`.
   The server verifies the Access JWT on every request and rejects everything until both are set.
4. Bot: `node scripts/create-github-app.ts --name <unique-app-name> --url https://<host>` creates a GitHub App
   (contents + issues write) and saves its key; put `"github": {"appId": …, "privateKeyPath": …}` in the config.
   Each Space owner installs the app on their own Space repo only. Space remotes should be `https://` URLs.
5. Start at login: copy the two plists from `launchd/` to `~/Library/LaunchAgents/` and replace `/Users/YOU`
   (and the checkout path) with yours, then
   `launchctl load -w ~/Library/LaunchAgents/dodo.server.plist ~/Library/LaunchAgents/dodo.tunnel.plist`.
   Logs: `~/Library/Logs/dodo-*.log`.
6. Remote MCP for agents (optional): set `"publicUrl": "https://<host>"` in the config, and in Access add a second
   self-hosted application for the same domain with the paths `mcp`, `oauth/token`, `oauth/register` and
   `.well-known/*` (one application can hold several paths), policy action **Bypass**, Everyone. These paths take
   only dodo's own OAuth tokens. `/oauth/authorize` (the consent page) stays behind the main application, so
   approving a client needs the normal sign-in. Check: `curl https://<host>/.well-known/oauth-protected-resource`
   answers JSON, and `curl -X POST https://<host>/mcp` answers 401.
7. Google (optional): calendars and reminders. In Google Cloud, create an OAuth client of type "Web application"
   with `https://<host>/google/callback` as its redirect URI, download its JSON and name it in the config as
   `"google": {"clientFile": "…"}`. The consent screen: External, **In production** (in Testing, refresh tokens
   expire after 7 days; unverified, people see "Google hasn't verified this app" once; up to 100 users).
   - Calendars: an owner connects an account on `/google` and adds calendars to `calendars` in the config.
   - Reminders (Google Tasks, server/reminders.ts): enable the **Tasks MCP API** in the project and, on the OAuth
     client, "Use this client for an AI-powered agent". Each member connects their own account on `/google`
     ("Connect Google Tasks", the bell in the app's sidebar). The sync keeps its state in `data/reminders.json`;
     `"reminders": {"off": true}` switches it off.
