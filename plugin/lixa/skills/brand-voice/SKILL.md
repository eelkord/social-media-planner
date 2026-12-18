---
name: brand-voice
description: Capture or update a brand's tone of voice so captions and replies sound like the brand. Use when the user describes how their brand should sound, shares example posts, or says replies don't sound right.
---

# Brand voice

1. Call `list_brands` and pick the brand.
2. Ask for, or read from the conversation: who the audience is, three adjectives for the tone, words or emoji to use and to avoid, how formal replies should be, and two or three example posts or replies they like.
3. Write a compact voice guide (under 150 words): audience, tone, do, don't, sign-off style, and one example reply.
4. Show it, then save it with `update_brand_voice` once the user agrees.

Other skills read this voice from `list_brands` when drafting.
