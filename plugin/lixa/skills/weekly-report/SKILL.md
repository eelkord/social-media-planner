---
name: weekly-report
description: Build a weekly social media performance report for a brand across Instagram, Facebook, YouTube and TikTok. Use when the user asks how their social channels did, for a weekly or monthly report, or which posts performed best.
---

# Weekly social report

1. Call `list_brands`. If there is more than one brand and the user didn't name one, ask which.
2. Call `get_analytics` with `days: 7` (or the period the user asked for). Call it again for the previous period of the same length so you can show change.
3. Call `list_posts` with `status: "published"` to see what went out in the period.
4. Write the report:
   - One sentence with the headline result (for example, "Reach up 18% to 42,300, driven by Tuesday's Reel").
   - A table: channel, reach or views, engagement, follower change, change against the previous period.
   - Top three posts and why they likely worked.
   - Two or three concrete suggestions for next week (format, timing, topics).
5. If a channel returns an error, say which one and suggest reconnecting it with `connect_account`.

If the plan limits analytics history (Free is 30 days), say so when the user asks for a longer period.
