import { createHmac, timingSafeEqual } from "node:crypto";
import { newId } from "../crypto.js";
import type { Services } from "../services/app-services.js";

export function verifyMetaSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`);
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * Stores inbound WhatsApp messages (WhatsApp has no list API). Instagram and Messenger DMs are read
 * live from their conversation APIs, so their webhook events are acknowledged and not stored here.
 * Returns the number of messages stored.
 */
export async function ingestMetaWebhook(s: Services, body: any): Promise<number> {
  if (body?.object !== "whatsapp_business_account") return 0;
  let stored = 0;
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      const phoneNumberId: string | undefined = value.metadata?.phone_number_id;
      if (!phoneNumberId || !Array.isArray(value.messages)) continue;
      const account = await s.store.findAccountByExternalId("whatsapp", phoneNumberId);
      if (!account) continue;
      const names = new Map<string, string>((value.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
      for (const m of value.messages) {
        const text =
          m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.type === "interactive" ? JSON.stringify(m.interactive) : `[${m.type}]`;
        await s.store.addInboundMessage({
          id: m.id ?? newId("msg"),
          accountId: account.id,
          conversationId: `${phoneNumberId}:${m.from}`,
          from: m.from,
          fromName: names.get(m.from),
          text: text ?? "",
          receivedAt: new Date(Number(m.timestamp) * 1000 || Date.now()),
        });
        stored++;
      }
    }
  }
  return stored;
}
