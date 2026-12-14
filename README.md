# Social Media Planner

A Claude plugin that connects Claude to Instagram, Facebook, YouTube, TikTok and WhatsApp. Customers schedule posts, read analytics and answer comments and DMs from Claude, with Claude drafting every reply.

| Plan | Price | Brands | Seats | Scheduled posts |
|---|---|---|---|---|
| Free | $0 | 1 | 1 | 30/month |
| Pro | $10/month | 5 | 3 | Unlimited |
| Company | $30/month | Unlimited | Unlimited | Unlimited |

A **brand** is one business identity with up to one account per channel.

## Repository layout

```
.claude-plugin/marketplace.json   Plugin marketplace (customers add this repo in Claude)
plugin/social-media-planner/      The Claude plugin: connector, skills, slash commands
server/                           Hosted service: MCP server, dashboard, OAuth, billing, webhooks
  src/mcp/server.ts               MCP tools Claude calls
  src/platforms/                  One adapter per platform (official APIs)
  src/services/app-services.ts    Brands, plan limits, posting, scheduling, inbox
  src/auth/oauth-provider.ts      OAuth 2.1 sign-in for Claude (DCR, PKCE, refresh rotation)
  src/billing/stripe.ts           Checkout, customer portal, webhook → plan
  src/http/app.ts                 Express app: /mcp, dashboard, /oauth, /billing, /webhooks
  src/db/schema.ts                Postgres schema (applied on startup)
```

## Run locally

```bash
npm install
cp .env.example .env            # set TOKEN_ENCRYPTION_KEY at minimum
set -a; . ./.env; set +a
npm run dev                     # http://localhost:3000
```

Without `DATABASE_URL` the server uses an in-memory store. Point the plugin at it and sign in when Claude asks:

```bash
export SMP_URL=http://localhost:3000
claude --plugin-dir plugin/social-media-planner
```

## How Claude signs in

The MCP endpoint (`/mcp`) is an OAuth 2.1 protected resource, which is what Claude's connector directory requires:

1. Claude calls `/mcp`, gets `401` with a `WWW-Authenticate` header pointing to `/.well-known/oauth-protected-resource/mcp`.
2. It reads `/.well-known/oauth-authorization-server`, registers itself at `/register` (dynamic client registration), and opens `/authorize` with PKCE.
3. The user lands on `/oauth/consent`, creates a workspace or logs in, and clicks **Allow**.
4. Claude exchanges the code at `/token` for a 1-hour access token and a 30-day refresh token (rotated on every use; revocable at `/revoke`).

Tokens are opaque and stored only as SHA-256 hashes, bound to the workspace and to the `/mcp` resource. `smp_` API keys still work on `/mcp` for Claude Code and scripts.

For production, set `PUBLIC_URL` to your `https://` address (the issuer must be HTTPS) and `TRUST_PROXY=1` if you run behind a load balancer, so the OAuth endpoints' rate limits see real client IPs.

## Tests

```bash
npm test                                               # unit + HTTP tests
TEST_DATABASE_URL=postgres://... npm test -w server    # also runs the Postgres store test
npm run typecheck
```

## Webhooks and callbacks to register

| Where | URL |
|---|---|
| Stripe webhook | `{PUBLIC_URL}/webhooks/stripe` (checkout.session.completed, customer.subscription.*, invoice.payment_failed) |
| Meta webhooks (WhatsApp) | `{PUBLIC_URL}/webhooks/meta`, verify token = `META_WEBHOOK_VERIFY_TOKEN` |
| OAuth redirect URIs | `{PUBLIC_URL}/oauth/{instagram,facebook,youtube,tiktok}/callback` |

## Platform notes

- **Instagram / Facebook**: needs Meta App Review (Advanced Access) and Business Verification before customers outside your app's roles can connect.
- **YouTube**: default quota is 100 uploads/day and 10,000 units/day across all customers. Google OAuth verification is needed for the sensitive scopes.
- **TikTok**: posts are private only until TikTok's content audit passes. The `tiktok_creator_info` tool supports the audit's UX rules. Comments and DMs aren't available to new apps.
- **WhatsApp**: connect with a phone number id + token (dashboard) for now; add Meta Embedded Signup once approved as a Tech Provider. Free-form replies only within 24 hours of the customer's last message.

## Not done yet

- Email and password (or magic-link) login: the dashboard and the sign-in page log in with the workspace API key for now
- Team seats and roles (limits are defined in `plans.ts` but not enforced)
- WhatsApp Embedded Signup and message templates
- Streaming uploads for large YouTube videos
- Plugin icon, real privacy policy and terms
