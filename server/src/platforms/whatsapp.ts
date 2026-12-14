import { api } from "./http.js";
import { graph } from "./meta-common.js";
import { UnsupportedError, type PlatformAdapter } from "./types.js";

/**
 * WhatsApp Cloud API. Customers connect a number via Meta Embedded Signup (as a Tech Provider) or by
 * pasting a phone number id + system user token. Free-form replies only within 24h of the customer's
 * last message; outside it, use approved templates. Inbound messages arrive by webhook (see http/webhooks.ts).
 */
export const whatsapp: PlatformAdapter = {
  platform: "whatsapp",
  capabilities: { publish: false, analytics: true, comments: false, messages: true },

  async discoverAccounts() {
    throw new UnsupportedError("whatsapp", "OAuth discovery", "connect with Embedded Signup or a phone number id");
  },

  async publish() {
    throw new UnsupportedError("whatsapp", "publishing", "WhatsApp has no feed; use template broadcasts instead");
  },

  async getAnalytics(ctx) {
    return api(`${graph(ctx.config.meta.graphVersion)}/${ctx.account.externalId}`, {
      fetch: ctx.fetch,
      token: ctx.token,
      query: { fields: "display_phone_number,verified_name,quality_rating,messaging_limit_tier" },
    });
  },

  async listComments() {
    throw new UnsupportedError("whatsapp", "comments", "WhatsApp has no comments");
  },
  async replyToComment() {
    throw new UnsupportedError("whatsapp", "comments", "WhatsApp has no comments");
  },

  /** WhatsApp has no conversation list API; the inbox service reads webhook-delivered messages from the store. */
  async listConversations() {
    return [];
  },

  async sendMessage(ctx, to, text) {
    const r = await api<{ messages: { id: string }[] }>(`${graph(ctx.config.meta.graphVersion)}/${ctx.account.externalId}/messages`, {
      fetch: ctx.fetch,
      token: ctx.token,
      json: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: text } },
    });
    return { id: r.messages[0]?.id ?? "" };
  },
};
