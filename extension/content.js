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
    tweetData: new Map(), // Tweet content for feedback: tweetId -> { text, images }
    feedbackSent: new Set(), // Track tweets that already received feedback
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
      <div class="tcf-collapsed-actions"></div>
    `;

    // Add feedback buttons and show button
    const actionsContainer = collapsed.querySelector(".tcf-collapsed-actions");
    if (!state.feedbackSent.has(tweetId)) {
      actionsContainer.appendChild(createFeedbackButtons(tweetId, true));
    }

    const showBtn = document.createElement("button");
    showBtn.className = "tcf-show-button";
    showBtn.textContent = "Show";
    showBtn.addEventListener("click", () => {
      showTweet(cellElement, tweetArticle, collapsed);
    });
    actionsContainer.appendChild(showBtn);

    // Insert the placeholder at the beginning of the cell
    cellElement.insertBefore(collapsed, cellElement.firstChild);
  }

  function showTweet(cellElement, tweetArticle, collapsedElement) {
    // Get the tweet ID before removing the collapsed element
    const tweetId = collapsedElement.dataset.tweetId;

    // Remove the filtered state from the cell
    cellElement.classList.remove("tcf-filtered");

    // Show the tweet article again
    if (tweetArticle) {
      tweetArticle.classList.remove("tcf-hidden");
    }

    // Remove the placeholder
    collapsedElement.remove();

    // Add feedback widget to the revealed tweet (if feedback not already sent)
    if (tweetId && !state.feedbackSent.has(tweetId)) {
      addFeedbackToVisibleTweet(cellElement, tweetId);
    }
  }

  // ===========================================
  // FEEDBACK SYSTEM
  // ===========================================

  // SVG icons for feedback buttons
  const ICONS = {
    thumbsUp: `<svg viewBox="0 0 24 24"><path d="M2 20h2c.55 0 1-.45 1-1v-9c0-.55-.45-1-1-1H2v11zm19.83-7.12c.11-.25.17-.52.17-.8V11c0-1.1-.9-2-2-2h-5.5l.92-4.65c.05-.22.02-.46-.08-.66-.23-.45-.52-.86-.88-1.22L14 2 7.59 8.41C7.21 8.79 7 9.3 7 9.83v7.84C7 18.95 8.05 20 9.34 20h8.11c.7 0 1.36-.37 1.72-.97l2.66-6.15z"/></svg>`,
    thumbsDown: `<svg viewBox="0 0 24 24"><path d="M22 4h-2c-.55 0-1 .45-1 1v9c0 .55.45 1 1 1h2V4zM2.17 11.12c-.11.25-.17.52-.17.8V13c0 1.1.9 2 2 2h5.5l-.92 4.65c-.05.22-.02.46.08.66.23.45.52.86.88 1.22L10 22l6.41-6.41c.38-.38.59-.89.59-1.42V6.34C17 5.05 15.95 4 14.66 4H6.55c-.7 0-1.36.37-1.72.97l-2.66 6.15z"/></svg>`,
    feedback: `<svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z"/></svg>`,
  };

  function createFeedbackButtons(tweetId, isHidden) {
    const container = document.createElement("div");
    container.className = "tcf-feedback-buttons";
    container.dataset.tweetId = tweetId;

    // Thumbs up (agree with decision)
    const agreeBtn = document.createElement("button");
    agreeBtn.className = "tcf-feedback-btn tcf-feedback-agree";
    agreeBtn.title = isHidden ? "Correct, should be hidden" : "Correct, should be visible";
    agreeBtn.innerHTML = ICONS.thumbsUp;

    // Thumbs down (disagree with decision)
    const disagreeBtn = document.createElement("button");
    disagreeBtn.className = "tcf-feedback-btn tcf-feedback-disagree";
    disagreeBtn.title = isHidden ? "Wrong, should be visible" : "Wrong, should be hidden";
    disagreeBtn.innerHTML = ICONS.thumbsDown;

    agreeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handleFeedbackClick(tweetId, true, isHidden);
      markFeedbackSubmitted(container);
    });

    disagreeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      showReasonInput(tweetId, isHidden, container);
    });

    container.appendChild(agreeBtn);
    container.appendChild(disagreeBtn);

    return container;
  }

  function showReasonInput(tweetId, isHidden, feedbackContainer) {
    // Remove any existing popovers
    document.querySelectorAll(".tcf-reason-popover").forEach((p) => p.remove());

    const popover = document.createElement("div");
    popover.className = "tcf-reason-popover";
    popover.innerHTML = `
      <input type="text" class="tcf-reason-field" placeholder="Why? (optional)" maxlength="200">
      <button class="tcf-submit-feedback">Submit</button>
    `;

    const submitBtn = popover.querySelector(".tcf-submit-feedback");
    const reasonInput = popover.querySelector(".tcf-reason-field");

    submitBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const reason = reasonInput.value.trim() || null;
      handleFeedbackClick(tweetId, false, isHidden, reason);
      popover.remove();
      markFeedbackSubmitted(feedbackContainer);
    });

    reasonInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitBtn.click();
      }
    });

    // Position near the feedback buttons
    feedbackContainer.style.position = "relative";
    feedbackContainer.appendChild(popover);
    reasonInput.focus();

    // Close on outside click
    setTimeout(() => {
      const closePopover = (e) => {
        if (!popover.contains(e.target) && !feedbackContainer.contains(e.target)) {
          popover.remove();
          document.removeEventListener("click", closePopover);
        }
      };
      document.addEventListener("click", closePopover);
    }, 100);
  }

  function handleFeedbackClick(tweetId, agrees, wasHidden, userReason = null) {
    if (state.feedbackSent.has(tweetId)) {
      log(`Feedback already sent for tweet ${tweetId}`);
      return;
    }

    const cached = getCachedDecision(tweetId);
    const tweetData = state.tweetData.get(tweetId) || { text: "", images: [] };

    const originalDecision = wasHidden ? "HIDE" : "KEEP";
    const correctedDecision = agrees ? originalDecision : wasHidden ? "KEEP" : "HIDE";

    const feedbackPayload = {
      tweet_id: tweetId,
      tweet_text: tweetData.text,
      tweet_images: tweetData.images,
      original_decision: originalDecision,
      original_reason: cached?.reason || "unknown",
      original_confidence: cached?.confidence || 0.5,
      corrected_decision: correctedDecision,
      user_reason: userReason,
      timestamp: new Date().toISOString(),
    };

    sendFeedback(feedbackPayload);
    state.feedbackSent.add(tweetId);
  }

  async function sendFeedback(payload) {
    try {
      const response = await fetch(`${CONFIG.SERVER_URL}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(`Server responded with ${response.status}`);
      }

      log(`Feedback sent for tweet ${payload.tweet_id}`);
    } catch (error) {
      log("Failed to send feedback:", error);
    }
  }

  function markFeedbackSubmitted(container) {
    container.innerHTML = '<span class="tcf-feedback-submitted">Thanks!</span>';
  }

  function addFeedbackToVisibleTweet(cellElement, tweetId) {
    const article = cellElement.querySelector(SELECTORS.tweetArticle);
    if (!article || article.querySelector(".tcf-visible-feedback")) return;

    // Skip if feedback already sent
    if (state.feedbackSent.has(tweetId)) return;

    // Make article position relative if not already
    const computedStyle = window.getComputedStyle(article);
    if (computedStyle.position === "static") {
      article.style.position = "relative";
    }

    const feedbackWidget = document.createElement("div");
    feedbackWidget.className = "tcf-visible-feedback";
    feedbackWidget.dataset.tweetId = tweetId;

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "tcf-feedback-toggle";
    toggleBtn.title = "Provide feedback";
    toggleBtn.innerHTML = ICONS.feedback;

    const popover = document.createElement("div");
    popover.className = "tcf-feedback-popover tcf-hidden-popover";
    popover.innerHTML = `<span class="tcf-popover-title">Should this be hidden?</span>`;
    popover.appendChild(createFeedbackButtons(tweetId, false));

    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      popover.classList.toggle("tcf-hidden-popover");
    });

    // Close popover on outside click
    document.addEventListener("click", (e) => {
      if (!feedbackWidget.contains(e.target)) {
        popover.classList.add("tcf-hidden-popover");
      }
    });

    feedbackWidget.appendChild(toggleBtn);
    feedbackWidget.appendChild(popover);
    article.appendChild(feedbackWidget);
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
        } else {
          // Add feedback widget to visible tweets
          addFeedbackToVisibleTweet(cell, tweetId);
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
      } else {
        // Add feedback widget to visible cached KEEP tweets
        addFeedbackToVisibleTweet(cellElement, tweetId);
      }
      return;
    }

    // Skip if already processing this session (not in cache yet, pending classification)
    if (state.processedIds.has(tweetId)) return;
    state.processedIds.add(tweetId);

    // Not in cache - blur and add to pending
    const text = extractTweetText(tweet);
    if (!text || text.length < 5) return;

    const images = extractImageUrls(tweet);

    // Store tweet data for potential feedback
    state.tweetData.set(tweetId, { text, images });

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
