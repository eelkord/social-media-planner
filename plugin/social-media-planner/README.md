# Social Media Planner plugin for Claude

Run Instagram, Facebook, YouTube, TikTok and WhatsApp from Claude.

## Install

1. Create a free workspace at your Social Media Planner site and copy your API key.
2. Set two environment variables where Claude runs:
   - `SMP_API_KEY`: your API key (`smp_…`)
   - `SMP_URL`: your Social Media Planner address, for example `https://app.example.com`
3. In Claude, add the marketplace and install the plugin:
   ```
   /plugin marketplace add eelkord/social-media-planner
   /plugin install social-media-planner@social-media-planner
   ```

## What's inside

- **Connector** (`.mcp.json`): the hosted Social Media Planner server.
- **Skills**: weekly-report, inbox-triage, repurpose-content, brand-voice.
- **Commands**: `/schedule`, `/inbox`, `/report`, `/connect`.

## Plans

| Plan | Price | Brands |
|---|---|---|
| Free | $0 | 1 |
| Pro | $10/month | 5 |
| Company | $30/month | Unlimited |
