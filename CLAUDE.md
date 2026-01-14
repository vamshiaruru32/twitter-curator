# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Twitter Curator is a Chrome extension that filters Twitter/X feeds using Claude AI classification. It removes rage bait, political drama, and negativity while keeping informative and positive content visible.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Chrome Extension                          │
│  ┌─────────────┐  ┌──────────────┐  ┌────────────────────┐  │
│  │ content.js  │  │ background.js│  │ popup.html/js      │  │
│  │ (DOM/tweets)│  │ (cache/stats)│  │ (status UI)        │  │
│  └──────┬──────┘  └──────────────┘  └────────────────────┘  │
└─────────┼───────────────────────────────────────────────────┘
          │ HTTP POST /classify
          ▼
┌─────────────────────────────────────────────────────────────┐
│              FastAPI Server (localhost:5555)                 │
│                         main.py                              │
│                            │                                 │
│                    Claude Agent SDK                          │
└─────────────────────────────────────────────────────────────┘
```

**Content Script (content.js)**: Monitors Twitter DOM for tweets, batches them (5 per batch, 2s timeout), sends to server, caches results (7-day expiry), and renders KEEP/HIDE decisions.

**Background Service Worker (background.js)**: Handles cache cleanup and statistics tracking.

**FastAPI Server (server/main.py)**: Classifies tweets using Claude Agent SDK with text and image analysis support.

## Development Commands

### Start the Backend Server
```bash
cd server && ./run.sh
```
This creates a venv, installs dependencies, and starts uvicorn on port 5555 with auto-reload.

### Load the Extension
1. Go to `chrome://extensions/`
2. Enable "Developer mode"
3. Click "Load unpacked" and select the `extension/` directory

### Test the Classification Endpoint
```bash
curl -X POST http://localhost:5555/classify \
  -H "Content-Type: application/json" \
  -d '{"tweets":[{"id":"1","text":"Test tweet"}]}'
```

## Development Workflow

- **Extension changes**: Edit files in `extension/`, then click reload icon in `chrome://extensions/`
- **Server changes**: Edit `server/main.py`, server auto-reloads
- **Debugging content script**: Chrome DevTools on twitter.com (logs prefixed with `[TCF]`)
- **Debugging service worker**: Click "Service Worker" link in `chrome://extensions/`

## Key Configuration Values

| Setting | Value | Location |
|---------|-------|----------|
| Server URL | http://localhost:5555 | content.js, popup.js, manifest.json |
| Batch size | 5 tweets | content.js |
| Batch timeout | 2 seconds | content.js |
| Cache max age | 7 days | content.js, background.js |

## Requirements

- Python 3.10+
- Claude Code installed and authenticated (for Claude Agent SDK)
- Chrome/Chromium browser
