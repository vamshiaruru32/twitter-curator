/**
 * Twitter Content Filter - Background Service Worker (v2)
 *
 * Handles cache cleanup and stats management.
 */

const CACHE_MAX_AGE_DAYS = 7;

// Clean up old cache entries
async function cleanupCache() {
  try {
    const result = await chrome.storage.local.get("tweetCache");
    if (!result.tweetCache) return;

    const entries = JSON.parse(result.tweetCache);
    const now = Date.now();
    const maxAge = CACHE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
    let cleaned = 0;

    const cleanedEntries = {};
    for (const [id, data] of Object.entries(entries)) {
      if (now - data.timestamp < maxAge) {
        cleanedEntries[id] = data;
      } else {
        cleaned++;
      }
    }

    if (cleaned > 0) {
      await chrome.storage.local.set({ tweetCache: JSON.stringify(cleanedEntries) });
      console.log(`[TCF Background] Cleaned ${cleaned} expired cache entries`);
    }
  } catch (error) {
    console.error("[TCF Background] Cache cleanup error:", error);
  }
}

// Get cache stats
async function getCacheStats() {
  try {
    const result = await chrome.storage.local.get("tweetCache");
    if (!result.tweetCache) return { size: 0, entries: 0 };

    const entries = JSON.parse(result.tweetCache);
    const count = Object.keys(entries).length;
    const size = new Blob([result.tweetCache]).size;

    return { entries: count, sizeKB: Math.round(size / 1024) };
  } catch (error) {
    return { entries: 0, sizeKB: 0 };
  }
}

// Clear all cache
async function clearCache() {
  try {
    await chrome.storage.local.remove("tweetCache");
    console.log("[TCF Background] Cache cleared");
    return true;
  } catch (error) {
    console.error("[TCF Background] Failed to clear cache:", error);
    return false;
  }
}

// Reset stats
async function resetStats() {
  try {
    await chrome.storage.local.set({ stats: { shown: 0, filtered: 0 } });
    return true;
  } catch (error) {
    return false;
  }
}

// Listen for messages from content script or popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_STATS") {
    chrome.storage.local.get("stats").then((result) => {
      sendResponse(result.stats || { shown: 0, filtered: 0 });
    });
    return true; // Async response
  } else if (message.type === "GET_CACHE_STATS") {
    getCacheStats().then(sendResponse);
    return true;
  } else if (message.type === "CLEAR_CACHE") {
    clearCache().then((success) => sendResponse({ success }));
    return true;
  } else if (message.type === "RESET_STATS") {
    resetStats().then((success) => sendResponse({ success }));
    return true;
  }
});

// Clean up cache on browser startup
chrome.runtime.onStartup.addListener(() => {
  console.log("[TCF Background] Browser started, cleaning cache...");
  cleanupCache();
  resetStats();
});

// Clean up cache when extension is installed/updated
chrome.runtime.onInstalled.addListener(() => {
  console.log("[TCF Background] Extension installed/updated, cleaning cache...");
  cleanupCache();
});

console.log("[TCF Background] Service worker initialized (v2)");
