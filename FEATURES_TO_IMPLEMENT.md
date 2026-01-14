# New Features to Implement

Digital wellbeing features to prevent doom scrolling and compulsive Twitter checking.

## 1. Session Time Limit

**Goal:** Prevent getting sucked into endless scrolling.

- Limit time on restricted pages to **2 minutes** per session
- Show gradual warnings (e.g., at 1 min, 1:30) before hard cutoff
- When time's up, block the page with an overlay

## 2. Cooldown Period

**Goal:** Prevent compulsive "just one more quick check" behavior.

- After a session ends (or is cut off), enforce a **30 minute cooldown** before Twitter can be accessed again
- Cooldown applies only to restricted pages, not to allowed URLs

## 3. Escalating Cooldown

**Goal:** Punish repeated limit-hitting to break the cycle.

- Hit the session limit? Cooldown is 30 min
- Hit it again within an hour? Cooldown increases to 45 min
- Keeps escalating with repeated violations
- Cooldown resets to base 30 min only after staying away for 2+ hours

## 4. URL-Based Restrictions

**Goal:** Allow legitimate use (viewing shared links) while blocking addictive feeds.

### Allowed URLs (no restrictions)
- `x.com/*/status/*` - Individual tweets/threads
- `twitter.com/*/status/*` - Individual tweets/threads
- `x.com/settings/*` - Account settings
- `x.com/login`, `x.com/i/flow/*` - Auth flows

### Restricted URLs (session limit + cooldown applies)
- Everything else, including:
  - `/home` - Main feed
  - `/explore` - Explore/trending
  - `/search` - Search results
  - `/notifications` - Notifications
  - `/@username` - Profile pages (they have scrollable feeds)

## 5. Override Mechanism

**Goal:** Allow emergency bypass with enough friction to prevent impulsive use.

- **Typing friction:** To bypass, user must type a long phrase like:
  > "I am choosing to ignore my own boundaries right now"
- **Wait timer:** 60-second countdown before override takes effect
- **Logging:** Every override is recorded and shown in stats (shame factor)

## 6. Navigation Detection

**Goal:** Catch "drift" from allowed pages to restricted pages.

- If user opens an allowed URL (e.g., a tweet link) and then navigates to a restricted URL (e.g., clicks Home), start the session timer at that point
- Optionally show a warning when navigating from safe → risky URLs

---

## Implementation Notes

### Priority Order
1. URL-based restrictions (core gating logic)
2. Session time limit
3. Basic cooldown
4. Escalating cooldown
5. Override mechanism
6. Navigation detection

### Storage Needs
- `lastSessionEnd` - Timestamp when last session ended
- `currentCooldownMinutes` - Current cooldown duration (for escalation)
- `lastEscalation` - Timestamp of last escalation (to know when to reset)
- `overrideLog` - Array of override timestamps (for stats/shame)
- `sessionStartTime` - When current session started (for timer)

### UI Elements Needed
- Session timer display (subtle, maybe in corner)
- Warning overlays at 1 min, 1:30
- Block overlay when session ends
- Cooldown screen with countdown
- Override flow (typing input + wait timer)
