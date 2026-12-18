# LIXA plugin for Claude

Run Instagram, Facebook, YouTube, TikTok and WhatsApp from Claude.

## Install

1. In Claude, add the marketplace and install the plugin:
   ```
   /plugin marketplace add eelkord/social-media-planner
   /plugin install lixa@lixa
   ```
2. The first time Claude uses it, you're asked to sign in. Create a free workspace (or log in) and click **Allow**. No API key needed.

Self-hosting or testing locally? Set `LIXA_URL` to your server's address before starting Claude. To use an API key instead of signing in (scripts, CI), add the server yourself:
```
claude mcp add --transport http lixa "$LIXA_URL/mcp" --header "Authorization: Bearer lixa_..."
```

## What's inside

- **Connector** (`.mcp.json`): the hosted LIXA server, with OAuth sign-in.
- **Skills**: weekly-report, inbox-triage, repurpose-content, brand-voice.
- **Commands**: `/schedule`, `/inbox`, `/report`, `/connect`.

## Plans

| Plan | Price | Brands |
|---|---|---|
| Free | $0 | 1 |
| Pro | $10/month | 5 |
| Company | $30/month | Unlimited |
