---
name: inbox-triage
description: Triage and answer DMs and comments across Instagram, Facebook Messenger, WhatsApp and YouTube. Use when the user asks to check messages, clear the inbox, answer comments, or reply to customers.
---

# Inbox triage

1. Call `list_brands` to get the brand and its account ids. Note the brand's `voice`.
2. Call `list_inbox` and `list_comments` for the brand.
3. Group what you find:
   - **Needs a reply now**: questions, complaints, purchase intent. Flag DMs older than about 20 hours, since Instagram, Messenger and WhatsApp only allow replies within 24 hours of the customer's last message.
   - **Nice to acknowledge**: compliments, tags.
   - **Ignore or hide**: spam.
4. Draft a reply for each item in the brand's voice. Keep replies short, specific and human. Never invent prices, stock, policies or promises; if you don't know, draft a reply that asks or offers a hand-off.
5. Show the user all drafts in one list, numbered, with the channel and the original message.
6. Send only the ones the user approves: `send_message` for DMs (use the conversation's `recipientId`), `reply_to_comment` for comments, each with `confirmed: true`.

Never send anything without the user's explicit approval.
