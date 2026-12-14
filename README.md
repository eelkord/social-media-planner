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
  src/billing/stripe.ts           Checkout, customer portal, webhook → plan
  src/http/app.ts                 Express app: /mcp, dashboard, /oauth, /billing, /webhooks
  src/db/schema.sql               Postgres schema
```

## Run locally

```bash
npm install
cp .env.example .env            # set TOKEN_ENCRYPTION_KEY at minimum
set -a; . ./.env; set +a
npm run dev                     # http://localhost:3000
```

Without `DATABASE_URL` the server uses an in-memory store. Sign up at `/signup` to get an API key, then point the plugin at it:

```bash
export SMP_URL=http://localhost:3000 SMP_API_KEY=smp_...
claude --plugin-dir plugin/social-media-planner
```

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

- OAuth 2.1 sign-in for the MCP server (needed for the claude.ai connector directory; the plugin uses an API key header today)
- Team seats and roles (limits are defined in `plans.ts` but not enforced)
- WhatsApp Embedded Signup and message templates
- Streaming uploads for large YouTube videos
- Plugin icon, real privacy policy and terms
