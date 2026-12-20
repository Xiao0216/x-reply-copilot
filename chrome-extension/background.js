'use strict';

function configureSidePanelBehavior() {
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

configureSidePanelBehavior();

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanelBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanelBehavior();
});

function getSessionStorage() {
  return chrome.storage && chrome.storage.session ? chrome.storage.session : chrome.storage.local;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'HUSH_PICK_TWEET') {
    const tabId = sender && sender.tab ? sender.tab.id : undefined;
    const record = {
      ...(message.payload || {}),
      tabId: tabId || null,
      pickedAt: Date.now(),
      autoGenerate: true,
    };

    // Open side panel immediately in the message turn to preserve user gesture where supported.
    if (tabId && chrome.sidePanel && typeof chrome.sidePanel.open === 'function') {
      try {
        chrome.sidePanel.open({ tabId }).catch(() => {});
      } catch (_err) {
        // Ignore if browser rejects gesture; user can still click toolbar icon.
      }
    }

    const store = getSessionStorage();
    store
      .set({ latestTweet: record })
      .then(() => {
        // Notify already-open side panel; ignore error if side panel is still mounting.
        try {
          const maybePromise = chrome.runtime.sendMessage({
            type: 'HUSH_TWEET_UPDATED',
            payload: record,
          });
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } catch (_err) {
          // Side panel will read latestTweet from storage.session on mount.
        }
        sendResponse({ ok: true });
      })
      .catch((err) => {
        sendResponse({ ok: false, reason: String(err && err.message ? err.message : err) });
      });

    return true;
  }

  return false;
});
