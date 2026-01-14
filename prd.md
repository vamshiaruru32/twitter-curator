# Twitter Content Filter (Batch Mode) - Product Requirements Document

## Problem Statement

Twitter's feed algorithm optimizes for engagement, surfacing rage bait, political drama, and negativity even when you follow accounts for specific interests. Mute words and the Following tab aren't enough — they can't detect tone or intent.

Secondary problem: infinite scroll is addictive. Even a "filtered" feed can suck you in for hours.

## Goal

Build a browser extension that:
1. Collects tweets in batches via auto-scroll
2. Classifies them using an LLM
3. Presents only the good ones
4. Forces a natural stopping point before you can load more

This turns Twitter from an infinite scroll into a finite, curated reading experience.

## Target User

Someone who uses Twitter for:
- AI tips, tricks, news
- Fan art and positive fandom content
- Informative/educational threads

And wants to avoid:
- Rage bait and dunking
- Political arguments
- Unnecessary drama
- Distressing news

---

## Core User Flow

```
1. User opens Twitter
         │
         ▼
2. Extension activates, blurs entire feed
   Shows overlay: "Collecting tweets... 0/50"
         │
         ▼
3. Extension auto-scrolls, collecting tweets
   Counter updates: "12/50 good tweets found..."
         │
         ▼
4. Stop when: 50 KEEP tweets OR 100 total processed
         │
         ▼
5. Auto-scroll stops, overlay updates:
   "Found 47 tweets for you. [View Feed]"
         │
         ▼
6. User clicks "View Feed"
   - Blur lifts
   - KEEP tweets visible
   - HIDE tweets collapsed or removed
   - Scroll enabled within the filtered set
         │
         ▼
7. User reads their curated feed
         │
         ▼
8. At bottom: "Load More" button
   Clicking restarts from step 2
```

---

## Technical Architecture

### Components

```
┌─────────────────────────────────────────────────────┐
│                  Browser Extension                   │
├─────────────────────────────────────────────────────┤
│  Content Script                                      │
│  ├── Feed Controller                                │
│  │   ├── Blur Manager (blur/unblur feed)            │
│  │   ├── Scroll Blocker (prevent/allow scrolling)   │
│  │   └── Overlay UI (status, buttons)              │
│  ├── Tweet Collector                                │
│  │   ├── DOM Observer (detect new tweets)           │
│  │   ├── Text Extractor                             │
│  │   └── Auto-Scroller                              │
│  └── Tweet Renderer                                 │
│      ├── Hide/collapse filtered tweets              │
│      └── Inject "Load More" button                  │
├─────────────────────────────────────────────────────┤
│  Background Script                                   │
│  ├── LLM API Handler                                │
│  ├── Batch Processor                                │
│  └── Settings Storage                               │
├─────────────────────────────────────────────────────┤
│  Popup UI                                           │
│  ├── API Key Configuration                          │
│  ├── Enable/Disable Toggle                          │
│  └── Stats                                          │
└─────────────────────────────────────────────────────┘
```

### State Machine

```
         ┌──────────────────────────────────────┐
         │                                      │
         ▼                                      │
    ┌─────────┐                                 │
    │  IDLE   │ ─── User loads Twitter ───►┌────────────┐
    └─────────┘                            │ COLLECTING │
                                           └────────────┘
                                                 │
                              50 KEEPs OR 100 processed
                                                 │
                                                 ▼
    ┌─────────┐                            ┌───────────┐
    │  IDLE   │ ◄─── User leaves page ─────│  READY    │
    └─────────┘                            └───────────┘
                                                 │
                                          User clicks View
                                                 │
                                                 ▼
                                           ┌───────────┐
                              ┌────────────│  VIEWING  │
                              │            └───────────┘
                              │                  │
                       User clicks          User scrolls
                       "Load More"          normally within
                              │             filtered tweets
                              ▼
                        ┌────────────┐
                        │ COLLECTING │
                        └────────────┘
```

### Collection Logic

```javascript
// Pseudocode for collection phase

const CONFIG = {
  TARGET_KEEP_COUNT: 50,
  MAX_PROCESS_COUNT: 100,
  BATCH_SIZE: 20,           // Send to API every 20 tweets
  SCROLL_INTERVAL_MS: 500,  // Scroll every 500ms
  SCROLL_AMOUNT_PX: 800     // Scroll by 800px each time
};

let collectedTweets = [];
let processedCount = 0;
let keepCount = 0;
let pendingClassification = [];

function onTweetDetected(tweetElement, tweetText) {
  const tweetId = getTweetId(tweetElement);

  if (alreadyCollected(tweetId)) return;

  collectedTweets.push({ id: tweetId, element: tweetElement, text: tweetText });
  pendingClassification.push({ id: tweetId, text: tweetText });

  // Send batch when we hit batch size
  if (pendingClassification.length >= CONFIG.BATCH_SIZE) {
    sendBatchForClassification(pendingClassification);
    pendingClassification = [];
  }
}

function onClassificationResult(results) {
  for (const { id, decision } of results) {
    processedCount++;
    if (decision === 'KEEP') keepCount++;

    // Store decision on tweet object
    const tweet = collectedTweets.find(t => t.id === id);
    tweet.decision = decision;
  }

  updateOverlay(`${keepCount}/${CONFIG.TARGET_KEEP_COUNT} good tweets found...`);

  // Check stop condition
  if (keepCount >= CONFIG.TARGET_KEEP_COUNT || processedCount >= CONFIG.MAX_PROCESS_COUNT) {
    stopCollection();
  }
}

function stopCollection() {
  stopAutoScroll();
  // Flush any remaining pending tweets
  if (pendingClassification.length > 0) {
    sendBatchForClassification(pendingClassification);
  }
  // Wait for all classifications to complete, then transition to READY
}
```

