import type { Conversation } from "./types.js";

export const graph = (version: string, host = "graph.facebook.com") => `https://${host}/${version}`;

interface MetaConversation {
  id: string;
  updated_time?: string;
  participants?: { data: { id: string; name?: string; username?: string }[] };
  messages?: { data: { id: string; message?: string; created_time?: string; from?: { id: string; name?: string; username?: string } }[] };
}

/** Normalizes Messenger and Instagram conversation payloads. `selfId` is the page or IG account id. */
export function toConversations(data: MetaConversation[], selfId: string): Conversation[] {
  return data.map((c) => {
    const other = c.participants?.data.find((p) => p.id !== selfId) ?? c.participants?.data[0];
    return {
      id: c.id,
      participant: other?.name ?? other?.username ?? other?.id ?? "unknown",
      recipientId: other?.id ?? "",
      updatedAt: c.updated_time,
      messages: (c.messages?.data ?? []).map((m) => ({
        id: m.id,
        from: m.from?.name ?? m.from?.username ?? m.from?.id ?? "unknown",
        text: m.message ?? "",
        createdAt: m.created_time,
      })),
    };
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
