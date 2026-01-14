# Twitter Content Filter - Implementation Plan

## Overview

Build a Chrome extension that filters Twitter/X feeds using LLM classification via a local server powered by Claude Agent SDK (leveraging your Claude subscription).

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Chrome Extension                          │
│  ┌─────────────────┐  ┌─────────────────┐  ┌──────────────┐ │
│  │  Content Script │  │ Service Worker  │  │    Popup     │ │
│  │  (x.com/twitter)│◄─┤  (background)   │  │  (settings)  │ │
│  └────────┬────────┘  └────────┬────────┘  └──────────────┘ │
└───────────┼────────────────────┼────────────────────────────┘
            │                    │
            │    HTTP requests   │
            ▼                    ▼
┌─────────────────────────────────────────────────────────────┐
│              Local Classification Server                     │
│                   (localhost:5555)                           │
│  ┌─────────────────────────────────────────────────────────┐│
│  │              Claude Agent SDK (Python)                   ││
│  │         Uses authenticated Claude Code session          ││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
```

## Components

### 1. Local Classification Server (`server/`)

**Tech:** Python + FastAPI + Claude Agent SDK

**Files:**
- `server/main.py` - FastAPI server with `/classify` endpoint
- `server/requirements.txt` - Dependencies
- `server/run.sh` - One-command startup script

**API:**
```
POST /classify
Body: { "tweets": [{ "id": "123", "text": "..." }, ...] }
Response: { "results": [{ "id": "123", "decision": "HIDE", "reason": "rage bait", "confidence": 0.87 }, ...] }
```

### 2. Chrome Extension (`extension/`)

**Files:**
- `extension/manifest.json` - Manifest V3 config
- `extension/content.js` - Main content script (DOM manipulation, auto-scroll, blur)
- `extension/background.js` - Service worker (API calls, state management)
- `extension/popup.html` + `popup.js` - Settings UI
- `extension/styles.css` - Blur, overlay, collapsed tweet styles

**Target domains:** `x.com`, `twitter.com`

## Implementation Order (MVP)

### Phase 1: Server Setup
1. Create FastAPI server with `/classify` endpoint
2. Integrate Claude Agent SDK with simple classification prompt
3. Test locally with curl

### Phase 2: Extension Scaffold
4. Create manifest.json with permissions for x.com/twitter.com
5. Basic content script that logs when loaded
6. Verify extension loads on Twitter

### Phase 3: Tweet Detection & Collection
7. Implement tweet detection via `[data-testid="cellInnerDiv"]` + `article[data-testid="tweet"]`
8. Extract tweet text from `[data-testid="tweetText"]`
9. Handle quoted tweets and retweets
10. Implement MutationObserver for dynamically loaded tweets

### Phase 4: Blur & Overlay UI
11. Implement blur CSS for feed during collection
12. Create overlay UI (collecting state, ready state)
13. Block scroll during collection

### Phase 5: Auto-Scroll & Batching
14. Implement auto-scroll to load tweets
15. Batch tweets (20 per batch) and send to server
16. Track processedCount, keepCount
17. Stop condition: 50 KEEPs or 100 processed

### Phase 6: Render Filtered Feed
18. Unblur and show KEEP tweets
19. Collapse HIDE tweets with reason + confidence ("Filtered: rage bait (87%) [Show]")
20. Implement "Show" button to reveal hidden tweets

### Phase 7: Load More
21. Add "Load More" button at bottom
22. Clicking restarts collection cycle

### Phase 8: Popup & Polish
23. Create popup with server status indicator
24. Add basic stats (tweets shown, filtered, session)
25. Error handling (server down, classification fails)

## Key DOM Selectors (from research)

```javascript
// Tweet containers
'[data-testid="cellInnerDiv"]'           // Outer feed item
'article[data-testid="tweet"]'            // Tweet article
'[data-testid="tweetText"]'               // Tweet text content
'[data-testid="quoteTweet"]'              // Quoted tweet
```

## Classification Prompt

```
Classify each tweet. Respond in JSON format.

HIDE if: rage bait, political drama, dunking/mockery, distressing news, outrage farming, drama/beef.

KEEP if: informative, educational, creative work, positive/wholesome, neutral updates, non-mean humor, AI tips/tutorials.

For each tweet, provide:
- decision: "KEEP" or "HIDE"
- reason: 2-3 word explanation (e.g., "rage bait", "AI tutorial", "fan art")
- confidence: 0.0 to 1.0

Tweets:
{{tweets}}

Respond as JSON array: [{"id": "1", "decision": "KEEP", "reason": "...", "confidence": 0.9}, ...]
```

## Config Defaults

| Setting | Value |
|---------|-------|
| Target KEEP count | 50 |
| Max processed | 100 |
| Batch size | 20 |
| Scroll interval | 500ms |
| Scroll amount | 800px |
| Server URL | http://localhost:5555 |

## Verification Plan

1. **Server test:** `curl -X POST http://localhost:5555/classify -H "Content-Type: application/json" -d '{"tweets":[{"id":"1","text":"This is great AI news!"}]}'`

2. **Extension load:** Open x.com, check console for content script log

3. **Tweet detection:** Log detected tweets to console, verify count

4. **Full flow:**
   - Load Twitter with extension
   - Watch blur + overlay appear
   - Auto-scroll collects tweets
   - "Ready" overlay shows with count
   - Click "View Feed" - filtered tweets visible
   - Hidden tweets show collapsed with reason

## Files to Create

```
twitter_curator/
├── server/
│   ├── main.py
│   ├── requirements.txt
│   └── run.sh
└── extension/
    ├── manifest.json
    ├── content.js
    ├── background.js
    ├── popup.html
    ├── popup.js
    └── styles.css
```

## Model Configuration

**Model:** Claude Haiku (via Claude Agent SDK)
- Fastest response time
- Uses least subscription quota
- Sufficient accuracy for tweet classification

## Dependencies

**Server:**
- Python 3.10+
- FastAPI
- uvicorn
- claude-agent-sdk

**Extension:**
- Vanilla JS (no build step for MVP)
- Chrome Extension Manifest V3

## Prerequisites

Before running:
1. Claude Code must be installed and authenticated (`claude` command works in terminal)
2. Python 3.10+ installed
3. Chrome browser