### Auto-Scroll Implementation

```javascript
function startAutoScroll() {
  scrollInterval = setInterval(() => {
    const feedContainer = getFeedContainer();
    feedContainer.scrollBy({ top: CONFIG.SCROLL_AMOUNT_PX, behavior: 'smooth' });
  }, CONFIG.SCROLL_INTERVAL_MS);
}

function stopAutoScroll() {
  clearInterval(scrollInterval);
}
```

### Blur & Overlay

```css
/* Blur the feed during collection */
.twitter-filter-collecting [data-testid="primaryColumn"] {
  filter: blur(10px);
  pointer-events: none;
}

/* Overlay */
.twitter-filter-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  z-index: 10000;
  color: white;
  font-size: 18px;
}
```

### Classification Prompt

```
Classify each tweet as HIDE or KEEP.

HIDE if: rage bait, political drama/conflict, dunking/mockery, distressing news, outrage farming, unnecessary drama or beef between people.

KEEP if: informative, educational, creative work (fan art/writing), positive/wholesome, neutral updates, humor that isn't mean-spirited, AI tips or tutorials.

Respond with one line per tweet in format: "1: KEEP" or "1: HIDE"

Tweets:
1: """{tweet_1}"""
2: """{tweet_2}"""
3: """{tweet_3}"""
...
```

---

## UI Details

### Collection Overlay

```
┌─────────────────────────────────────────┐
│                                         │
│                                         │
│         🔍 Collecting tweets...         │
│                                         │
│            23/50 good so far            │
│            (41 processed)               │
│                                         │
│              [Cancel]                   │
│                                         │
│                                         │
└─────────────────────────────────────────┘
```

### Ready Overlay

```
┌─────────────────────────────────────────┐
│                                         │
│                                         │
│            ✓ Ready!                     │
│                                         │
│     Found 47 tweets worth reading       │
│        (53 filtered out)                │
│                                         │
│          [View Feed]                    │
│                                         │
│                                         │
└─────────────────────────────────────────┘
```

### Filtered Feed View

Once viewing:
- KEEP tweets display normally
- HIDE tweets either:
  - Completely removed (cleaner)
  - Collapsed to single line: "Filtered: likely rage bait [Show]" (more transparent)
- At the bottom of the filtered set, a "Load More" button triggers next collection cycle

### Popup

```
┌────────────────────────────────┐
│   Twitter Content Filter       │
├────────────────────────────────┤
│   [Toggle: Enabled]            │
│                                │
│   API Key:                     │
│   [•••••••••••••••] [Save]     │
│                                │
│   Model: [Claude Haiku ▼]      │
│                                │
│   ────────────────────────     │
│   This session:                │
│   • 142 tweets shown           │
│   • 89 tweets filtered         │
│   • ~$0.02 API cost            │
└────────────────────────────────┘
```

---

## Configuration Options

| Setting | Default | Description |
|---------|---------|-------------|
| Target KEEP count | 50 | Stop after finding this many good tweets |
| Max processed | 100 | Stop after processing this many total (prevents infinite scroll during collection) |
| Batch size | 20 | How many tweets per API request |
| Hidden tweet display | Removed | "Removed" or "Collapsed" |
| Auto-start | On | Start collecting immediately on page load |

---

## Edge Cases

### Not enough good tweets

If we hit 100 processed but only found, say, 15 KEEP tweets, we still stop and show those 15. The overlay says "Found 15 tweets worth reading (85 filtered)". User can click "Load More" if they want to try for more.

### API errors

If API call fails:
- Retry once
- If still failing, show error in overlay with option to "Continue without filtering" (shows all collected tweets unfiltered)

### User navigates away mid-collection

Just reset state. When they come back to the feed, collection starts fresh.

### Quote tweets / threads

- Quote tweets: Concatenate quoted text with the tweet text, classify as one unit
- Threads: Each tweet classified independently

### Retweets

Classify based on the retweeted content, not the "X retweeted" wrapper.

---

## Tech Stack

- **Extension:** Vanilla JS + Chrome Extension Manifest V3
- **LLM:** Claude 3.5 Haiku via Anthropic API
- **Build:** None needed for MVP (single file content script is fine)

---

## MVP Scope

### In Scope
- Chrome extension
- Claude Haiku API integration
- Auto-scroll collection with blur overlay
- Batch classification
- Basic popup for API key
- "Load More" pagination

### Out of Scope (Future)
- Firefox/Safari
- Multiple LLM providers
- Image classification
- Custom filter rules
- User feedback loop
- Allowlist/blocklist for specific accounts
- Keyboard shortcuts

---

## Success Metrics

1. Filters >80% of rage bait / political drama correctly
2. False positive rate <10%
3. Collection phase completes in <30 seconds for 50 KEEP tweets
4. Cost <$0.05 per "Load More" cycle

---

## Implementation Order

1. **Scaffold extension** — manifest, content script loads on twitter.com
2. **DOM targeting** — reliably detect tweet elements, extract text
3. **Blur + overlay** — visual foundation
4. **Auto-scroll** — scroll and collect tweets into array
5. **API integration** — send batches, receive classifications
6. **Render filtered feed** — hide/remove HIDE tweets, unblur KEEPs
7. **Load More** — button at end that restarts cycle
8. **Popup** — API key config, basic stats
9. **Polish** — error handling, edge cases, loading states