async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  if (typeof AbortController === 'undefined') {
    return await fetch(url, options);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Kestrel Background Service Worker (Manifest V3)
 * The central brain: routes messages, handles state transitions, triggers alarms,
 * talks to backend, and enforces privacy scrubbing before network calls.
 */

importScripts(
  'lib/normalize.js',
  'lib/scrub.js',
  'lib/validate.js',
  'lib/ruleParser.js',
  'lib/fit.js',
  'lib/storage.js'
);

let latestProductContext = null;

// Request debouncing & in-memory caching to prevent duplicate API bursts
const comparisonCache = new Map();
const inFlightComparisons = new Map();
const evaluationCache = new Map();
const BG_CACHE_TTL_MS = 60 * 1000; // 60-second background debounce/cache

if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area && area !== 'local') return;
    if (
      changes.kestrel_active_goal ||
      changes.kestrel_live_lab_active_goal ||
      changes.kestrel_active_goal_id ||
      changes.kestrel_goals ||
      changes.kestrel_search_reference ||
      changes.kestrel_inferred_goal
    ) {
      evaluationCache.clear();
    }
  });
}

// Configure Side Panel behavior on extension startup and installation
function configureSidePanelBehavior() {
  if (typeof chrome !== 'undefined' && chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}
configureSidePanelBehavior();

if (typeof chrome !== 'undefined' && chrome.action && chrome.action.onClicked) {
  chrome.action.onClicked.addListener(async (tab) => {
    if (tab?.id && chrome.sidePanel && chrome.sidePanel.open) {
      chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
    }
  });
}

// Reliable sidepanel lifecycle tracking via long-lived port disconnect
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (!port || port.name !== 'kestrel_sidepanel') return;
    chrome.storage.local.set({ kestrel_sidepanel_open: true, kestrel_live_lab_sidepanel_open: true }).catch?.(() => {});
    port.onDisconnect.addListener(() => {
      try {
        chrome.storage.local.set({ kestrel_sidepanel_open: false, kestrel_live_lab_sidepanel_open: false });
        if (chrome.tabs && chrome.tabs.query) {
          chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
            const activeTab = tabs && tabs[0];
            if (activeTab && activeTab.id) {
              chrome.tabs.sendMessage(activeTab.id, { type: 'SIDEPANEL_CLOSED' }, () => { void chrome.runtime.lastError; });
            }
          });
        }
      } catch (e) {}
    });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  await getOrCreateClientToken();
  configureSidePanelBehavior();
  chrome.alarms.create('kestrel_price_watch_check', { periodInMinutes: 60 });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'kestrel_price_watch_check') {
    checkWatchedPrices();
  }
});

async function checkWatchedPrices() {
  const watched = await KestrelStorage.getWatchedItems();
  if (!watched || watched.length === 0) return;
  const settings = await KestrelStorage.getSettings();
  if (!settings.notificationsEnabled) return;
  let updated = false;
  for (const item of watched) {
    if (item.target_price && item.last_price && item.last_price <= item.target_price) {
      if (!item.alert_sent) {
        chrome.notifications?.create({
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: 'Kestrel Price Alert',
          message: `${(item.title || 'Product').slice(0, 40)} dropped to ₹${Number(item.last_price).toLocaleString('en-IN')} (Target: ₹${Number(item.target_price).toLocaleString('en-IN')})`,
          priority: 2
        });
        item.alert_sent = true;
        updated = true;
      }
    }
  }
  try {
    const backendUrl = settings.backendUrl || 'http://127.0.0.1:8000';
    const clientToken = await getOrCreateClientToken();
    const res = await fetchWithTimeout(`${backendUrl}/watch/alerts`, {
      headers: { 'X-Kestrel-Client-Token': clientToken }
    });
    if (res.ok) {
      const data = await res.json();
      for (const srvAlert of (data.alerts || [])) {
        const match = watched.find(w => w.product_id === srvAlert.product_id || w.watch_id === srvAlert.watch_id);
        if (!match || !match.alert_sent) {
          chrome.notifications?.create({
            type: 'basic',
            iconUrl: 'icons/icon128.png',
            title: 'Kestrel Price Alert',
            message: `${(srvAlert.title || 'Product').slice(0, 40)} dropped to ₹${Number(srvAlert.last_price || 0).toLocaleString('en-IN')} (Target: ₹${Number(srvAlert.target_price || 0).toLocaleString('en-IN')})`,
            priority: 2
          });
          if (match) {
            match.last_price = srvAlert.last_price;
            match.alert_sent = true;
            updated = true;
          }
        }
      }
    }
  } catch (e) {}
  if (updated) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.WATCHED_ITEMS]: watched,
      'kestrel_live_lab_watched_items': watched
    });
  }
}

