/**
 * Twitter Content Filter - Popup Script (v2)
 */

const SERVER_URL = "http://localhost:5555";

async function checkServerStatus() {
  const statusDot = document.getElementById("status-dot");
  const statusText = document.getElementById("status-text");

  try {
    const response = await fetch(`${SERVER_URL}/health`);
    if (response.ok) {
      statusDot.className = "status-dot online";
      statusText.textContent = "Server running";
      return true;
    }
  } catch (e) {
    // Server not available
  }

  statusDot.className = "status-dot offline";
  statusText.textContent = "Server offline";
  return false;
}

async function loadStats() {
  try {
    const stats = await chrome.runtime.sendMessage({ type: "GET_STATS" });

    const shown = stats.shown || 0;
    const filtered = stats.filtered || 0;
    const total = shown + filtered;
    const rate = total > 0 ? Math.round((filtered / total) * 100) : 0;

    document.getElementById("tweets-shown").textContent = shown;
    document.getElementById("tweets-filtered").textContent = filtered;
    document.getElementById("filter-rate").textContent = `${rate}%`;
  } catch (e) {
    console.error("Failed to load stats:", e);
  }
}

document.getElementById("help-link").addEventListener("click", (e) => {
  e.preventDefault();
  alert(
    "To start the server:\n\n" +
    "1. Open Terminal\n" +
    "2. Navigate to the project: cd twitter_curator/server\n" +
    "3. Run: ./run.sh\n\n" +
    "Make sure Claude Code is authenticated first!"
  );
});

// Initialize
checkServerStatus();
loadStats();

// Refresh status every 5 seconds
setInterval(checkServerStatus, 5000);
// Refresh stats every 3 seconds
setInterval(loadStats, 3000);
