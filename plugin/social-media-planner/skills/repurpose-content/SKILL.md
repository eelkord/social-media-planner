---
name: repurpose-content
description: Turn one piece of content (a video, image, article or idea) into channel-ready posts for Instagram, Facebook, YouTube and TikTok, and schedule them. Use when the user wants to post something everywhere or adapt content for each platform.
---

# Repurpose content for every channel

1. Confirm the brand (`list_brands`) and which channels are connected and can publish.
2. Ask for the media URL if there is one. Check what each channel needs:
   - Instagram: an image or video is required. Videos go out as Reels.
   - YouTube: a video is required, plus a title (100 characters max).
   - TikTok: a video is required. Call `tiktok_creator_info` first, show the creator nickname and privacy options, and let the user pick one. Never pick a privacy level for them.
   - Facebook: text, image or video.
3. Write a version per channel: hook in the first line, platform-native length and hashtags, a clear call to action. Use the brand's voice.
4. Suggest a posting time per channel if the user hasn't given one.
5. Show every version, then call `create_post` per channel (or once with several `platforms` when the text is shared) with `confirmed: false` to preview, and again with `confirmed: true` after approval.

Note for TikTok: until the app passes TikTok's audit, TikTok posts are private only. Tell the user if they choose a public option and it is refused.