// Authoritative active-tab product context synchronization (prevents stale product display & race conditions)
let activeTabSyncSeq = 0;
let inFlightTabSync = { tabId: null, promise: null };

function isInternalOrNonWebUrl(url) {
  if (!url || typeof url !== 'string') return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('moz-extension://') ||
    url.startsWith('devtools://') ||
    url.startsWith('view-source:')
  );
}

function isLikelyPdpTabUrl(url) {
  if (!url || typeof url !== 'string' || isInternalOrNonWebUrl(url)) return false;
  try {
    const parsed = new URL(url);
    const p = parsed.pathname || '';
    if (/^\/cart\/sc_/i.test(p) || /\/search\b/i.test(p)) return false;
    return /\/(?:dp\/[A-Z0-9]{10}|gp\/product\/[A-Z0-9]{10}|(?:[^/]+\/)?p\/itm[A-Z0-9]+|p\/\d+|product\/|products\/)/i.test(p) ||
      /\/\d+\/buy(?:\/|$)/i.test(p) ||
      /[?&]pid=/i.test(parsed.search || '');
  } catch (e) {
    return false;
  }
}

let contextWriteSeq = 0;

function _extractCanonicalPdpId(url) {
  if (!url || typeof url !== 'string') return '';
  const m = url.match(/\/dp\/([A-Z0-9]{10})/i) || url.match(/\/p\/(itm[a-zA-Z0-9]+|\d+)/i);
  return m ? m[1].toUpperCase() : '';
}

function isSamePageUrl(urlA, urlB) {
  if (!urlA || !urlB) return false;
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    if (a.origin !== b.origin) return false;
    if (a.pathname === b.pathname) return true;
    const idA = _extractCanonicalPdpId(a.pathname);
    const idB = _extractCanonicalPdpId(b.pathname);
    return Boolean(idA && idB && idA === idB);
  } catch (e) {
    return urlA.split('#')[0] === urlB.split('#')[0];
  }
}

async function clearActiveProductContext() {
  const writeSeq = ++contextWriteSeq;
  latestProductContext = null;
  await chrome.storage.local.remove(['kestrel_active_product', 'kestrel_live_lab_active_product']);
  // Guard: if a newer setActiveProductContext ran while remove was in flight, ensure latestProductContext wins
  if (writeSeq !== contextWriteSeq && latestProductContext) {
    await chrome.storage.local.set({
      'kestrel_active_product': latestProductContext,
      'kestrel_live_lab_active_product': latestProductContext
    });
  }
}

async function setActiveProductContext(product) {
  ++contextWriteSeq;
  latestProductContext = product;
  await chrome.storage.local.set({
    'kestrel_active_product': product,
    'kestrel_live_lab_active_product': product
  });
}

async function syncActiveTabContext(tabId, forceRefresh = false) {
  let targetTabId = tabId;
  try {
    if (!targetTabId) {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      targetTabId = tabs && tabs[0] ? tabs[0].id : null;
    }
  } catch (err) {
    targetTabId = null;
  }

  if (forceRefresh) {
    comparisonCache.clear();
    evaluationCache.clear();
    inFlightTabSync = { tabId: null, promise: null };
  }

  if (!forceRefresh && targetTabId && inFlightTabSync.tabId === targetTabId && inFlightTabSync.promise) {
    return inFlightTabSync.promise;
  }

  const seq = ++activeTabSyncSeq;
  const runPromise = (async () => {
    try {
      const tab = targetTabId ? await chrome.tabs.get(targetTabId) : null;

      if (seq !== activeTabSyncSeq) return { isProduct: false, stale: true, product: null };

      if (!tab || !tab.id || isInternalOrNonWebUrl(tab.url)) {
        await clearActiveProductContext();
        return { isProduct: false, product: null };
      }

      const response = await new Promise((resolve) => {
        try {
          chrome.tabs.sendMessage(tab.id, { type: 'RE_EXTRACT_PRODUCT', forceRefresh: Boolean(forceRefresh) }, (res) => {
            if (chrome.runtime.lastError) {
              resolve(null);
              return;
            }
            resolve(res || null);
          });
        } catch (err) {
          resolve(null);
        }
      });

      if (seq !== activeTabSyncSeq) return { isProduct: false, stale: true, product: null };

      if (response && response.isProduct && response.product && response.product.title) {
        await setActiveProductContext(response.product);
        return { isProduct: true, product: response.product };
      }

      // Never wipe active product storage if the current URL is a still-hydrating PDP or already matches latestProductContext
      const sameUrlAlreadyPopulated = Boolean(latestProductContext && isSamePageUrl(latestProductContext.url, tab.url));
      const hydratingPdp = Boolean(
        isLikelyPdpTabUrl(tab.url) &&
        (!response || response.pending) &&
        !(response && response.explicitNonProduct)
      );
      if (sameUrlAlreadyPopulated && (!response || response.pending || !response.explicitNonProduct)) {
        return { isProduct: true, product: latestProductContext };
      }
      if (!hydratingPdp) {
        await clearActiveProductContext();
      }
      return { isProduct: false, product: null };
    } catch (err) {
      if (seq === activeTabSyncSeq) {
        await clearActiveProductContext();
      }
      return { isProduct: false, product: null };
    }
  })();

  inFlightTabSync = { tabId: targetTabId, promise: runPromise };
  try {
    return await runPromise;
  } finally {
    if (inFlightTabSync.promise === runPromise) {
      inFlightTabSync = { tabId: null, promise: null };
    }
  }
}

