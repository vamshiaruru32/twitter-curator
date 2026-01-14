/**
 * Twitter Content Filter - Content Script (v2 - Reactive)
 *
 * Filters tweets in real-time as they appear using cached classifications.
 */

(function () {
  "use strict";

  // ===========================================
  // CONFIGURATION
  // ===========================================

  const CONFIG = {
    BATCH_SIZE: 5,
    BATCH_TIMEOUT_MS: 2000,
    SERVER_URL: "http://localhost:5555",
    CACHE_MAX_AGE_DAYS: 7,
  };

  // ===========================================
  // STATE
  // ===========================================

  const state = {
    cache: new Map(), // In-memory cache: tweetId -> { decision, reason, confidence, timestamp }
    pending: new Map(), // Tweets awaiting classification: tweetId -> { element, text, images }
    processedIds: new Set(), // IDs we've already processed this session
    batchTimeout: null,
    observer: null,
    serverHealthy: false,
  };

  // ===========================================
  // DOM SELECTORS
  // ===========================================

  const SELECTORS = {
    feedContainer: '[data-testid="primaryColumn"]',
    cellContainer: '[data-testid="cellInnerDiv"]',
    tweetArticle: 'article[data-testid="tweet"]',
    tweetText: '[data-testid="tweetText"]',
    quotedTweet: '[data-testid="quoteTweet"]',
    tweetImage: 'img[src*="pbs.twimg.com/media"]',
  };

  // ===========================================
  // UTILITY FUNCTIONS
  // ===========================================

  function log(...args) {
    console.log("[TCF]", ...args);
  }

  function getTweetId(element) {
    // Extract tweet ID from the status link
    const link = element.querySelector('a[href*="/status/"]');
    if (link) {
      const match = link.href.match(/\/status\/(\d+)/);
      if (match) return match[1];
    }
    return null;
  }

  function extractTweetText(tweetArticle) {
    let text = "";

    // Get main tweet text
    const textElements = tweetArticle.querySelectorAll(SELECTORS.tweetText);
    textElements.forEach((el) => {
      text += el.innerText + " ";
    });

    // Get quoted tweet text if present
    const quotedTweet = tweetArticle.querySelector(SELECTORS.quotedTweet);
    if (quotedTweet) {
      const quotedText = quotedTweet.querySelector(SELECTORS.tweetText);
      if (quotedText) {
        text += "[Quoted: " + quotedText.innerText + "] ";
      }
    }

    return text.trim();
  }

  function extractImageUrls(tweetArticle) {
    const images = [];
    const imgElements = tweetArticle.querySelectorAll(SELECTORS.tweetImage);

    imgElements.forEach((img) => {
      // Get the highest quality version of the image
      let url = img.src;
      // Convert thumbnail URLs to larger versions
      if (url.includes("?format=")) {
        url = url.replace(/&name=\w+/, "&name=large");
      } else if (!url.includes("name=")) {
        url += "?name=large";
      }
      if (!images.includes(url)) {
        images.push(url);
      }
    });

    return images.slice(0, 2); // Limit to 2 images per tweet
  }

  // ===========================================
  // CACHE MANAGEMENT
  // ===========================================

  async function loadCache() {
    try {
      const result = await chrome.storage.local.get("tweetCache");
      if (result.tweetCache) {
        const entries = JSON.parse(result.tweetCache);
        const now = Date.now();
        const maxAge = CONFIG.CACHE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

        // Load non-expired entries
        for (const [id, data] of Object.entries(entries)) {
          if (now - data.timestamp < maxAge) {
            state.cache.set(id, data);
          }
        }
        log(`Loaded ${state.cache.size} cached classifications`);
      }
    } catch (error) {
      log("Error loading cache:", error);
    }
  }

  async function saveCache() {
    try {
      const entries = Object.fromEntries(state.cache);
      await chrome.storage.local.set({ tweetCache: JSON.stringify(entries) });
    } catch (error) {
      log("Error saving cache:", error);
    }
  }

  function getCachedDecision(tweetId) {
    return state.cache.get(tweetId) || null;
  }

  function setCachedDecision(tweetId, decision, reason, confidence) {
    state.cache.set(tweetId, {
      decision,
      reason,
      confidence,
      timestamp: Date.now(),
    });
    // Save asynchronously
    saveCache();
  }

  // ===========================================
  // DOM MANIPULATION
  // ===========================================

  function blurTweet(cellElement) {
    if (!cellElement.classList.contains("tcf-pending")) {
      cellElement.classList.add("tcf-pending");
    }
  }

  function unblurTweet(cellElement) {
    cellElement.classList.remove("tcf-pending");
  }

  function hideTweet(cellElement, tweetId, reason, confidence) {
    // Skip if already hidden
    if (cellElement.classList.contains("tcf-filtered")) {
      return;
    }

    // Check if a placeholder already exists inside this cell
    if (cellElement.querySelector(".tcf-collapsed-tweet")) {
      return;
    }

    cellElement.classList.add("tcf-filtered");

    // Hide the tweet article inside the cell (not the cell itself)
    const tweetArticle = cellElement.querySelector(SELECTORS.tweetArticle);
    if (tweetArticle) {
      tweetArticle.classList.add("tcf-hidden");
    }

    // Create collapsed placeholder INSIDE the cell
    const collapsed = document.createElement("div");
    collapsed.className = "tcf-collapsed-tweet";
    collapsed.dataset.tweetId = tweetId;
    collapsed.innerHTML = `
      <div class="tcf-collapsed-info">
        <span class="tcf-collapsed-reason">Filtered: ${reason}</span>
        <span class="tcf-collapsed-confidence">(${Math.round(confidence * 100)}%)</span>
      </div>
      <button class="tcf-show-button">Show</button>
    `;

    collapsed.querySelector(".tcf-show-button").addEventListener("click", () => {
      showTweet(cellElement, tweetArticle, collapsed);
    });

    // Insert the placeholder at the beginning of the cell
    cellElement.insertBefore(collapsed, cellElement.firstChild);
  }

  function showTweet(cellElement, tweetArticle, collapsedElement) {
    // Remove the filtered state from the cell
    cellElement.classList.remove("tcf-filtered");

    // Show the tweet article again
    if (tweetArticle) {
      tweetArticle.classList.remove("tcf-hidden");
    }

    // Remove the placeholder
    collapsedElement.remove();
  }

  function applyDecision(tweetId, decision, reason, confidence) {
    // Find the cell element for this tweet
    const allCells = document.querySelectorAll(SELECTORS.cellContainer);
    for (const cell of allCells) {
      const link = cell.querySelector(`a[href*="/status/${tweetId}"]`);
      if (link) {
        unblurTweet(cell);
        if (decision === "HIDE") {
          hideTweet(cell, tweetId, reason, confidence);
        }
        return;
      }
    }
  }

  // ===========================================
  // TWEET PROCESSING
  // ===========================================

  function processTweet(cellElement) {
    const tweet = cellElement.querySelector(SELECTORS.tweetArticle);
    if (!tweet) return;

    const tweetId = getTweetId(tweet);
    if (!tweetId) return;

    // Check cache first - apply cached decisions even for re-rendered tweets
    const cached = getCachedDecision(tweetId);
    if (cached) {
      if (cached.decision === "HIDE") {
        // Always ensure hidden tweets stay hidden (handles Twitter re-renders)
        hideTweet(cellElement, tweetId, cached.reason, cached.confidence);
      }
      // Skip further processing for cached tweets
      return;
    }

    // Skip if already processing this session (not in cache yet, pending classification)
    if (state.processedIds.has(tweetId)) return;
    state.processedIds.add(tweetId);

    // Not in cache - blur and add to pending
    const text = extractTweetText(tweet);
    if (!text || text.length < 5) return;

    const images = extractImageUrls(tweet);

    log(`New tweet ${tweetId}: "${text.substring(0, 50)}..."${images.length > 0 ? ` (${images.length} images)` : ""}`);

    blurTweet(cellElement);
    state.pending.set(tweetId, { element: cellElement, text, images });

    // Trigger batch if we hit batch size
    if (state.pending.size >= CONFIG.BATCH_SIZE) {
      sendBatch();
    } else {
      // Set timeout to send partial batch
      scheduleBatch();
    }
  }

  function scheduleBatch() {
    if (state.batchTimeout) return;
    state.batchTimeout = setTimeout(() => {
      state.batchTimeout = null;
      if (state.pending.size > 0) {
        sendBatch();
      }
    }, CONFIG.BATCH_TIMEOUT_MS);
  }

  async function sendBatch() {
    if (state.pending.size === 0) return;
    if (!state.serverHealthy) {
      log("Server not healthy, skipping batch");
      // Unblur pending tweets on server failure
      for (const [tweetId, data] of state.pending) {
        unblurTweet(data.element);
      }
      state.pending.clear();
      return;
    }

    // Clear timeout
    if (state.batchTimeout) {
      clearTimeout(state.batchTimeout);
      state.batchTimeout = null;
    }

    // Collect batch
    const batch = [];
    const batchIds = [];
    for (const [tweetId, data] of state.pending) {
      batch.push({
        id: tweetId,
        text: data.text,
        images: data.images,
      });
      batchIds.push(tweetId);
      if (batch.length >= CONFIG.BATCH_SIZE) break;
    }

    // Remove from pending
    for (const id of batchIds) {
      state.pending.delete(id);
    }

    log(`Sending batch of ${batch.length} tweets for classification`);

    try {
      const response = await fetch(`${CONFIG.SERVER_URL}/classify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tweets: batch }),
      });

      if (!response.ok) {
        throw new Error(`Server responded with ${response.status}`);
      }

      const data = await response.json();
      handleClassificationResults(data.results);
    } catch (error) {
      log("Classification error:", error);
      // On error, unblur and mark as KEEP
      for (const tweet of batch) {
        applyDecision(tweet.id, "KEEP", "server error", 0.5);
        setCachedDecision(tweet.id, "KEEP", "server error", 0.5);
      }
    }

    // If there are still pending tweets, schedule another batch
    if (state.pending.size > 0) {
      scheduleBatch();
    }
  }

  function handleClassificationResults(results) {
    for (const result of results) {
      log(`Classified ${result.id}: ${result.decision} (${result.reason}, ${Math.round(result.confidence * 100)}%)`);

      // Cache the result
      setCachedDecision(result.id, result.decision, result.reason, result.confidence);

      // Apply to DOM
      applyDecision(result.id, result.decision, result.reason, result.confidence);
    }

    // Update stats in storage for popup
    updateStats(results);
  }

  async function updateStats(results) {
    try {
      const stored = await chrome.storage.local.get("stats");
      const stats = stored.stats || { shown: 0, filtered: 0 };

      for (const result of results) {
        if (result.decision === "KEEP") {
          stats.shown++;
        } else {
          stats.filtered++;
        }
      }

      await chrome.storage.local.set({ stats });
    } catch (error) {
      log("Error updating stats:", error);
    }
  }

  // ===========================================
  // MUTATION OBSERVER
  // ===========================================

  function observeTweets() {
    const feedContainer = document.querySelector(SELECTORS.feedContainer);
    if (!feedContainer) {
      log("Feed container not found, retrying...");
      setTimeout(observeTweets, 1000);
      return;
    }

    // Process existing tweets
    const existingCells = feedContainer.querySelectorAll(SELECTORS.cellContainer);
    existingCells.forEach(processTweet);

    // Watch for new tweets
    state.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            // Check if the added node is a cell container
            if (node.matches && node.matches(SELECTORS.cellContainer)) {
              processTweet(node);
            }
            // Also check children for cell containers
            const cells = node.querySelectorAll
              ? node.querySelectorAll(SELECTORS.cellContainer)
              : [];
            cells.forEach(processTweet);
          }
        }
      }
    });

    state.observer.observe(feedContainer, {
      childList: true,
      subtree: true,
    });

    log("Tweet observer started");
  }

  // ===========================================
  // INITIALIZATION
  // ===========================================

  async function checkServerHealth() {
    try {
      const response = await fetch(`${CONFIG.SERVER_URL}/health`);
      state.serverHealthy = response.ok;
      return response.ok;
    } catch {
      state.serverHealthy = false;
      return false;
    }
  }

  async function init() {
    log("Twitter Content Filter v2 initializing...");

    // Check if we're on the home timeline
    const isHomePage =
      window.location.pathname === "/home" ||
      window.location.pathname === "/" ||
      window.location.pathname.includes("/following");

    if (!isHomePage) {
      log("Not on home timeline, waiting...");
      return;
    }

    // Load cache
    await loadCache();

    // Check server health
    const serverHealthy = await checkServerHealth();
    if (!serverHealthy) {
      log("Classification server not available at", CONFIG.SERVER_URL);
      log("Please start the server: cd server && ./run.sh");
      // Continue anyway - tweets will just not be filtered
    } else {
      log("Server healthy");
    }

    // Wait for feed to load then start observing
    setTimeout(observeTweets, 500);
  }

  function cleanup() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (state.batchTimeout) {
      clearTimeout(state.batchTimeout);
      state.batchTimeout = null;
    }
    state.pending.clear();
    state.processedIds.clear();
  }

  // Start when DOM is ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // Re-init on navigation (Twitter is SPA)
  let lastUrl = location.href;
  new MutationObserver(() => {
    const url = location.href;
    if (url !== lastUrl) {
      lastUrl = url;
      log("URL changed, re-initializing...");
      cleanup();
      setTimeout(init, 500);
    }
  }).observe(document.body, { subtree: true, childList: true });
})();