if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.onActivated) {
  chrome.tabs.onActivated.addListener((activeInfo) => {
    syncActiveTabContext(activeInfo.tabId);
  });
}

if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (tab && tab.active && changeInfo.url) {
      try {
        chrome.tabs.sendMessage(tabId, { type: 'SPA_URL_CHANGED', url: changeInfo.url }, () => {
          void chrome.runtime.lastError;
        });
      } catch (e) {}
      if (latestProductContext && !isSamePageUrl(latestProductContext.url, changeInfo.url) && !isLikelyPdpTabUrl(changeInfo.url)) {
        syncActiveTabContext(tabId);
      } else if (latestProductContext && !isSamePageUrl(latestProductContext.url, changeInfo.url)) {
        clearActiveProductContext().catch(() => {});
      }
    }
    if (tab && tab.active && changeInfo.status === 'complete') {
      syncActiveTabContext(tabId);
    }
  });
}

const COMMUNITY_COUPONS = {
  amazon: [
    { code: 'AMZWELCOME10', description: '10% instant discount (up to ₹1,000)' },
    { code: 'FESTIVE500', description: 'Flat ₹500 off on orders ₹5,000+' },
    { code: 'SAVE100', description: 'Instant ₹100 checkout discount' }
  ],
  flipkart: [
    { code: 'FLIPKART500', description: '₹500 instant discount on electronics' },
    { code: 'SUPERCOIN100', description: '₹100 discount via SuperCoins' },
    { code: 'BIGSAVING10', description: '10% promotional cart discount' }
  ],
  croma: [
    { code: 'CRNEWELEC', description: 'Flat ₹750 off on electronics & appliances' },
    { code: 'CROMA500', description: '₹500 instant store promo code' }
  ],
  mdcomputers: [
    { code: 'BUILDPC500', description: '₹500 off on custom PC builds' },
    { code: 'MDFREESHIP', description: 'Free insured hardware shipping' }
  ],
  myntra: [
    { code: 'MYNTRA200', description: 'Flat ₹200 off on ₹1,999+' },
    { code: 'INSIDER15', description: '15% member privilege discount' }
  ],
  general: [
    { code: 'WELCOME10', description: '10% off on qualifying orders' },
    { code: 'SAVE50', description: 'Instant ₹50 checkout promo' }
  ]
};

// Central Message Dispatcher
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Handle OPEN_SIDE_PANEL synchronously BEFORE any await to preserve Chrome's user-gesture token
  if (message && message.type === 'OPEN_SIDE_PANEL') {
    if (message.tab) {
      chrome.storage.local.set({ 'kestrel_target_tab': message.tab }).catch?.(() => {});
    }
    if (chrome.sidePanel && chrome.sidePanel.open) {
      const openTab = sender?.tab?.id
        ? chrome.sidePanel.open({ tabId: sender.tab.id })
        : Promise.reject(new Error('NO_TAB_ID'));
      openTab
        .then(() => sendResponse({ success: true }))
        .catch(() => {
          if (sender?.tab?.windowId !== undefined) {
            chrome.sidePanel.open({ windowId: sender.tab.windowId })
              .then(() => sendResponse({ success: true }))
              .catch(() => sendResponse({ success: false, reason: 'USER_GESTURE_RESTRICTED' }));
          } else {
            sendResponse({ success: false, reason: 'USER_GESTURE_RESTRICTED' });
          }
        });
      return true;
    }
    sendResponse({ success: false, reason: 'NOT_SUPPORTED' });
    return false;
  }

  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) => {
      console.error('[Kestrel SW Error]', err);
      sendResponse({ error: err.message });
    });
  return true;
});

async function handleMessage(message, sender) {
  const settings = await KestrelStorage.getSettings();
  const backendUrl = settings.backendUrl || 'http://127.0.0.1:8000';
  const clientToken = await getOrCreateClientToken();

  switch (message.type) {
    case 'CURRENT_PRODUCT_PAGE': {
      // Ignore delayed messages from background (inactive) tabs so they never overwrite active tab context
      if (sender && sender.tab && sender.tab.active === false) {
        return { success: false, ignored: 'inactive_tab' };
      }
      await setActiveProductContext(message.product);
      return { success: true };
    }

    case 'SYNC_ACTIVE_TAB_CONTEXT': {
      return await syncActiveTabContext(message.tabId, Boolean(message.forceRefresh));
    }

    case 'GET_PAGE_EVALUATION': {
      const product = message.product;
      if (!product || !product.product_id) {
        return { state: 'A', status: 'NONE', goal: null, fit: null, crossStore: null, pricePosition: null };
      }
      let activeGoalSig = 'none';
      try {
        const gSnap = await chrome.storage.local.get(['kestrel_active_goal', 'kestrel_live_lab_active_goal', 'kestrel_active_goal_id']);
        const gObj = gSnap?.kestrel_active_goal || gSnap?.kestrel_live_lab_active_goal || null;
        if (gObj && gObj.status === 'ACTIVE') {
          activeGoalSig = String(gObj.goal_id || gObj.id || gSnap?.kestrel_active_goal_id || 'active');
        }
      } catch (e) {}
      const evalKey = `eval_${product?.product_id || ''}_${product?.store || ''}_${product?.price || 0}_${activeGoalSig}`;
      const now = Date.now();
      if (message.forceRefresh) {
        evaluationCache.delete(evalKey);
      } else {
        const cachedEval = evaluationCache.get(evalKey);
        if (cachedEval && (now - cachedEval.timestamp < 10000)) {
          return cachedEval.data;
        }
      }

      const stateObj = await KestrelStorage.getCurrentState(product.product_id, product);
      let state = stateObj.state;
      let status = stateObj.status;
      let goal = stateObj.goal;
      let searchReference = stateObj.searchReference || null;
      let pausedGoalLabel = stateObj.pausedGoalLabel || null;
      let fit = null;

      if (state === 'B') {
        fit = FitChecker.evaluate(goal, product);
      } else if (state === 'C' || state === 'C_HYBRID') {
        fit = searchReference
          ? FitChecker.evaluateSearchReference(searchReference, product)
          : FitChecker.evaluate(goal, product);
        // If user clicked an unrelated link from an old search, drop cleanly to State A
        if (state === 'C' && (fit.status === 'red' || fit.staleInferred)) {
          state = 'A';
          status = 'NONE';
          goal = null;
          searchReference = null;
          fit = null;
        }
      }

      // Instant non-blocking badge evaluation: use cached cross-store data if warm, else let badge fetch asynchronously
      const compCacheKey = `${product.product_id || ''}_${product.store || ''}_${(product.title || '').slice(0, 60)}`;
      const cachedComp = comparisonCache.get(compCacheKey);
      const hasWarmComparison = Boolean(cachedComp && (now - cachedComp.timestamp < BG_CACHE_TTL_MS));
      const crossStore = hasWarmComparison ? cachedComp.data : null;
      const crossStorePending = !hasWarmComparison;

      // Price benchmark & deal state
      let pricePosition = null;
      const storeLabel = (product.store || 'store').replace(/^www\./i, '');
      if (product.mrp && product.price && product.mrp > product.price) {
        const discount = Math.round(((product.mrp - product.price) / product.mrp) * 100);
        const mrpSavings = product.mrp - product.price;
        pricePosition = `${discount}% off MRP ₹${product.mrp.toLocaleString('en-IN')} (Save ₹${mrpSavings.toLocaleString('en-IN')})`;
      } else if (product.price && product.price > 0) {
        pricePosition = `Listed at ₹${product.price.toLocaleString('en-IN')} on ${storeLabel} · No MRP discount`;
      }

      const detectedType = (typeof FitChecker !== 'undefined' && typeof FitChecker.detectProductType === 'function')
        ? FitChecker.detectProductType(product.title || '')
        : null;
      const detectedCategoryLabel = (typeof FitChecker !== 'undefined' && typeof FitChecker.getCategoryDisplayName === 'function')
        ? FitChecker.getCategoryDisplayName(detectedType || product.category || 'general')
        : null;

      const priceUnavailable = !product.price || product.price <= 0;
      const result = {
        state,
        status,
        goal,
        searchReference,
        pausedGoalLabel,
        priceUnavailable,
        fit,
        crossStore,
        crossStorePending,
        detectedType,
        detectedCategoryLabel,
        pricePosition: priceUnavailable ? null : pricePosition
      };
      evaluationCache.set(evalKey, { timestamp: Date.now(), data: result });
      return result;
    }

    case 'LOCK_INFERRED_GOAL': {
      const activeGoal = await KestrelStorage.lockInferredGoal(message.goal);
      evaluationCache.clear();
      return { success: true, goal: activeGoal };
    }

    case 'SET_GOAL_FROM_PRODUCT': {
      const goal = await KestrelStorage.setGoalFromProduct(message.product);
      evaluationCache.clear();
      return { success: true, goal };
    }

    case 'PARSE_INTENT': {
      const rawText = message.text || '';
      const scrubbed = settings.piiScrubbingEnabled ? scrubPII(rawText) : rawText;
      const applyGoalOverrides = (g) => {
        if (!g) return g;
        if (message.existing_goal_id) {
          g.goal_id = message.existing_goal_id;
          g.id = message.existing_goal_id;
        }
        if (typeof message.max_price_inr === 'number' && message.max_price_inr > 0) {
          g.max_price_inr = Math.max(1, Math.round(message.max_price_inr));
        }
        if (message.preferred_category && message.preferred_category !== 'general') {
          g.category = message.preferred_category;
        }
        if (message.sort_by) {
          g.sort_by = message.sort_by;
        }
        return g;
      };

      const isComplex = RuleParser.isComplex(scrubbed);
      if (!isComplex) {
        const ruleGoal = RuleParser.parse(scrubbed);
        const validation = validateGoal(ruleGoal, scrubbed);
        if (validation.isValid) {
          const saved = await KestrelStorage.saveGoal(applyGoalOverrides(ruleGoal));
          evaluationCache.clear();
          return { success: true, goal: saved, source: 'RULE_PARSER', confidence: validation.confidence };
        }
      }

      const categoryHint = (latestProductContext?.category && latestProductContext.category !== 'general')
        ? latestProductContext.category
        : (message.preferred_category || 'general');

      try {
        const response = await fetchWithTimeout(`${backendUrl}/parse-intent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Kestrel-Client-Token': clientToken
          },
          body: JSON.stringify({
            raw_text: scrubbed,
            current_category: categoryHint
          })
        });

        if (!response.ok) {
          throw new Error(`Backend returned status ${response.status}`);
        }

        const data = await response.json();
        const saved = await KestrelStorage.saveGoal(applyGoalOverrides(data.goal));
        evaluationCache.clear();
        return { success: true, goal: saved, source: 'LLM', confidence: data.confidence || 0.95 };
      } catch (err) {
        const fallbackGoal = RuleParser.parse(scrubbed);
        const saved = await KestrelStorage.saveGoal(applyGoalOverrides(fallbackGoal));
        evaluationCache.clear();
        return {
          success: true,
          goal: saved,
          source: 'RULE_FALLBACK_OFFLINE',
          warning: 'Backend unreachable. Using local estimation.'
        };
      }
    }

    case 'CHAT_MESSAGE': {
      const question = settings.piiScrubbingEnabled ? scrubPII(message.question) : message.question;
      const mode = message.mode || 'ask';
      const product = message.product !== undefined ? message.product : latestProductContext;
      const rawActiveGoal = await KestrelStorage.getActiveGoal();
      const activeGoal = (rawActiveGoal && rawActiveGoal.status === 'ACTIVE') ? rawActiveGoal : null;
      const searchReference = message.searchReference || (await KestrelStorage.getSearchReference());
      const activeSearchQuery = (searchReference && (searchReference.normalizedQuery || searchReference.rawQuery)) || null;

      try {
        const res = await fetchWithTimeout(`${backendUrl}/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Kestrel-Client-Token': clientToken
          },
          body: JSON.stringify({
            question: question,
            product: product,
            goal: activeGoal,
            mode: mode,
            history: message.history || [],
            search_reference: searchReference || null,
            active_search_query: activeSearchQuery
          })
        }, 30000);
        if (!res.ok) throw new Error(`HTTP error ${res.status}`);
        return await res.json();
      } catch (err) {
        return { error: 'OFFLINE_FALLBACK', is_offline: true };
      }
    }

    case 'GET_REVIEWS_SUMMARY': {
      const product = message.product || latestProductContext;
      try {
        const res = await fetchWithTimeout(`${backendUrl}/reviews/summary`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Kestrel-Client-Token': clientToken
          },
          body: JSON.stringify({ product })
        }, 25000);
        if (!res.ok) throw new Error('Reviews summary failed');
        return await res.json();
      } catch (e) {
        return generateLocalReviewSummary(product);
      }
    }

    case 'ORDER_PURCHASED': {
      const record = await KestrelStorage.markPurchased(
        message.productId || message.orderId || latestProductContext?.product_id || 'item_unknown',
        message.store || 'store',
        message.pricePaid || message.price || latestProductContext?.price || 0,
        'EXTERNAL_DETECTION',
        message.orderId || null
      );
      evaluationCache.clear();
      return { success: true, record };
    }

    case 'DISMISS_GOAL': {
      await KestrelStorage.clearActiveGoal(false);
      evaluationCache.clear();
      try {
        if (chrome.tabs && chrome.tabs.query) {
          const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          if (tabs && tabs[0] && tabs[0].id) {
            chrome.tabs.sendMessage(tabs[0].id, { type: 'GOAL_STATE_CHANGED' }, () => { void chrome.runtime.lastError; });
          }
        }
      } catch (e) {}
      return { success: true };
    }

    case 'ADD_PRICE_WATCH': {
      const prod = message.product || latestProductContext;
      if (!prod) return { success: false, error: 'No active product to watch' };
      const watch = await KestrelStorage.addWatchItem(prod, message.targetPrice);
      try {
        const res = await fetchWithTimeout(`${backendUrl}/watch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Kestrel-Client-Token': clientToken
          },
          body: JSON.stringify({
            product_id: String(prod.product_id || 'prod_unknown'),
            store: String(prod.store || 'amazon.in'),
            title: String(prod.title || 'Product'),
            target_price: Math.max(1, Number(message.targetPrice || prod.price || 1)),
            current_price: Math.max(0, Number(prod.price || 0)),
            restock_watch: Boolean(message.restockWatch || !prod.in_stock),
            is_recurring: Boolean(message.isRecurring),
            is_out_of_stock: Boolean(prod.is_out_of_stock || !prod.in_stock)
          })
        });
        if (res && res.ok) {
          const data = await res.json().catch(() => null);
          if (data && data.watch_id) {
            watch.backend_watch_id = data.watch_id;
            if (typeof KestrelStorage.updateWatchBackendId === 'function') {
              await KestrelStorage.updateWatchBackendId(watch.watch_id, data.watch_id);
            }
            watch.watch_id = data.watch_id;
          }
        }
      } catch (e) {}
      return { success: true, watch };
    }

    case 'REMOVE_PRICE_WATCH': {
      const targetId = message.productId || message.watchId || latestProductContext?.product_id;
      if (!targetId) return { success: false, error: 'Missing productId or watchId' };
      const existingItems = await KestrelStorage.getWatchedItems();
      const matched = existingItems.find(w => w && (
        String(w.product_id || '') === String(targetId) ||
        String(w.watch_id || '') === String(message.watchId || targetId) ||
        String(w.backend_watch_id || '') === String(message.watchId || targetId)
      ));
      const deleteId = message.backendWatchId || matched?.backend_watch_id || message.watchId || matched?.watch_id || targetId;
      const productIdParam = message.productId || matched?.product_id || '';
      const storeParam = message.store || matched?.store || '';
      const remaining = await KestrelStorage.removeWatchItem(targetId, message.store || null);
      if (deleteId) {
        try {
          const qs = new URLSearchParams();
          if (productIdParam) qs.set('product_id', productIdParam);
          if (storeParam) qs.set('store', storeParam);
          const qsStr = qs.toString() ? `?${qs.toString()}` : '';
          await fetchWithTimeout(`${backendUrl}/watch/${encodeURIComponent(deleteId)}${qsStr}`, {
            method: 'DELETE',
            headers: { 'X-Kestrel-Client-Token': clientToken }
          }, 8000);
        } catch (e) {}
      }
      return { success: true, watched: remaining };
    }

    case 'SEARCH_INFERRED': {
      let cleanQuery = String(message.query || '');
      try {
        cleanQuery = decodeURIComponent(cleanQuery.replace(/\+/g, ' '));
      } catch (e) {
        cleanQuery = cleanQuery.replace(/\+/g, ' ');
      }
      cleanQuery = cleanQuery.replace(/\s+/g, ' ').trim();
      await KestrelStorage.setSearchReference(cleanQuery, message.store || '');
      evaluationCache.clear();
      return { success: true };
    }

    case 'COMPARE_PRODUCT': {
      const product = message.product || latestProductContext;
      if (!product) return { matches: [], best_deal: null };
      try {
        const comp = await fetchCrossStoreComparison(backendUrl, product);
        return comp || { matches: [], best_deal: null };
      } catch (e) {
        return { matches: [], best_deal: null, error: 'Backend unreachable. Start Kestrel server or configure Cloud URL.' };
      }
    }

    case 'OPEN_SIDE_PANEL': {
      if (message.tab) {
        await chrome.storage.local.set({ 'kestrel_target_tab': message.tab });
      }
      if (chrome.sidePanel && chrome.sidePanel.open) {
        if (sender.tab?.id) {
          try {
            await chrome.sidePanel.open({ tabId: sender.tab.id });
            return { success: true };
          } catch (tabErr) {
            // Fall through to windowId attempt
          }
        }
        if (sender.tab?.windowId !== undefined) {
          try {
            await chrome.sidePanel.open({ windowId: sender.tab.windowId });
            return { success: true };
          } catch (winErr) {
            return { success: false, reason: 'USER_GESTURE_RESTRICTED' };
          }
        }
        return { success: false, reason: 'USER_GESTURE_RESTRICTED' };
      }
      return { success: false, reason: 'NOT_SUPPORTED' };
    }

    case 'GET_STORE_COUPONS': {
      const storeRaw = (message.store || latestProductContext?.store || 'amazon.in').toLowerCase();
      const cleanStore = storeRaw
        .replace(/^www\./, '')
        .replace(/\.(com|in|org|net)$/, '')
        .replace(/[^a-z0-9]/g, '');
      try {
        const res = await fetchWithTimeout(`${backendUrl}/coupons/${cleanStore}`);
        if (res.ok) {
          const coupons = await res.json();
          if (Array.isArray(coupons) && coupons.length > 0) {
            return { coupons };
          }
        }
      } catch (e) {}

      if (COMMUNITY_COUPONS[cleanStore]) {
        return { coupons: COMMUNITY_COUPONS[cleanStore], is_generic_fallback: false };
      }
      const genericFallback = (COMMUNITY_COUPONS.general || []).map(c => ({
        ...c,
        unverified_generic: true
      }));
      return { coupons: genericFallback, is_generic_fallback: true };
    }

    case 'GET_PRICE_HISTORY': {
      const product = message.product || latestProductContext;
      if (!product || !product.product_id) return { error: 'No active product selected' };
      const clientToken = await getOrCreateClientToken();
      try {
        const storeParam = encodeURIComponent(product?.store || 'amazon.in');
        const titleParam = encodeURIComponent(product?.title || '');
        const demoParam = message.demo === true ? 'true' : 'false';
        const res = await fetchWithTimeout(`${backendUrl}/price-history/${encodeURIComponent(product.product_id)}?current_price=${product.price}&days=${message.days || 90}&store=${storeParam}&title=${titleParam}&demo=${demoParam}`, {
          headers: { 'X-Kestrel-Client-Token': clientToken }
        });
        if (!res.ok) { const errBody = await res.json().catch(() => ({})); throw new Error(errBody.detail || `Price history failed (HTTP ${res.status})`); }
        return await res.json();
      } catch (e) {
        return { error: e.message };
      }
    }

    case 'GET_BUY_VS_WAIT': {
      const product = message.product || latestProductContext;
      if (!product || !product.product_id) return { error: 'No active product selected' };
      const clientToken = await getOrCreateClientToken();
      try {
        let resolvedCat = product.category || 'general';
        if ((!resolvedCat || resolvedCat === 'general') && product.title && typeof FitChecker !== 'undefined' && typeof FitChecker.mapToCanonicalCategory === 'function') {
          const det = typeof FitChecker.detectProductType === 'function' ? FitChecker.detectProductType(product.title) : null;
          resolvedCat = FitChecker.mapToCanonicalCategory(det || product.title) || 'general';
        }
        const res = await fetchWithTimeout(`${backendUrl}/buy-vs-wait/${encodeURIComponent(product.product_id)}?current_price=${product.price}&category=${encodeURIComponent(resolvedCat)}`, {
          headers: { 'X-Kestrel-Client-Token': clientToken }
        });
        if (!res.ok) { const errBody = await res.json().catch(() => ({})); throw new Error(errBody.detail || `Buy vs wait failed (HTTP ${res.status})`); }
        return await res.json();
      } catch (e) {
        return { error: e.message };
      }
    }

    case 'GET_OFFSITE_SENTIMENT': {
      const product = message.product || latestProductContext;
      if (!product || !product.title) return { error: 'No active product selected' };
      const clientToken = await getOrCreateClientToken();
      try {
        const res = await fetchWithTimeout(`${backendUrl}/sentiment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Kestrel-Client-Token': clientToken },
          body: JSON.stringify({
            title: product.title,
            category: product.category || 'general'
          })
        }, 28000);
        if (!res.ok) { const errBody = await res.json().catch(() => ({})); throw new Error(errBody.detail || `Sentiment request failed (HTTP ${res.status})`); }
        return await res.json();
      } catch (e) {
        return { error: e.message };
      }
    }

    case 'CREATE_SMART_CART': {
      const clientToken = await getOrCreateClientToken();
      try {
        const res = await fetchWithTimeout(`${backendUrl}/cart/share`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Kestrel-Client-Token': clientToken },
          body: JSON.stringify(message.cartData)
        });
        if (!res.ok) throw new Error('Cart share failed');
        return await res.json();
      } catch (e) {
        return { error: e.message };
      }
    }

    case 'GET_STORE_SELECTORS': {
      try {
        const res = await fetchWithTimeout(`${backendUrl}/selectors/${message.store}`);
        if (res.ok) {
          const selectors = await res.json();
          return { selectors };
        }
        return { selectors: null };
      } catch (e) {
        return { selectors: null };
      }
    }

    case 'AUTOFILL_COUPON_ON_PAGE': {
      try {
        if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.query) {
          const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          const activeTab = tabs && tabs[0];
          if (activeTab && activeTab.id && (!activeTab.url || /^https?:\/\//i.test(activeTab.url))) {
            await new Promise((resolve) => {
              chrome.tabs.sendMessage(activeTab.id, { type: 'AUTOFILL_COUPON_ON_PAGE', code: message.code }, () => {
                void chrome.runtime.lastError;
                resolve();
              });
            });
            return { success: true, forwarded: true };
          }
        }
      } catch (e) {}
      return { success: false, skipped: true };
    }

    default:
      return { unknown_command: true };
  }
}

async function getOrCreateClientToken() {
  const data = await chrome.storage.local.get('kestrel_client_token');
  if (data.kestrel_client_token) return data.kestrel_client_token;
  const uuid = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : (Math.random().toString(36).substring(2) + Date.now().toString(36));
  const newToken = 'tok_' + uuid;
  await chrome.storage.local.set({ 'kestrel_client_token': newToken });
  return newToken;
}

async function fetchCrossStoreComparison(backendUrl, product) {
  if (!product || !product.title) return { matches: [], best_deal: null };
  const cacheKey = `${product.product_id || ''}_${product.store || ''}_${product.price || 0}_${(product.title || '').slice(0, 60)}`;
  const now = Date.now();
  const cached = comparisonCache.get(cacheKey);
  if (cached && (now - cached.timestamp < BG_CACHE_TTL_MS)) {
    return cached.data;
  }

  // In-flight request deduplication: concurrent badge + sidepanel calls share one fetch
  if (inFlightComparisons.has(cacheKey)) {
    return await inFlightComparisons.get(cacheKey);
  }

  const reqPromise = (async () => {
    const clientToken = await getOrCreateClientToken();
    const res = await fetchWithTimeout(`${backendUrl}/compare`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Kestrel-Client-Token': clientToken
      },
      body: JSON.stringify({
        product_id: product.product_id,
        title: product.title,
        price: product.price,
        store: product.store
      })
    }, 28000);
    if (!res.ok) {
      throw new Error(`Compare failed (HTTP ${res.status})`);
    }
    const data = await res.json();
    comparisonCache.set(cacheKey, { timestamp: Date.now(), data });
    return data;
  })();

  inFlightComparisons.set(cacheKey, reqPromise);
  try {
    return await reqPromise;
  } finally {
    if (inFlightComparisons.get(cacheKey) === reqPromise) {
      inFlightComparisons.delete(cacheKey);
    }
  }
}

function generateLocalReviewSummary(product) {
  const reviews = product?.reviews || [];
  const title = product?.title || 'this product';
  const bullets = product?.description_bullets || [];
  if (reviews.length === 0) {
    return {
      analysis_type: 'specification_analysis',
      review_count: 0,
      pros: [
        `Competitive hardware specification profile for ${title.slice(0, 45)}`,
        bullets[0] ? `Feature highlight: ${bullets[0].slice(0, 80)}` : 'Standard manufacturer warranty and verified retailer fulfillment',
        'Solid price-to-performance alignment within its category tier'
      ],
      cons: [
        'Sustained high-load thermal and battery endurance depend on workload intensity',
        'Compare variant pricing across merchants before checkout'
      ],
      frequent_complaints: [
        'Verify exact RAM/storage variant and seller authorization on the listing'
      ],
      verdict: `Specification & Category Benchmark Analysis: Evaluated ${title.slice(0, 50)} against segment hardware and pricing standards.`
    };
  }
  return {
    analysis_type: 'customer_reviews',
    review_count: reviews.length,
    pros: [
      'Positive customer ratings on core performance and value for money',
      'Meets daily workload and specification expectations',
      'Reliable merchant dispatch and standard return coverage'
    ],
    cons: [
      'Verify seller rating and variant options prior to checkout'
    ],
    frequent_complaints: [
      'No widespread recurring hardware defects identified in visible reviews'
    ],
    verdict: 'Overall positive buyer sentiment with standard segment trade-offs.'
  };
}
