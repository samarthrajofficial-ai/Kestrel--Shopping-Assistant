/**
 * Kestrel Side Panel Controller
 * Coordinates dedicated Ask (Product Q&A) and Find (Market Discovery) LLM workspaces,
 * Target Criteria Management, Multi-Merchant Price Matrix, Review Intelligence,
 * Price Telemetry, and Order Monitoring.
 */

let activeProduct = null;
let lastCompareMatches = [];
let lastRenderedCompareKey = '';
let inFlightCompareKey = '';
let lastCompareRendered = false;
let lastRenderedReviewsKey = '';
let inFlightReviewsKey = '';
let lastReviewsRendered = false;
let lastRenderedIntelKey = '';
let inFlightIntelKey = '';
let lastIntelRendered = false;
let lastRefreshedProductSig = '';
let lastContextSignature = '';
let activeGoal = null;
let activeSearchReference = null;
let currentStateObj = null;
let askConversationHistory = [];
let isGoalFormDirty = false;
let isGoalCategoryManuallyChanged = false;
let lastRenderedGoalId = null;
let isCreatingCustomGoal = false;
let lastParsedBudgetPhrase = '';
let consecutiveHealthFailures = 0;
let hasShownApiOnline = false;
let loadedStoreCoupons = [];
let lastCouponsStoreKey = '';
let activeSelectedCouponMeta = null;

const RETAILER_DIRECT_PATTERNS = {
  'flipkart': 'https://www.flipkart.com/search?q=',
  'amazon': 'https://www.amazon.in/s?k=',
  'croma': 'https://www.croma.com/searchB?q=',
  'reliance': 'https://www.reliancedigital.in/search?q=',
  'tatacliq': 'https://www.tatacliq.com/search/?searchCategory=all&text=',
  'tata cliq': 'https://www.tatacliq.com/search/?searchCategory=all&text=',
  'vijaysales': 'https://www.vijaysales.com/search/',
  'vijay sales': 'https://www.vijaysales.com/search/',
  'jiomart': 'https://www.jiomart.com/search/',
  'myntra': 'https://www.myntra.com/',
  'ajio': 'https://www.ajio.com/search/?text=',
  'nykaa': 'https://www.nykaa.com/search/result/?q=',
  'meesho': 'https://www.meesho.com/search?q=',
  'bling queen': 'https://blingqueen.in/search?q=',
  'blingqueen': 'https://blingqueen.in/search?q=',
  'jewel panda': 'https://www.jewelpanda.com/search?q=',
  'jewelpanda': 'https://www.jewelpanda.com/search?q=',
  'mdcomputers': 'https://mdcomputers.in/index.php?category_id=0&route=product%2Fsearch&search=',
  'vedant': 'https://www.vedantcomputers.com/index.php?route=product/search&search=',
  'robu': 'https://robu.in/?post_type=product&s=',
  'aptronix': 'https://www.aptronixindia.com/search?type=product&q='
};

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanFallbackSearchQuery(rawTitle) {
  let t = String(rawTitle || '').trim();
  if (!t) return '';
  const gpuMatch = t.match(/\b((?:RTX|GTX)\s*\d{3,4}(?:\s*Ti|\s*Super)?|RX\s*\d{4}(?:\s*XT)?)\b/i);
  const gpuTok = gpuMatch ? gpuMatch[1].replace(/\s+/g, ' ').toUpperCase() : '';

  const tNoVram = t
    .replace(/\b\d+\s*GB\s*[-/,]?\s*(?=(?:GDDR\d*X?|VRAM|Graphics|GPU|Video\s*Memory|(?:(?:NVIDIA|GeForce|AMD|Radeon|Intel|Dedicated|Discrete)\s+){0,3}(?:RTX|GTX|RX|Arc))\b)/gi, '')
    .replace(/\b((?:RTX|GTX)\s*\d{3,4}(?:\s*(?:Ti|Super))?|RX\s*\d{4}(?:\s*(?:XT|XTX))?)\s*[-,/|]?\s*\d+\s*GB(?:\s*GDDR\d*X?)?\b/gi, '$1');
  const capMatches = Array.from(tNoVram.matchAll(/\b(\d+\s*(?:GB|TB))\b/gi)).map(m => m[1].replace(/\s+/g, '').toUpperCase());
  const variantTokens = [];
  if (gpuTok) variantTokens.push(gpuTok);
  for (const cm of capMatches) {
    if (!variantTokens.some(v => v.toLowerCase() === cm.toLowerCase())) {
      variantTokens.push(cm);
      if (variantTokens.length >= (gpuTok ? 3 : 2)) break;
    }
  }

  let base = tNoVram
    .replace(/\([^\)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(?:smartchoice|renewed|refurbished|limited\s+edition|best\s+seller|5g\s+mobile\s+phone.*$)/gi, ' ')
    .replace(/[,:|"/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const baseWords = base.split(/\s+/).slice(0, 6);
  let query = baseWords.join(' ');
  for (const vt of variantTokens) {
    const escapedVt = vt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/(\d+)(GB|TB)$/i, '$1\\s*$2');
    if (!new RegExp(`\\b${escapedVt}\\b`, 'i').test(query)) {
      query = `${query} ${vt}`.trim();
    }
  }
  return query;
}

/**
 * Resolves any URL to a direct retailer destination, eliminating Google Shopping (ibp=oshop / tbm=shop) intermediaries.
 */
function resolveDirectDestinationUrl(rawUrl, storeName = '', productTitle = '') {
  if (!rawUrl || typeof rawUrl !== 'string') return '#';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.includes('google.') || parsed.hostname.includes('googleusercontent.')) {
      for (const param of ['url', 'q', 'adurl', 'destination']) {
        const val = parsed.searchParams.get(param);
        if (val && (val.startsWith('http://') || val.startsWith('https://')) && !val.includes('google.')) {
          return val;
        }
      }
      const rawQText = productTitle || parsed.searchParams.get('q') || '';
      const qText = cleanFallbackSearchQuery(rawQText) || rawQText;
      const encodedQ = encodeURIComponent(qText.trim());
      const sLower = (storeName || '').toLowerCase().trim();
      for (const [key, pattern] of Object.entries(RETAILER_DIRECT_PATTERNS)) {
        if (sLower.includes(key)) {
          return pattern + encodedQ;
        }
      }
      if (sLower) {
        return `https://duckduckgo.com/?q=%5C${encodeURIComponent(storeName + ' ' + qText)}`;
      }
      return `https://www.amazon.in/s?k=${encodedQ}`;
    }
  } catch (e) {}
  return rawUrl;
}

let kestrelSidepanelPort = null;

function _markSidepanelClosed() {
  try {
    chrome.storage.local.set({ kestrel_sidepanel_open: false, kestrel_live_lab_sidepanel_open: false });
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
      const activeTab = tabs && tabs[0] ? tabs[0] : null;
      if (activeTab && activeTab.id) {
        chrome.tabs.sendMessage(activeTab.id, { type: 'SIDEPANEL_CLOSED' }).catch?.(() => {});
      }
    });
  } catch (e) {}
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.connect === 'function') {
      kestrelSidepanelPort = chrome.runtime.connect({ name: 'kestrel_sidepanel' });
    }
    await chrome.storage.local.set({ kestrel_sidepanel_open: true, kestrel_live_lab_sidepanel_open: true });
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const activeTab = tabs && tabs[0] ? tabs[0] : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (activeTab && activeTab.id) {
      chrome.tabs.sendMessage(activeTab.id, { type: 'SIDEPANEL_OPENED' }).catch(() => {});
    }
  } catch (e) {}

  setupThemeToggle();
  setupRefreshButton();
  setupBackendStatus();
  setupTabs();
  setupChat();
  setupGoalEditor();
  setupReviews();
  setupSmartCartShare();
  setupCouponStacker();
  setupTrackerView();
  await refreshContext();
  await syncMonitorToggleState();

  try {
    const targetTabData = await chrome.storage.local.get(['kestrel_target_tab', 'kestrel_live_lab_target_tab']);
    const tTab = targetTabData.kestrel_target_tab || targetTabData.kestrel_live_lab_target_tab;
    if (tTab) {
      switchTab(tTab === 'tab-chat' ? 'tab-ask' : tTab);
      await chrome.storage.local.remove(['kestrel_target_tab', 'kestrel_live_lab_target_tab']);
    }
  } catch (e) {}

  let activeSyncSeq = 0;

  async function resolveActiveTabId(explicitTabId = null) {
    if (explicitTabId) return explicitTabId;
    try {
      const currentTabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (currentTabs && currentTabs[0] && currentTabs[0].id) return currentTabs[0].id;
    } catch (e) {}
    try {
      const focusedTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (focusedTabs && focusedTabs[0] && focusedTabs[0].id) return focusedTabs[0].id;
    } catch (e) {}
    return null;
  }

  async function syncActiveTabAndRefresh(tabId = null) {
    const seq = ++activeSyncSeq;
    try {
      const targetTabId = await resolveActiveTabId(tabId);
      if (targetTabId) {
        const syncRes = await new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage({ type: 'SYNC_ACTIVE_TAB_CONTEXT', tabId: targetTabId }, (res) => {
              void chrome.runtime.lastError;
              resolve(res || null);
            });
          } catch (err) {
            resolve(null);
          }
        });

        // Direct fallback if background sync could not hydrate an already-open PDP
        if (!syncRes || !syncRes.isProduct) {
          const directRes = await new Promise((resolve) => {
            try {
              chrome.tabs.sendMessage(targetTabId, { type: 'RE_EXTRACT_PRODUCT', forceRefresh: false }, (res) => {
                void chrome.runtime.lastError;
                resolve(res || null);
              });
            } catch (err) {
              resolve(null);
            }
          });
          if (directRes && directRes.isProduct && directRes.product && directRes.product.title) {
            await new Promise((resolve) => {
              try {
                chrome.runtime.sendMessage({ type: 'CURRENT_PRODUCT_PAGE', product: directRes.product }, () => {
                  void chrome.runtime.lastError;
                  resolve();
                });
              } catch (err) {
                resolve();
              }
            });
          }
        }
      }
    } catch (e) {}

    if (seq === activeSyncSeq) {
      await refreshContext();
      await syncMonitorToggleState();
    }
  }

  await syncActiveTabAndRefresh();

  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.onActivated) {
    chrome.tabs.onActivated.addListener((activeInfo) => {
      syncActiveTabAndRefresh(activeInfo.tabId);
    });
  }

  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (tab && tab.active && (changeInfo.status === 'complete' || changeInfo.url)) {
        syncActiveTabAndRefresh(tabId);
      }
    });
  }
});

window.addEventListener('beforeunload', _markSidepanelClosed);
window.addEventListener('pagehide', _markSidepanelClosed);

async function setupBackendStatus() {
  const pill = document.getElementById('backend-status-pill');
  if (pill) {
    pill.addEventListener('click', () => {
      alert('Kestrel Service Telemetry:\n\n• API Online: Connected to Kestrel Backend API for live multi-merchant search & LLM analysis.\n• Local Engine: Client-side specification evaluation, offer stacking, and order ledger active.\n\nTo start the local backend service, run "start_kestrel.bat".');
    });
  }
  await checkBackendStatus();
  setInterval(checkBackendStatus, 3500);
}

async function checkBackendStatus() {
  const pill = document.getElementById('backend-status-pill');
  if (!pill) return false;

  const data = await chrome.storage.local.get(['kestrel_settings', 'kestrel_live_lab_settings']);
  const settings = data.kestrel_settings || data.kestrel_live_lab_settings || {};
  const backendUrl = settings.backendUrl || 'http://127.0.0.1:8000';

  try {
    const ctrl = new AbortController();
    const timeoutId = setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(`${backendUrl}/health`, { signal: ctrl.signal });
    clearTimeout(timeoutId);

    if (res.ok) {
      consecutiveHealthFailures = 0;
      hasShownApiOnline = true;
      pill.style.background = 'rgba(16, 185, 129, 0.14)';
      pill.style.color = '#34d399';
      pill.style.borderColor = 'rgba(16, 185, 129, 0.3)';
      pill.innerText = 'API Online';
      pill.title = `Connected to Kestrel Backend (${backendUrl})`;
      return true;
    }
  } catch (e) {}

  consecutiveHealthFailures += 1;
  // Require 2 consecutive failures before flipping an already-online indicator to Local Engine
  if (hasShownApiOnline && consecutiveHealthFailures < 2) {
    return true;
  }

  pill.style.background = 'rgba(245, 158, 11, 0.14)';
  pill.style.color = '#fbbf24';
  pill.style.borderColor = 'rgba(245, 158, 11, 0.3)';
  pill.innerText = 'Local Engine';
  pill.title = 'Backend offline. Local evaluation active.';
  return false;
}

// Kestrel operates as a single unlocked tier — all Monitor, Intel, and AI features are enabled.

function setupRefreshButton() {
  const btn = document.getElementById('btn-refresh-context');
  btn?.addEventListener('click', async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add('spinning');
    const startedAt = Date.now();

    try {
      let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab) {
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      }
      if (tab && tab.id) {
        await new Promise((resolve) => {
          try {
            chrome.runtime.sendMessage(
              { type: 'SYNC_ACTIVE_TAB_CONTEXT', tabId: tab.id, forceRefresh: true },
              () => {
                void chrome.runtime.lastError;
                resolve();
              }
            );
          } catch (err) {
            resolve();
          }
        });
      }
      await checkBackendStatus();
      await refreshContext(true);
      const activeTab = document.querySelector('.tab-content.active');
      if (activeTab?.id === 'tab-tracker') {
        renderTrackerView();
      }
      btn.title = 'Product context synchronized';
    } catch (e) {
      await refreshContext();
    } finally {
      const elapsed = Date.now() - startedAt;
      const remaining = Math.max(0, 450 - elapsed);
      setTimeout(() => {
        btn.classList.remove('spinning');
        btn.disabled = false;
      }, remaining);
    }
  });
}

function switchTab(tabId) {
  if (!tabId) return;
  const resolvedId = tabId === 'tab-chat' ? 'tab-ask' : tabId;
  const tabBtn = document.querySelector(`.tab-btn[data-tab="${resolvedId}"]`);
  if (tabBtn) {
    tabBtn.click();
  }
}

function _productSig(p) {
  if (!p) return '';
  return `${p.product_id || ''}|${p.store || ''}|${p.price || 0}|${p.title || ''}|${p.url || ''}`;
}

function _coreSkuSig(p) {
  if (!p) return '';
  const pid = String(p.product_id || '').trim();
  const store = String(p.store || '').toLowerCase().trim();
  const price = Number(p.price || 0);
  if (pid) return `${pid}|${store}|${price}`;
  return `${String(p.title || '').trim().toLowerCase().slice(0, 60)}|${store}|${price}`;
}

chrome.storage.onChanged.addListener((changes) => {
  if (changes.kestrel_target_tab && changes.kestrel_target_tab.newValue) {
    switchTab(changes.kestrel_target_tab.newValue);
    chrome.storage.local.remove('kestrel_target_tab');
  }
  const prodChange = changes.kestrel_active_product || changes.kestrel_live_lab_active_product;
  const otherRelevant = Boolean(
    changes.kestrel_active_goal || changes.kestrel_live_lab_active_goal ||
    changes.kestrel_search_reference ||
    changes.kestrel_purchases || changes.kestrel_live_lab_purchases
  );
  if (changes.kestrel_watched_items || changes.kestrel_live_lab_watched_items) {
    syncMonitorToggleState();
    if (document.querySelector('.tab-content.active')?.id === 'tab-tracker') {
      renderWatchlistSection();
    }
  }
  if (!prodChange && !otherRelevant) return;
  if (prodChange && !otherRelevant) {
    const newSig = _productSig(prodChange.newValue);
    if (newSig === lastRefreshedProductSig) return;
  }
  refreshContext();
});

function _buildContextSignature(prod, stateObj, goal, searchRef) {
  return [
    _productSig(prod),
    stateObj?.state || '',
    goal?.goal_id || goal?.id || '',
    goal?.updated_at || '',
    goal?.status || '',
    searchRef?.normalizedQuery || '',
    searchRef?.store || ''
  ].join('||');
}

async function refreshContext(force = false) {
  const data = await chrome.storage.local.get([
    'kestrel_active_product', 'kestrel_live_lab_active_product',
    'kestrel_active_goal', 'kestrel_live_lab_active_goal',
    'kestrel_search_reference',
    'kestrel_purchases', 'kestrel_live_lab_purchases'
  ]);

  const nextProduct = data.kestrel_active_product || data.kestrel_live_lab_active_product || null;
  const rawNextGoal = data.kestrel_active_goal || data.kestrel_live_lab_active_goal || null;
  const nextGoal = (rawNextGoal && rawNextGoal.status === 'ACTIVE') ? rawNextGoal : null;
  const nextSearchRef = data.kestrel_search_reference || null;
  const nextStateObj = (typeof KestrelStorage !== 'undefined')
    ? await KestrelStorage.getCurrentState(nextProduct?.product_id, nextProduct)
    : null;

  const nextProdSig = _productSig(nextProduct);
  const nextContextSig = _buildContextSignature(nextProduct, nextStateObj, nextGoal, nextSearchRef);

  // Stop re-render storms: skip touching DOM when product, state, goal, and searchReference are unchanged
  if (!force && lastContextSignature && nextContextSig === lastContextSignature) {
    return;
  }

  const productChanged = nextProdSig !== lastRefreshedProductSig;
  const sameCoreSku = Boolean(nextProduct && activeProduct && _coreSkuSig(nextProduct) === _coreSkuSig(activeProduct));
  const reviewsNewlyHydrated = Boolean(
    sameCoreSku &&
    (activeProduct?.reviews?.length || 0) < 2 &&
    (nextProduct?.reviews?.length || 0) >= 2
  );
  if (!nextProduct || (productChanged && !sameCoreSku)) {
    isGoalFormDirty = false;
    isCreatingCustomGoal = false;
    lastParsedBudgetPhrase = '';
    lastCompareRendered = false;
    lastRenderedCompareKey = '';
    inFlightCompareKey = '';
    lastCompareMatches = [];
    lastRenderedReviewsKey = '';
    inFlightReviewsKey = '';
    lastReviewsRendered = false;
    lastRenderedIntelKey = '';
    inFlightIntelKey = '';
    lastIntelRendered = false;
    if (productChanged) askConversationHistory = [];
  } else if (sameCoreSku) {
    // Keep rendered Compare/Intel/Reviews keys aligned with updated URL/review metadata on the SAME SKU
    if (lastCompareRendered) lastRenderedCompareKey = nextProdSig;
    if (lastIntelRendered) lastRenderedIntelKey = nextProdSig;
    if (lastReviewsRendered && !reviewsNewlyHydrated) {
      lastRenderedReviewsKey = nextProdSig;
    } else if (reviewsNewlyHydrated) {
      lastReviewsRendered = false;
      lastRenderedReviewsKey = '';
    }
  }
  if (!nextProduct || !nextProduct.price) {
    const staleTbody = document.getElementById('compare-tbody');
    if (staleTbody) {
      staleTbody.innerHTML = '<tr><td colspan="4" class="text-muted" style="text-align:center; padding:14px;">No active product loaded</td></tr>';
    }
    const staleOther = document.getElementById('compare-other-retailers');
    if (staleOther) { staleOther.classList.add('hidden'); staleOther.innerHTML = ''; }
    document.getElementById('intel-sources-box')?.remove();
    const staleChips = document.getElementById('p-spec-chips');
    if (staleChips) { staleChips.classList.add('hidden'); staleChips.innerHTML = ''; }
  }

  activeProduct = nextProduct;
  activeGoal = nextGoal;
  activeSearchReference = nextSearchRef;
  currentStateObj = nextStateObj;
  lastRefreshedProductSig = nextProdSig;
  lastContextSignature = nextContextSig;

  updateProductStrip();
  await updateStatePill();
  renderGoalView();
  renderCouponStacker();
  await syncMonitorToggleState();
  await renderWatchlistSection();

  const activeTab = document.querySelector('.tab-content.active');
  if (force) {
    lastCompareRendered = false;
    lastRenderedCompareKey = '';
    lastReviewsRendered = false;
    lastRenderedReviewsKey = '';
    lastIntelRendered = false;
    lastRenderedIntelKey = '';
  }
  if (activeTab?.id === 'tab-compare') renderComparisonTable();
  if (activeTab?.id === 'tab-reviews') loadReviews(force);
  if (activeTab?.id === 'tab-intel') loadOffSiteIntel(force);
  if (activeTab?.id === 'tab-history') loadPriceHistory();
  if (activeTab?.id === 'tab-coupons') loadAvailableStoreCoupons(force);
  if (activeTab?.id === 'tab-tracker') renderTrackerView();
}

function setupThemeToggle() {
  const toggleBtn = document.getElementById('theme-toggle-btn');

  const savedTheme = localStorage.getItem('kestrel_theme');
  if (savedTheme) {
    applyTheme(savedTheme);
  } else if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(['kestrel_theme'], (data) => {
      let currentTheme = data ? data.kestrel_theme : null;
      if (!currentTheme) {
        const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        currentTheme = prefersDark ? 'dark' : 'light';
      }
      applyTheme(currentTheme);
    });
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      const isLight = document.body.classList.toggle('theme-light');
      const newTheme = isLight ? 'light' : 'dark';
      localStorage.setItem('kestrel_theme', newTheme);
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ kestrel_theme: newTheme });
      }
    });
  }
}

function applyTheme(theme) {
  if (theme === 'light') {
    document.body.classList.add('theme-light');
  } else {
    document.body.classList.remove('theme-light');
  }
}

function setupTabs() {
  const tabBtns = document.querySelectorAll('.tab-btn');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      tabBtns.forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      const targetId = btn.getAttribute('data-tab');
      document.getElementById(targetId)?.classList.add('active');

      if (targetId === 'tab-compare') {
        const curKey = _productSig(activeProduct);
        if (curKey !== lastRenderedCompareKey) renderComparisonTable();
      }
      if (targetId === 'tab-reviews') {
        const curKey = _productSig(activeProduct);
        if (curKey !== lastRenderedReviewsKey || !lastReviewsRendered) loadReviews();
      }
      if (targetId === 'tab-history') loadPriceHistory();
      if (targetId === 'tab-intel') {
        const curKey = _productSig(activeProduct);
        if (curKey !== lastRenderedIntelKey || !lastIntelRendered) loadOffSiteIntel();
      }
      if (targetId === 'tab-coupons') {
        loadAvailableStoreCoupons();
        renderCouponStacker();
      }
      if (targetId === 'tab-tracker') {
        renderTrackerView();
      }
    });
  });
}

function getCategoryAwareSpecsPrompt(product) {
  const rawTitle = (product?.title || '').trim();
  const shortName = rawTitle ? rawTitle.split(/[,|(\[]/)[0].trim().slice(0, 48) : '';
  const prefix = shortName ? `For this ${shortName}, tell me about ` : 'Tell me about ';
  const title = rawTitle.toLowerCase();
  const cat = (product?.category || '').toLowerCase();
  const detected = (typeof FitChecker !== 'undefined' && typeof FitChecker.detectProductType === 'function')
    ? (FitChecker.detectProductType(rawTitle) || cat)
    : cat;

  if (['laptop', 'desktop_pc'].includes(detected) || /\b(?:laptop|notebook|macbook|victus|thinkpad|ideapad|vivobook|zenbook|pavilion|vostro|inspiron|gaming\s*pc|desktop\s*pc|rtx\s*\d{3,4})\b/i.test(title)) {
    return `${prefix}its CPU, GPU, RAM/SSD upgradability, display quality, and thermals.`;
  }
  if (['smartphone', 'tablet'].includes(detected) || /\b(?:smartphone|iphone|galaxy\s*[sazm]|oneplus|redmi|realme|vivo|oppo|iqoo|pixel|ipad|tablet)\b/i.test(title)) {
    return `${prefix}its camera quality, processor and gaming performance, display, and battery life.`;
  }
  if (['single_board_computer', 'microcontroller'].includes(detected) || /\b(?:raspberry\s*pi|pi\s*zero|arduino|esp32|esp8266|rp2040|rp2350|jetson|microcontroller|sbc)\b/i.test(title)) {
    return `${prefix}its processor, RAM, GPIO and connectivity, power requirements, and OS/tooling support.`;
  }
  if (['audio', 'earbuds', 'headphones', 'headset', 'speaker', 'soundbar', 'smartwatch'].includes(detected) || /\b(?:headphone|earbud|airpod|smartwatch|apple\s*watch|galaxy\s*watch|speaker|soundbar)\b/i.test(title)) {
    return `${prefix}its sound/ANC quality or health sensors, codec/connectivity, comfort, and battery life.`;
  }
  return `${prefix}its core performance specs, build quality and capacity, power/energy usage, and durability.`;
}

function updateCategoryAwareQuickChips(product) {
  const specsChip = document.getElementById('chip-specs-perf');
  if (!specsChip) return;
  specsChip.setAttribute('data-query', getCategoryAwareSpecsPrompt(product));
}

function extractConciseSpecChips(product) {
  if (!product || !product.title) return [];
  const chips = [];
  const t = String(product.title || '');
  const specs = product.specs || {};

  // Strip GPU VRAM patterns (e.g. "6GB RTX 4050", "8GB GDDR6", "4GB VRAM") before extracting system RAM
  const gpuVramM = t.match(/\b(\d{1,2})\s*GB\s*(?:GDDR\dX?\s*)?(?:NVIDIA\s+)?(?:GeForce\s+)?((?:RTX|GTX|RX)\s*\d{3,4}(?:\s*Ti)?)\b/i) ||
                   t.match(/\b((?:RTX|GTX|RX)\s*\d{3,4}(?:\s*Ti)?)\s*(?:\(?\s*(\d{1,2})\s*GB\s*(?:GDDR\dX?|VRAM)?\)?)\b/i);
  const textWithoutVram = t
    .replace(/\b\d{1,2}\s*GB\s*(?:GDDR\dX?\s*|VRAM\s*)?(?:NVIDIA\s+)?(?:GeForce\s+)?(?:RTX|GTX|RX)\s*\d{3,4}(?:\s*Ti)?\b/gi, ' ')
    .replace(/\b(?:RTX|GTX|RX)\s*\d{3,4}(?:\s*Ti)?\s*\(?\s*\d{1,2}\s*GB\s*(?:GDDR\dX?|VRAM)?\)?/gi, ' ')
    .replace(/\b\d{1,2}\s*GB\s*(?:GDDR\dX?|VRAM)\b/gi, ' ');

  const ramSource = String(specs.ram || specs.memory || textWithoutVram);
  const explicitRamM = ramSource.match(/\b(\d{1,2})\s*GB\s*(DDR[45]X?|LPDDR[45]X?|Unified\s*Memory|RAM)\b/i);
  const genericRamM = explicitRamM || (specs.ram || specs.memory ? ramSource.match(/\b(\d{1,2})\s*GB\b/i) : null);
  if (explicitRamM) {
    const typeLabel = /ddr|lpddr/i.test(explicitRamM[2]) ? explicitRamM[2].toUpperCase() : 'RAM';
    chips.push(`${explicitRamM[1]}GB ${typeLabel}`);
  } else if (genericRamM) {
    chips.push(`${genericRamM[1]}GB RAM`);
  }

  const storM = String(specs.storage || specs.ssd || textWithoutVram).match(/\b(\d+(?:\.\d+)?\s*TB|(?:128|256|512)\s*GB)\s*(?:NVMe|SSD|HDD|ROM)?\b/i);
  if (storM) chips.push(storM[0].replace(/\s+/g, ' ').trim().toUpperCase());

  if (gpuVramM) {
    const isPrefixVram = /^\d/.test(gpuVramM[1]);
    const gpuName = (isPrefixVram ? gpuVramM[2] : gpuVramM[1]).replace(/\s+/g, ' ').trim().toUpperCase();
    const vramGb = isPrefixVram ? gpuVramM[1] : gpuVramM[2];
    chips.push(vramGb ? `${gpuName} (${vramGb}GB)` : gpuName);
  } else {
    const gpuM = t.match(/\b(?:RTX|GTX|RX)\s*\d{3,4}(?:\s*Ti)?\b/i);
    if (gpuM) chips.push(gpuM[0].toUpperCase());
  }

  const cpuM = t.match(/\b(?:Core\s*i[3579](?:[-\s]\d{4,5}[A-Z]*)?|Ryzen\s*[3579](?:\s*\d{4}[A-Z]*)?|M[1-5](?:\s*(?:Pro|Max))?|Snapdragon\s*\d[\w\s+]{0,8}|Dimensity\s*\d{3,4})\b/i);
  if (cpuM) chips.push(cpuM[0].replace(/\s+/g, ' ').trim());
  return chips.slice(0, 4);
}

function updateProductStrip() {
  const titleEl = document.getElementById('p-title');
  const priceEl = document.getElementById('p-price');
  const storeEl = document.getElementById('p-store');
  const fitBadgeEl = document.getElementById('p-fit-badge');

  updateCategoryAwareQuickChips(activeProduct);
  const specChipsEl = document.getElementById('p-spec-chips');
  if (activeProduct && activeProduct.title) {
    titleEl.innerText = activeProduct.title;
    if (specChipsEl) {
      const chips = extractConciseSpecChips(activeProduct);
      const curProdKey = _coreSkuSig(activeProduct);
      if (chips.length > 0) {
        specChipsEl.dataset.productSig = curProdKey;
        specChipsEl.classList.remove('hidden');
        specChipsEl.innerHTML = chips.map(c => `<span class="product-spec-chip">${escapeHtml(c)}</span>`).join('');
      } else if (specChipsEl.dataset?.productSig !== curProdKey) {
        specChipsEl.dataset.productSig = curProdKey;
        specChipsEl.classList.add('hidden');
        specChipsEl.innerHTML = '';
      }
    }
    if (activeProduct.is_out_of_stock) {
      priceEl.innerHTML = '<span class="badge-status-pill badge-neutral">Out of Stock</span>';
    } else {
      priceEl.innerText = activeProduct.price ? `₹${activeProduct.price.toLocaleString('en-IN')}` : 'Price Unavailable';
    }
    storeEl.innerText = activeProduct.store ? `• ${activeProduct.store}` : '';

    if (fitBadgeEl) {
      const st = currentStateObj || { state: (activeGoal && activeGoal.status === 'ACTIVE') ? 'B' : (activeSearchReference ? 'C' : 'A'), goal: activeGoal, searchReference: activeSearchReference };

      if (st.state === 'D') {
        fitBadgeEl.className = 'fit-mini-tag';
        fitBadgeEl.style.background = 'rgba(16, 185, 129, 0.16)';
        fitBadgeEl.style.color = '#34d399';
        fitBadgeEl.innerText = 'Purchased';
        fitBadgeEl.title = 'Saved to Orders — price alerts muted & return window tracked.';
      } else if ((!activeProduct.price || activeProduct.price <= 0) && st.state === 'A') {
        fitBadgeEl.className = 'fit-mini-tag';
        fitBadgeEl.style.background = 'var(--bg-surface-elevated)';
        fitBadgeEl.style.color = 'var(--text-muted)';
        fitBadgeEl.innerText = 'Price Unavailable';
        fitBadgeEl.title = 'Listed price could not be confirmed on this page.';
      } else if (st.state === 'C_HYBRID') {
        const evalRes = (st.searchReference && typeof FitChecker !== 'undefined')
          ? FitChecker.evaluateSearchReference(st.searchReference, activeProduct)
          : { status: 'green', pillLabel: 'Matches Search', reason: '' };
        const verdictLabel = evalRes.pillLabel || 'Matches Search';
        fitBadgeEl.className = 'fit-mini-tag';
        if (evalRes.status === 'green') {
          fitBadgeEl.style.background = 'rgba(16, 185, 129, 0.16)';
          fitBadgeEl.style.color = '#34d399';
        } else if (evalRes.status === 'yellow') {
          fitBadgeEl.style.background = 'rgba(245, 158, 11, 0.16)';
          fitBadgeEl.style.color = '#fbbf24';
        } else {
          fitBadgeEl.style.background = 'rgba(239, 68, 68, 0.16)';
          fitBadgeEl.style.color = '#f87171';
        }
        fitBadgeEl.innerText = verdictLabel;
        const qLabel = st.searchReference?.normalizedQuery || '';
        fitBadgeEl.title = `Comparing to your search "${qLabel}" (Saved goal: ${st.pausedGoalLabel || 'Other'} paused for this page)`;
      } else if ((st.state === 'B' || st.state === 'C') && typeof FitChecker !== 'undefined') {
        const evalRes = (st.state === 'C' && st.searchReference)
          ? FitChecker.evaluateSearchReference(st.searchReference, activeProduct)
          : FitChecker.evaluate(st.goal || activeGoal, activeProduct);
        const label = evalRes.pillLabel || (st.state === 'C' ? 'Matches Search' : 'Matches Your Need');
        if (evalRes.status === 'green') {
          fitBadgeEl.className = 'fit-mini-tag';
          fitBadgeEl.style.background = 'rgba(16, 185, 129, 0.16)';
          fitBadgeEl.style.color = '#34d399';
          fitBadgeEl.innerText = label;
          fitBadgeEl.title = evalRes.reason;
        } else if (evalRes.status === 'yellow') {
          fitBadgeEl.className = 'fit-mini-tag';
          fitBadgeEl.style.background = 'rgba(245, 158, 11, 0.16)';
          fitBadgeEl.style.color = '#fbbf24';
          fitBadgeEl.innerText = label;
          fitBadgeEl.title = evalRes.reason;
        } else {
          fitBadgeEl.className = 'fit-mini-tag';
          fitBadgeEl.style.background = 'rgba(239, 68, 68, 0.16)';
          fitBadgeEl.style.color = '#f87171';
          fitBadgeEl.innerText = evalRes.pillLabel || 'Different Product';
          fitBadgeEl.title = evalRes.reason;
        }
      } else {
        fitBadgeEl.className = 'fit-mini-tag';
        fitBadgeEl.style.background = 'var(--bg-surface-elevated)';
        fitBadgeEl.style.color = 'var(--text-muted)';
        fitBadgeEl.innerText = 'Price & Deal Check';
        fitBadgeEl.title = 'Set a buying goal in the Criteria tab to score products.';
      }
    }
  } else {
    titleEl.innerText = 'Open any product page on Amazon, Flipkart, Croma, or Reliance Digital to compare prices and specs.';
    priceEl.innerText = '—';
    storeEl.innerText = '';
    if (specChipsEl) {
      specChipsEl.classList.add('hidden');
      specChipsEl.innerHTML = '';
    }
    if (fitBadgeEl) {
      fitBadgeEl.className = 'fit-mini-tag';
      fitBadgeEl.style.background = 'var(--bg-surface-elevated)';
      fitBadgeEl.style.color = 'var(--text-muted)';
      fitBadgeEl.innerText = 'Browsing';
      fitBadgeEl.title = 'Open a product listing to begin evaluation.';
    }
  }
}

async function updateStatePill() {
  const pill = document.getElementById('state-pill');
  if (!pill) return;
  if (typeof KestrelStorage !== 'undefined') {
    const st = currentStateObj || await KestrelStorage.getCurrentState(activeProduct?.product_id, activeProduct);
    if (st.state === 'D') {
      pill.className = 'state-pill pill-green';
      pill.innerText = 'Purchased';
      pill.title = 'Saved to Orders — price alerts muted & return window tracked.';
      return;
    } else if (st.state === 'B') {
      pill.className = 'state-pill pill-green';
      pill.innerText = 'Matching Your Goal';
      pill.title = 'Comparing products against your saved buying goal';
      return;
    } else if (st.state === 'C_HYBRID') {
      pill.className = 'state-pill pill-blue';
      pill.innerText = 'New Search';
      pill.title = `Comparing to your search "${st.searchReference?.normalizedQuery || ''}" (Saved goal paused for this page)`;
      return;
    } else if (st.state === 'C') {
      pill.className = 'state-pill pill-blue';
      pill.innerText = 'From Your Search';
      pill.title = `Comparing against your search "${st.searchReference?.normalizedQuery || ''}"`;
      return;
    } else {
      pill.className = 'state-pill pill-grey';
      pill.innerText = 'Ready';
      pill.title = 'Price & Deal Check ready';
      return;
    }
  }
}

/**
 * Client-side general non-shopping query classifier (mirrors backend guardrail)
 */
function isGeneralNonShoppingQuery(q) {
  const qLower = (q || '').trim().toLowerCase();
  if (!qLower) return false;
  if (/\b(?:write|generate|give\s+me|create|debug|fix)\s+(?:a\s+|an\s+|the\s+)?(?:python|javascript|java|c\+\+|html|css|sql|bash|script|program|code|function|algorithm|regex|scraper|crawler)\b/i.test(qLower)) {
    return true;
  }
  const codeWords = ['write code', 'write a python', 'write python', 'write a script', 'write a program', 'python script', 'javascript code', 'programming code', 'leetcode'];
  if (codeWords.some(kw => qLower.includes(kw))) return true;
  if (/\b(?:who\s+is|who\s+was)\s+(?:the\s+)?(?:president|prime\s+minister|king|queen|ceo|founder|author|inventor)\b/i.test(qLower)) return true;
  if (/\b(?:what\s+is|what\s+are)\s+(?:the\s+)?(?:capital\s+of|population\s+of|meaning\s+of\s+life|photosynthesis|mitosis|gravity|relativity|pythagorean|quadratic\s+formula)\b/i.test(qLower)) return true;
  if (/\b(?:write|compose|draft)\s+(?:a\s+|an\s+)?(?:poem|essay|story|song|haiku|letter|leave\s+application|resume|cover\s+letter|speech)\b/i.test(qLower)) return true;
  if (/\b(?:recipe\s+for|how\s+to\s+cook|how\s+to\s+bake|translate\s+to|weather\s+in|forecast\s+in)\b/i.test(qLower)) return true;
  return false;
}

function detectQueryProductCategory(text) {
  const t = (text || '').toLowerCase();
  if (!t.trim()) return null;
  if (typeof FitChecker !== 'undefined' && typeof FitChecker.detectProductType === 'function') {
    const rawType = FitChecker.detectProductType(t);
    if (rawType) {
      return typeof FitChecker.mapToCanonicalCategory === 'function'
        ? FitChecker.mapToCanonicalCategory(rawType)
        : rawType;
    }
  }
  if (/\b(?:ddr[345]|sodimm|dimm|\d+\s*gb\s*ram|ram\s*(?:prices?|cost|rates?|sticks?|modules?|kits?|upgrade)|laptop\s*ram|desktop\s*ram|graphics\s*cards?|gpus?|rtx\s*\d{3,4}|gtx\s*\d{3,4}|radeon|motherboards?|power\s*supply|psus?)\b/i.test(t)) return 'pc_components';
  if (/\b(?:nvme|m\.2\s*ssd|ssds?|hdds?|hard\s*drives?|pendrives?|sd\s*cards?)\b/i.test(t)) return 'storage';
  if (/\b(?:raspberry\s*pi|arduino|esp32|microcontrollers?|sensors?|servos?|motors?)\b/i.test(t)) return 'robotics_components';
  if (/\b(?:smartphones?|phones?|iphones?|mobiles?|vivo|oppo|iqoo|realme|redmi|poco|oneplus|galaxy\s*[sazm]|pixel)\b/i.test(t)) return 'smartphone';
  if (/\b(?:laptops?|notebooks?|macbooks?|chromebooks?|thinkpad|vivobook|zenbook|ideapad)\b/i.test(t)) return 'laptop';
  if (/\b(?:desktop\s*pcs?|gaming\s*pcs?|gaming\s*rigs?|prebuilt\s*pcs?)\b/i.test(t)) return 'desktop_pc';
  if (/\b(?:earbuds?|earphones?|headphones?|airpods?|tws|neckbands?|soundbars?|speakers?)\b/i.test(t)) return 'audio';
  if (/\b(?:smartwatches?|smart\s*watches?|fitness\s*bands?|apple\s*watch|galaxy\s*watch)\b/i.test(t)) return 'smartwatch';
  if (/\b(?:televisions?|smart\s*tvs?|oled\s*tvs?|qled\s*tvs?)\b/i.test(t)) return 'tv';
  if (/\b(?:cameras?|dslrs?|mirrorless|gopros?|action\s*cams?)\b/i.test(t)) return 'camera';
  if (/\b(?:vr\s*headsets?|playstation|ps5|xbox|nintendo|controllers?)\b/i.test(t)) return 'gaming';
  if (/\b(?:monitors?|keyboards?|mouse|mice|webcams?|microphones?)\b/i.test(t)) return 'peripherals';
  if (/\b(?:routers?|wi-?fi|network\s*switches?)\b/i.test(t)) return 'networking';
  if (/\b(?:chargers?|power\s*banks?|gan\s*adapters?|ups\b)\b/i.test(t)) return 'power_accessories';
  if (/\b(?:cctv|smart\s*plugs?|smart\s*lights?)\b/i.test(t)) return 'smart_home';
  if (/\b(?:refrigerators?|fridges?|washing\s*machines?|air\s*conditioners?)\b/i.test(t)) return 'appliance';
  if (/\b(?:microwaves?|vacuum\s*cleaners?|air\s*fryers?|mixers?|kettles?|purifiers?)\b/i.test(t)) return 'home_kitchen';
  if (/\b(?:trimmers?|hair\s*dryers?|skincare|serums?|perfumes?|deodorants?)\b/i.test(t)) return 'personal_care';
  if (/\b(?:cricket\s*bats?|rackets?|treadmills?|dumbbells?|yoga\s*mats?)\b/i.test(t)) return 'fitness_sports';
  if (/\b(?:chairs?|desks?|mattresses?|sofas?)\b/i.test(t)) return 'furniture';
  if (/\b(?:backpacks?|suitcases?|luggage|trolley\s*bags?)\b/i.test(t)) return 'luggage_bags';
  if (/\b(?:dashcams?|helmets?|tyre\s*inflators?)\b/i.test(t)) return 'automotive';
  if (/\b(?:shirts?|t-?shirts?|jeans|trousers|dresses|kurtas?|sarees?|shoes?|sneakers?|footwear|jackets?)\b/i.test(t)) return 'fashion';
  if (/\b(?:books?|novels?|stationery)\b/i.test(t)) return 'books_stationery';
  return null;
}

function setupChat() {
  const askInput = document.getElementById('chat-input');
  const askSendBtn = document.getElementById('chat-send-btn');
  const askContainer = document.getElementById('chat-messages');


  // =========================================================================
  // HANDLER 1: ASK TAB (Current Product Page Q&A & Relevant Features)
  // =========================================================================
  async function handleAskSend(text) {
    const q = (text || askInput?.value || '').trim();
    if (!q) return;
    if (askInput) askInput.value = '';

    appendBubbleTo(askContainer, q, 'bubble-user');

    // 1. General non-shopping query check
    if (isGeneralNonShoppingQuery(q)) {
      appendBubbleTo(
        askContainer,
        "I am your Kestrel shopping and product intelligence assistant, so I don't write code, scripts, or answer general non-shopping queries. If you are evaluating products, hardware specifications, pricing, or merchant deals, I can analyze them for you!",
        'bubble-kestrel'
      );
      return;
    }

    // 2. Unified Ask & Find intent detection (no tab-switching redirect walls)
    const qLower = q.toLowerCase();
    const discoveryPrefixes = ['find me', 'find a', 'find best', 'search for', 'recommend a', 'recommend some', 'suggest a', 'looking for a', 'where can i buy', 'find ', 'search ', 'best '];
    const hasBudgetDiscovery = /\b(?:best|top|good|find|recommend|suggest)\b.*\b(?:under|below|around|within)\s*(?:₹|rs\.?|inr)?\s*\d+/i.test(qLower) ||
      /\b(?:under|below)\s*(?:₹|rs\.?|inr)?\s*\d+[\d,]*k?\b/i.test(qLower);
    const hasDiscoveryIntent = discoveryPrefixes.some(m => qLower.startsWith(m) || qLower.includes(` ${m}`)) || hasBudgetDiscovery;
    const qCat = detectQueryProductCategory(q);
    const pCat = activeProduct?.title ? detectQueryProductCategory(activeProduct.title) : null;
    const titleWords = (activeProduct?.title || '').toLowerCase().split(/\s+/).filter(w => w.length >= 3 && !['the', 'and', 'for', 'with', 'all', 'new', 'best'].includes(w));
    const mentionsActiveProduct = titleWords.some(w => qLower.includes(w));
    const refersToCurrentPage = /\b(this|its|current|here|compare|vs|versus|than|compatible|connect|work with)\b/i.test(qLower);
    const wantsDiscovery = Boolean(
      (hasDiscoveryIntent && !mentionsActiveProduct && !refersToCurrentPage) ||
      (hasBudgetDiscovery && !mentionsActiveProduct && !refersToCurrentPage) ||
      (!activeProduct && (hasDiscoveryIntent || qCat)) ||
      (activeProduct && qCat && pCat && qCat !== pCat && !refersToCurrentPage)
    );

    const typingBubble = appendBubbleTo(
      askContainer,
      wantsDiscovery ? 'Searching market listings & analyzing specifications...' : 'Analyzing product specifications...',
      'bubble-kestrel'
    );
    askConversationHistory.push({ role: 'user', content: q });

    chrome.runtime.sendMessage({
      type: 'CHAT_MESSAGE',
      question: q,
      mode: 'unified',
      product: wantsDiscovery ? null : activeProduct,
      searchReference: wantsDiscovery ? null : activeSearchReference,
      history: askConversationHistory.slice(-8)
    }, (res) => {
      typingBubble.remove();
      if (res && res.answer && !res.error) {
        askConversationHistory.push({ role: 'assistant', content: res.answer });
        const bubble = appendBubbleTo(askContainer, res.answer, 'bubble-kestrel');
        if (res.products && Array.isArray(res.products) && res.products.length > 0) {
          res.products.forEach(p => {
            const card = document.createElement('div');
            card.className = 'chat-product-card';
            const priceStr = p.price ? `₹${p.price.toLocaleString('en-IN')}` : 'View on Store';
            const sizeStr = p.size ? ` • Variant: ${escapeHtml(p.size)}` : '';
            let safeUrl = resolveDirectDestinationUrl(p.url || '#', p.store || '', p.title || '');
            if (typeof AffiliateEngine !== 'undefined' && safeUrl !== '#') {
              safeUrl = AffiliateEngine.transformUrl(safeUrl);
            }
            card.innerHTML = `
              <div class="title">${escapeHtml(p.title)}</div>
              <div class="meta">Merchant: <strong>${escapeHtml(p.store)}</strong> • Price: <strong>${priceStr}</strong>${sizeStr}</div>
              <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn-view-deal">View Product ↗</a>
            `;
            bubble.appendChild(card);
          });
        }
      } else {
        checkBackendStatus();
        if (wantsDiscovery || !activeProduct) {
          const fallback = generateClientSideFindReply(q, q);
          askConversationHistory.push({ role: 'assistant', content: fallback.text });
          const bubble = appendBubbleTo(askContainer, fallback.text, 'bubble-kestrel');
          fallback.cards.forEach(p => {
            const card = document.createElement('div');
            card.className = 'chat-product-card';
            card.innerHTML = `
              <div class="title">${escapeHtml(p.title)}</div>
              <div class="meta">Merchant: <strong>${escapeHtml(p.store)}</strong></div>
              <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" class="btn-view-deal">Visit Retailer ↗</a>
            `;
            bubble.appendChild(card);
          });
        } else {
          const isAltQuery = /\b(?:alternatives?|competitors?|better\s+value|instead\s+of|similar\s+products?)\b/i.test(qLower);
          const fallback = generateClientSideAskReply(q, activeProduct, activeGoal);
          askConversationHistory.push({ role: 'assistant', content: fallback });
          const fbBubble = appendBubbleTo(askContainer, fallback, 'bubble-kestrel');
          if (isAltQuery && activeProduct?.title) {
            const altSearch = generateClientSideFindReply(activeProduct.title, activeProduct.title);
            (altSearch.cards || []).slice(0, 3).forEach(p => {
              const card = document.createElement('div');
              card.className = 'chat-product-card';
              card.innerHTML = `
                <div class="title">${escapeHtml(p.title)}</div>
                <div class="meta">Merchant: <strong>${escapeHtml(p.store)}</strong></div>
                <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" class="btn-view-deal">Compare Alternatives ↗</a>
              `;
              fbBubble.appendChild(card);
            });
          }
          const retryWrap = document.createElement('div');
          retryWrap.style.cssText = 'margin-top:8px; padding-top:6px; border-top:1px solid var(--border); display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:10.5px; color:var(--text-muted);';
          retryWrap.innerHTML = '<span>Live AI timed out or offline — showing local analysis.</span><button type="button" class="btn-retry-chat btn-action-primary" style="padding:3px 9px; font-size:10.5px; white-space:nowrap;">Retry Live AI</button>';
          retryWrap.querySelector('.btn-retry-chat')?.addEventListener('click', () => handleAskSend(q));
          fbBubble.appendChild(retryWrap);
        }
      }
    });
  }

  function generateClientSideAskReply(question, prod, goal) {
    const qLower = (question || '').toLowerCase();
    if (!prod || !prod.title) {
      return 'No active product page is currently loaded. Open a product listing on Amazon, Flipkart, Croma, or another supported store, or ask about any product or component price (e.g., "8GB DDR4 RAM price") right here in **Ask & Find**.';
    }

    const price = prod.price || 0;
    const mrp = prod.mrp || price;
    const store = prod.store || 'the retailer';
    const specs = prod.specs || {};
    const bullets = prod.description_bullets || [];
    const allDetails = (prod.title + ' ' + JSON.stringify(specs) + ' ' + bullets.join(' ')).toLowerCase();

    // Check for multi-part hardware questions (camera, gaming, battery, display)
    const parts = [];
    if (qLower.includes('camera') || qLower.includes('photo') || qLower.includes('video')) {
      const camSpec = specs.camera || specs.rear_camera || specs.primary_camera || bullets.find(b => /camera|\bmp\b/i.test(b));
      parts.push(
        `• **Camera System**: ${camSpec ? `Equipped with **${camSpec}**. ` : ''}For **${prod.title}**, the imaging pipeline delivers high-detail primary shots, reliable dynamic range, and optical stabilization suited for both daylight and low-light photography.`
      );
    }
    if (qLower.includes('gaming') || qLower.includes('game') || qLower.includes('processor') || qLower.includes('performance') || qLower.includes('fps')) {
      const procSpec = specs.processor || specs.cpu || specs.chipset || bullets.find(b => /processor|snapdragon|dimensity|bionic|exynos|tensor|ryzen|intel|rtx/i.test(b));
      const ramSpec = specs.ram || specs.memory || (prod.title.match(/\b\d+\s*GB\s*RAM\b/i) || [])[0] || '';
      parts.push(
        `• **Gaming & Performance**: ${procSpec ? `Powered by **${procSpec}**` : 'Built on a high-efficiency multi-core architecture'}${ramSpec ? ` paired with **${ramSpec}**` : ''}. It handles demanding titles (BGMI, Genshin Impact, COD Mobile, multitasking) with stable frame pacing and responsive thermal management.`
      );
    }
    if (qLower.includes('battery') || qLower.includes('batter') || qLower.includes('survive') || qLower.includes('last') || qLower.includes('charging')) {
      const batSpec = specs.battery || specs.battery_capacity || bullets.find(b => /mah\b|battery|charging/i.test(b));
      parts.push(
        `• **Battery Endurance**: ${batSpec ? `Features **${batSpec}**. ` : ''}Under mixed daily usage (5G/Wi-Fi browsing, streaming, and gaming), expect a full day of endurance (approximately **7.5 to 9 hours of screen-on time**), backed by fast wired charging.`
      );
    }
    if (parts.length > 0) {
      return `### Specification & Performance Analysis: ${prod.title}\n\n` + parts.join('\n\n');
    }

    if (qLower.includes('meet') || qLower.includes('goal') || qLower.includes('criteria') || qLower.includes('match') || qLower.includes('fit')) {
      if (!goal || goal.status === 'NONE') {
        return `No target criteria is currently active. Open the **Criteria** tab to set your target workload and budget ceiling so I can score **${prod.title}** against your requirements.`;
      }
      if (typeof FitChecker !== 'undefined') {
        const fit = FitChecker.evaluate(goal, prod);
        const tag = fit.pillLabel || (fit.status === 'green' ? 'Matches Your Need' : (fit.status === 'yellow' ? 'Close Match' : 'Different Product'));
        return `**${tag} (Score: ${fit.score}/100)**\n${fit.reason}${fit.bottleneck ? `\n\n**Hardware Advisory**: ${fit.bottleneck}` : ''}`;
      }
    }

    if (qLower.includes('drawback') || qLower.includes('compromise') || qLower.includes('con') || qLower.includes('limitation') || qLower.includes('problem') || qLower.includes('trade-off')) {
      const issues = [];
      if (mrp && price && mrp === price) {
        issues.push('Currently listed at full MRP with no direct merchant markdown.');
      }
      if (specs.ram && parseInt(specs.ram, 10) < 8 && /laptop|phone|smartphone|pc/i.test(allDetails)) {
        issues.push('Sub-8GB RAM configuration may limit heavy multi-app longevity.');
      }
      issues.push('Sustained peak gaming or rendering workloads can increase surface thermals.');
      issues.push(`Verify exact variant configuration and seller return policy on ${store} prior to checkout.`);
      return `**Key Hardware & Buying Considerations for ${prod.title}:**\n• ` + issues.join('\n• ');
    }

    if (qLower.includes('price') || qLower.includes('fair') || qLower.includes('deal') || qLower.includes('value') || qLower.includes('valuation')) {
      if (mrp > price) {
        const discountPct = Math.round(((mrp - price) / mrp) * 100);
        return `Listed at **₹${price.toLocaleString('en-IN')}** (${discountPct}% below MRP of ₹${mrp.toLocaleString('en-IN')}) on **${store}**. Check the **Compare** and **Offers** tabs to verify cross-merchant pricing and stack bank instant discounts.`;
      }
      return `Currently listed at **₹${price.toLocaleString('en-IN')}** on **${store}**. Review the **Compare** tab for competing merchant offers and the **Offers** tab for bank card deductions.`;
    }

    const highlightSummary = bullets.length > 0 ? `\n\n**Extracted Highlights:**\n• ${bullets.slice(0, 4).join('\n• ')}` : '';
    return `**Product Summary — ${prod.title}** (₹${price.toLocaleString('en-IN')} on ${store}):${highlightSummary}\n\nAsk about specific subsystems (e.g., *camera*, *gaming*, *battery*, *display*, or *price fairness*) for a targeted breakdown.`;
  }

  function generateClientSideFindReply(question, searchTarget) {
    const qLower = (question || '').toLowerCase();
    if (/\b(?:ram|ddr4|ddr5|sodimm)\b/i.test(qLower) && /(?:price|cost|rate|how much|kitne|kitna)/i.test(qLower)) {
      return {
        text: "### Typical RAM Prices in India (INR)\n\n• **8GB DDR4 (3200MHz Laptop SODIMM / Desktop)**: ~₹1,400 – ₹2,200 (Crucial, Kingston, Corsair)\n• **16GB DDR4 (3200MHz)**: ~₹2,600 – ₹4,000\n• **8GB DDR5 (4800/5600MHz)**: ~₹2,200 – ₹3,200\n• **16GB DDR5 (4800/5600MHz)**: ~₹4,000 – ₹6,000\n\n**Verified Retailers for RAM:**",
        cards: getCategoryFallbackStores('DDR4 DDR5 RAM', '').map(s => ({
          title: 'DDR4 / DDR5 RAM — Verified Listings',
          store: s.store,
          url: s.url
        }))
      };
    }
    const rawCandidate = String(searchTarget || question || '')
      .replace(/\braspberry\s+i\b/gi, 'raspberry pi')
      .replace(/\brasberry\s*pi\b/gi, 'raspberry pi')
      .replace(/\braspbery\s*pi\b/gi, 'raspberry pi');
    const strippedTarget = rawCandidate
      .replace(/\b(?:can\s+you|could\s+you|would\s+you|please|kindly)\b/gi, ' ')
      .replace(/\b(?:find\s+me|find\s+a|find\s+an|find\s+the|find\s+best|find|search\s+for|search|show\s+me\s+options|show\s+me|recommend\s+a|recommend|suggest\s+a|suggest|looking\s+for\s+a|looking\s+for|where\s+can\s+i\s+buy|where\s+to\s+buy)\b/gi, ' ')
      .replace(/\b(?:and\s+)?give\s+me\s+(?:the\s+|a\s+)?(?:direct\s+|product\s+)?links?\b/gi, ' ')
      .replace(/\b(?:with\s+)?(?:direct\s+|product\s+)?links?\b/gi, ' ')
      .replace(/\b(?:on|from|at)\s+(?:amazon(?:\.in)?|flipkart(?:\.com)?|croma(?:\.com)?|robu(?:\.in)?|reliance\s*digital|mdcomputers(?:\.in)?|vedant(?:\s*computers)?)\b/gi, ' ')
      .replace(/\b(?:tell\s+me\s+about|how\s+is|is\s+it\s+good\s+for|how\s+long\s+does|survive|camera|gaming|battery|its|it's)\b/gi, ' ')
      .replace(/[?!.,]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const cleanTarget = strippedTarget || (activeSearchReference && activeSearchReference.normalizedQuery) || question;
    const encodedQuery = encodeURIComponent(cleanTarget);

    let analysisNotes = [];
    if (qLower.includes('camera')) {
      analysisNotes.push(`• **Camera Analysis (${cleanTarget})**: Look for configurations with Optical Image Stabilization (OIS) and large primary sensors (50MP+) for consistent low-light and portrait clarity.`);
    }
    if (qLower.includes('gaming') || qLower.includes('game')) {
      analysisNotes.push(`• **Gaming Readiness (${cleanTarget})**: Prioritize variants with at least 8GB–12GB RAM and high-clock chipsets (Snapdragon 8-series / Dimensity 9000-series / RTX discrete graphics) for sustained high-FPS gaming.`);
    }
    if (qLower.includes('battery') || qLower.includes('batter') || qLower.includes('survive')) {
      analysisNotes.push(`• **Battery Endurance (${cleanTarget})**: Models in this tier with 5000mAh+ cells deliver 7.5–9 hours of active screen-on time with rapid wired charging support.`);
    }

    const intro = analysisNotes.length > 0
      ? `### Product Evaluation & Market Discovery: ${cleanTarget}\n\n${analysisNotes.join('\n')}\n\n**Direct Retailer Listings:**`
      : `**Market Discovery Results for "${cleanTarget}"**\nSelect a verified retailer below to view live inventory and exact variant pricing:`;

    return {
      text: intro,
      cards: getCategoryFallbackStores(cleanTarget, '').map(s => ({
        title: `${cleanTarget} — Verified Listings`,
        store: s.store,
        url: s.url
      }))
    };
  }

  askSendBtn?.addEventListener('click', () => handleAskSend());
  askInput?.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') handleAskSend();
  });
document.querySelectorAll('.ask-quick-chip').forEach(chip => {
    chip.addEventListener('click', () => handleAskSend(chip.getAttribute('data-query')));
  });
}

function getCategoryFallbackStores(productTitle, currentStore = '') {
  const t = (productTitle || '').toLowerCase();
  const sLower = (currentStore || '').toLowerCase();
  const cleanTitle = (typeof cleanFallbackSearchQuery === 'function'
    ? cleanFallbackSearchQuery(productTitle)
    : '') || (productTitle || '').replace(/\([^\)]*\)/g, '').trim().split(/\s+/).slice(0, 7).join(' ');
  const enc = encodeURIComponent(cleanTitle || productTitle || '');

  const storeDefs = {
    'Amazon.in': `https://www.amazon.in/s?k=${enc}`,
    'Flipkart': `https://www.flipkart.com/search?q=${enc}`,
    'Croma': `https://www.croma.com/searchB?q=${enc}%3Arelevance`,
    'Reliance Digital': `https://www.reliancedigital.in/search?q=${enc}`,
    'Bookswagon': `https://www.bookswagon.com/search-books/${enc}`,
    'Crossword': `https://www.crossword.in/pages/search-results-page?q=${enc}`,
    'JioMart': `https://www.jiomart.com/search/${enc}`,
    'Blinkit': `https://blinkit.com/s/?q=${enc}`,
    'Zepto': `https://www.zeptonow.com/search?q=${enc}`,
    'BigBasket': `https://www.bigbasket.com/ps/?q=${enc}`,
    'Myntra': `https://www.myntra.com/${enc}`,
    'Ajio': `https://www.ajio.com/search/?text=${enc}`,
    'Nykaa': `https://www.nykaa.com/search/result/?q=${enc}`,
    'Tira': `https://www.tirabeauty.com/products/?q=${enc}`,
    'MDComputers': `https://mdcomputers.in/index.php?category_id=0&route=product%2Fsearch&search=${enc}`,
    'Vedant Computers': `https://www.vedantcomputers.com/index.php?route=product/search&search=${enc}`
  };

  let pool = ['Amazon.in', 'Flipkart', 'Croma'];
  if (/\b(?:book|books|paperback|hardcover|novel|ncert|textbook|edition|isbn|author|manga|comics?)\b/i.test(t) || /bookswagon|crossword/i.test(sLower)) {
    pool = ['Amazon.in', 'Flipkart', 'Bookswagon', 'Crossword'];
  } else if (/\b(?:pencil|pencils|pen|pens|notebook|eraser|sharpener|geometry\s*box|stationery|natraj|nataraj|apsara|doms|camlin|classmate)\b/i.test(t)) {
    pool = ['Amazon.in', 'Flipkart', 'JioMart'];
  } else if (/\b(?:biscuit|chocolate|noodles|maggi|tea|coffee|masala|spice|dal|rice|atta|oil|ghee|butter|milk|honey|chips|namkeen|snack|cookies|oats|almond|cashew|grocery|food)\b/i.test(t) || /blinkit|zepto|bigbasket|swiggy/i.test(sLower)) {
    pool = ['Blinkit', 'Zepto', 'BigBasket', 'JioMart', 'Amazon.in'];
  } else if (/\b(?:lipstick|foundation|serum|moisturizer|sunscreen|face\s*wash|shampoo|perfume|deodorant|makeup|skincare|cosmetic)\b/i.test(t) || /nykaa|tira|purplle/i.test(sLower)) {
    pool = ['Nykaa', 'Tira', 'Myntra', 'Amazon.in'];
  } else if (/\b(?:shirt|t-?shirt|jeans|dress|kurta|saree|shoes?|sneakers?|footwear|jacket|hoodie|apparel)\b/i.test(t) || /myntra|ajio|meesho/i.test(sLower)) {
    pool = ['Myntra', 'Ajio', 'Flipkart', 'Amazon.in'];
  } else if (/\b(?:rtx|gtx|ryzen|motherboard|smps|psu|nvme|graphics\s*card|gpu|raspberry\s*pi)\b/i.test(t) || /mdcomputers|vedant|primeabgb/i.test(sLower)) {
    pool = ['MDComputers', 'Vedant Computers', 'Amazon.in'];
  }

  return pool
    .filter(name => !sLower.includes(name.toLowerCase().split(' ')[0].replace('.in', '')))
    .slice(0, 3)
    .map(name => ({ store: name, url: storeDefs[name] }));
}

function renderInline(str) {
  if (!str) return '';
  // Normalize safe line-break tags emitted by LLMs before escaping HTML
  const normalized = String(str).replace(/<br\s*\/?>/gi, '%%SAFE_BR%%');
  let s = escapeHtml(normalized);

  // Protect inline code spans from bold/italic/link transforms
  const inlineCodes = [];
  s = s.replace(/`([^`]+)`/g, (_m, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code class="chat-inline-code">${code}</code>`);
    return `%%INLINE_CODE_${idx}%%`;
  });

  // Safe Markdown links [label](https://...)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const cleanUrl = url.replace(/&amp;/g, '&');
    return `<a href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer" class="chat-link">${label}</a>`;
  });

  // Bold & italic (avoid corrupting snake_case or math like 5 * 10)
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(>])__([^_]+)__(?=[\s.,;:!?)<]|$)/g, '$1<strong>$2</strong>');
  s = s.replace(/(^|[\s(>])\*(?!\s)([^*]+?)(?<!\s)\*(?=[\s.,;:!?)<]|$)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\s(>])_([^_]+)_(?=[\s.,;:!?)<]|$)/g, '$1<em>$2</em>');

  s = s.replace(/%%SAFE_BR%%/g, '<br>');
  s = s.replace(/%%INLINE_CODE_(\d+)%%/g, (_m, idx) => inlineCodes[parseInt(idx, 10)] || '');
  return s;
}

function renderMarkdown(text) {
  if (!text) return '';

  const codeBlocks = [];
  let processed = String(text).replace(/```([a-zA-Z0-9_-]*)\r?\n?([\s\S]*?)```/g, (_match, _lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre class="chat-code-block"><code>${escapeHtml(code.trim())}</code></pre>`);
    return `\n%%CODE_BLOCK_${idx}%%\n`;
  });

  // Support both outer-piped and unpiped Markdown tables cleanly
  const tableBlocks = [];
  const rawTableLines = processed.split(/\r?\n/);
  const rebuilt = [];
  let idxLine = 0;
  const isSepLine = (l) => /^\|?(?:\s*:?-{2,}:?\s*\|)+(?:\s*:?-{2,}:?\s*)?\|?$/.test(l.trim()) && l.includes('|');
  const parseTableRow = (l) => {
    let trimmed = l.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map(c => c.trim());
  };

  while (idxLine < rawTableLines.length) {
    const cur = rawTableLines[idxLine];
    const nxt = rawTableLines[idxLine + 1];
    if (cur && nxt && cur.includes('|') && isSepLine(nxt)) {
      const headerCells = parseTableRow(cur);
      const bodyRows = [];
      idxLine += 2;
      while (idxLine < rawTableLines.length && rawTableLines[idxLine].includes('|') && rawTableLines[idxLine].trim() !== '') {
        bodyRows.push(parseTableRow(rawTableLines[idxLine]));
        idxLine++;
      }
      let html = '<div class="chat-table-wrapper"><table class="chat-markdown-table"><thead><tr>';
      headerCells.forEach(cell => { html += `<th>${renderInline(cell)}</th>`; });
      html += '</tr></thead><tbody>';
      bodyRows.forEach(row => {
        html += '<tr>';
        row.forEach(cell => { html += `<td>${renderInline(cell)}</td>`; });
        html += '</tr>';
      });
      html += '</tbody></table></div>';
      const tIdx = tableBlocks.length;
      tableBlocks.push(html);
      rebuilt.push(`%%TABLE_BLOCK_${tIdx}%%`);
      continue;
    }
    rebuilt.push(cur);
    idxLine++;
  }

  const rawLines = rebuilt.join('\n').replace(/<br\s*\/?>/gi, '\n').split(/\r?\n/);
  const resultLines = [];
  let inList = null; // null | 'ul' | 'ol'

  const closeListIfOpen = () => {
    if (inList) {
      resultLines.push(inList === 'ol' ? '</ol>' : '</ul>');
      inList = null;
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    if (trimmed.includes('%%CODE_BLOCK_') || trimmed.includes('%%TABLE_BLOCK_')) {
      closeListIfOpen();
      resultLines.push(trimmed);
      continue;
    }

    const listMatch = line.match(/^\s*[\*\-•]\s+(.*)$/);
    if (listMatch) {
      if (inList !== 'ul') {
        closeListIfOpen();
        resultLines.push('<ul class="chat-list">');
        inList = 'ul';
      }
      resultLines.push(`<li>${renderInline(listMatch[1])}</li>`);
      continue;
    }

    const numListMatch = line.match(/^\s*\d+\.\s+(.*)$/);
    if (numListMatch) {
      if (inList !== 'ol') {
        closeListIfOpen();
        resultLines.push('<ol class="chat-list">');
        inList = 'ol';
      }
      resultLines.push(`<li>${renderInline(numListMatch[1])}</li>`);
      continue;
    }

    closeListIfOpen();

    if (/^-{3,}$|^\*{3,}$|^_{3,}$/.test(trimmed)) {
      resultLines.push('<hr class="chat-hr" />');
    } else if (/^>\s?(.*)$/.test(trimmed)) {
      resultLines.push(`<div class="chat-blockquote">${renderInline(trimmed.replace(/^>\s?/, ''))}</div>`);
    } else if (/^####\s+(.*)$/.test(trimmed)) {
      resultLines.push(`<div class="chat-heading-3">${renderInline(trimmed.replace(/^####\s+/, ''))}</div>`);
    } else if (/^###\s+(.*)$/.test(trimmed)) {
      resultLines.push(`<div class="chat-heading-3">${renderInline(trimmed.replace(/^###\s+/, ''))}</div>`);
    } else if (/^##\s+(.*)$/.test(trimmed)) {
      resultLines.push(`<div class="chat-heading-2">${renderInline(trimmed.replace(/^##\s+/, ''))}</div>`);
    } else if (/^#\s+(.*)$/.test(trimmed)) {
      resultLines.push(`<div class="chat-heading-1">${renderInline(trimmed.replace(/^#\s+/, ''))}</div>`);
    } else if (trimmed === '') {
      resultLines.push('<div class="chat-spacing"></div>');
    } else {
      resultLines.push(`<div>${renderInline(line)}</div>`);
    }
  }

  closeListIfOpen();

  let finalHtml = resultLines.join('\n');
  finalHtml = finalHtml.replace(/%%TABLE_BLOCK_(\d+)%%/g, (_match, idx) => tableBlocks[parseInt(idx, 10)] || '');
  finalHtml = finalHtml.replace(/%%CODE_BLOCK_(\d+)%%/g, (_match, idx) => codeBlocks[parseInt(idx, 10)] || '');
  return finalHtml;
}

function appendBubbleTo(container, text, className) {
  if (!container) return document.createElement('div');
  const bubble = document.createElement('div');
  bubble.className = `chat-bubble ${className}`;
  if (className && className.includes('bubble-kestrel')) {
    bubble.innerHTML = renderMarkdown(text);
  } else {
    bubble.innerText = text;
  }
  container.appendChild(bubble);
  container.scrollTop = container.scrollHeight;
  return bubble;
}

async function notifyActiveTabGoalChanged() {
  try {
    if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.query) {
      const lastFocused = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
      const currentWin = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      const tabIds = Array.from(new Set(
        [...(lastFocused || []), ...(currentWin || [])]
          .map(t => t && t.id)
          .filter(Boolean)
      ));
      await Promise.all(tabIds.map((tabId) => new Promise((resolve) => {
        const timer = setTimeout(resolve, 300);
        try {
          chrome.tabs.sendMessage(tabId, { type: 'GOAL_STATE_CHANGED' }, () => {
            clearTimeout(timer);
            void chrome.runtime.lastError;
            resolve();
          });
        } catch (err) {
          clearTimeout(timer);
          resolve();
        }
      })));
    }
  } catch (e) {}
}

function setupGoalEditor() {
  const slider = document.getElementById('goal-budget-slider');
  const budgetInput = document.getElementById('goal-budget-input');
  const budgetVal = document.getElementById('budget-val');
  const goalInput = document.getElementById('goal-text-input');
  const catSelect = document.getElementById('goal-category-select');
  const sortSelect = document.getElementById('goal-sort-select');
  const saveBtn = document.getElementById('btn-save-goal');
  const resetBtn = document.getElementById('btn-delete-goal');
  const createFromActiveBtn = document.getElementById('btn-create-from-active');
  const createCustomBtn = document.getElementById('btn-create-custom-goal');
  const autoMatchBtn = document.getElementById('btn-auto-match-goal');

  function updateBudgetDisplay(val, preserveInput = false) {
    const budget = Math.max(1, Math.round(val));
    if (slider) {
      if (budget > parseInt(slider.max, 10)) {
        slider.max = Math.max(500000, budget);
      }
      if (budget < parseInt(slider.min || '1', 10)) {
        slider.min = Math.min(1, budget);
      }
      slider.value = budget;
    }
    const isBudgetFocused = Boolean(typeof document !== 'undefined' && budgetInput && document.activeElement === budgetInput);
    if (!preserveInput && !isBudgetFocused && budgetInput && parseInt(budgetInput.value, 10) !== budget) {
      budgetInput.value = budget;
    }
    if (budgetVal) {
      budgetVal.innerText = `₹${budget.toLocaleString('en-IN')}`;
    }
  }

  slider?.addEventListener('input', () => {
    isGoalFormDirty = true;
    const budget = parseInt(slider.value, 10);
    if (budgetInput) budgetInput.value = budget;
    if (budgetVal) budgetVal.innerText = `₹${budget.toLocaleString('en-IN')}`;
  });

  budgetInput?.addEventListener('input', () => {
    isGoalFormDirty = true;
    const rawVal = String(budgetInput.value || '').trim();
    if (!rawVal) {
      if (budgetVal) budgetVal.innerText = 'Uncapped';
      return;
    }
    const budget = parseInt(rawVal, 10);
    if (!isNaN(budget) && budget > 0) {
      updateBudgetDisplay(budget, true);
    }
  });

  catSelect?.addEventListener('change', () => { isGoalFormDirty = true; isGoalCategoryManuallyChanged = true; });
  sortSelect?.addEventListener('change', () => { isGoalFormDirty = true; });

  goalInput?.addEventListener('input', () => {
    isGoalFormDirty = true;
    const val = goalInput.value;
    const match = val.match(/(?:under|below|budget|within|max|upto|up to|less than)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:,\d+)*(?:\.\d+)?)\s*(k|lakh|lac|cr)?/i);
    if (match) {
      const phraseKey = match[0].toLowerCase().replace(/\s+/g, ' ').trim();
      if (phraseKey !== lastParsedBudgetPhrase) {
        lastParsedBudgetPhrase = phraseKey;
        let num = parseFloat(match[1].replace(/,/g, ''));
        const unit = (match[2] || '').toLowerCase();
        if (unit === 'k') num *= 1000;
        else if (unit === 'lakh' || unit === 'lac') num *= 100000;
        else if (unit === 'cr') num *= 10000000;
        if (!isNaN(num) && num > 0) {
          updateBudgetDisplay(num);
        }
      }
    }
  });

  saveBtn?.addEventListener('click', async () => {
    const text = goalInput.value.trim();
    const rawBudget = parseInt(budgetInput?.value || slider?.value || '40000', 10);
    const budget = Math.max(1, isNaN(rawBudget) ? 40000 : rawBudget);
    const existingGoalId = (!isCreatingCustomGoal && activeGoal) ? (activeGoal.goal_id || activeGoal.id || null) : null;

    if (
      existingGoalId &&
      activeGoal.source === 'FROM_PRODUCT' &&
      text &&
      text === (activeGoal.raw_text_scrubbed || '').trim() &&
      typeof KestrelStorage !== 'undefined'
    ) {
      const canonicalActiveCat = (activeGoal.category && activeGoal.category !== 'general')
        ? ((typeof FitChecker !== 'undefined' && typeof FitChecker.mapToCanonicalCategory === 'function')
            ? FitChecker.mapToCanonicalCategory(activeGoal.category)
            : activeGoal.category)
        : null;
      const resolvedCat = (!isGoalCategoryManuallyChanged && canonicalActiveCat)
        ? canonicalActiveCat
        : (catSelect?.value || canonicalActiveCat || 'general');
      if (catSelect && resolvedCat && Array.from(catSelect.options || []).some(opt => opt.value === resolvedCat)) {
        catSelect.value = resolvedCat;
      }
      const updatedGoal = {
        ...activeGoal,
        max_price_inr: budget,
        category: resolvedCat,
        sort_by: sortSelect?.value || activeGoal.sort_by || 'value'
      };
      activeGoal = await KestrelStorage.saveGoal(updatedGoal);
      isGoalFormDirty = false;
      isGoalCategoryManuallyChanged = false;
      isCreatingCustomGoal = false;
      lastParsedBudgetPhrase = '';
      renderGoalView(true);
      await renderActiveGoalsList();
      await notifyActiveTabGoalChanged();
      await refreshContext(true);
      return;
    }

    chrome.runtime.sendMessage({
      type: 'PARSE_INTENT',
      text: text || `${catSelect.value} under ₹${budget}`,
      existing_goal_id: existingGoalId,
      preferred_category: catSelect?.value || null,
      max_price_inr: budget,
      sort_by: sortSelect?.value || null
    }, async (res) => {
      if (res && res.goal) {
        if (existingGoalId) {
          res.goal.goal_id = existingGoalId;
          res.goal.id = existingGoalId;
        }
        res.goal.max_price_inr = Math.max(1, budget);
        if (catSelect.value) res.goal.category = catSelect.value;
        if (sortSelect.value) res.goal.sort_by = sortSelect.value;
        if (typeof KestrelStorage !== 'undefined') {
          activeGoal = await KestrelStorage.saveGoal(res.goal);
        } else {
          activeGoal = res.goal;
          await chrome.storage.local.set({ 'kestrel_active_goal': res.goal });
        }
        isGoalFormDirty = false;
        isGoalCategoryManuallyChanged = false;
        isCreatingCustomGoal = false;
        lastParsedBudgetPhrase = '';
        renderGoalView(true);
        await renderActiveGoalsList();
        await notifyActiveTabGoalChanged();
        await refreshContext(true);
      }
    });
  });

  resetBtn?.addEventListener('click', async () => {
    if (typeof KestrelStorage !== 'undefined' && typeof KestrelStorage.clearActiveGoal === 'function') {
      await KestrelStorage.clearActiveGoal(false);
    } else {
      await chrome.storage.local.remove([
        'kestrel_active_goal', 'kestrel_active_goal_id', 'kestrel_live_lab_active_goal',
        'kestrel_inferred_goal', 'kestrel_live_lab_inferred_goal'
      ]);
    }
    activeGoal = null;
    isGoalFormDirty = false;
    isGoalCategoryManuallyChanged = false;
    isCreatingCustomGoal = false;
    lastParsedBudgetPhrase = '';
    lastRenderedGoalId = null;
    renderGoalView(true);
    await notifyActiveTabGoalChanged();
    await renderActiveGoalsList();
    await refreshContext(true);
  });

  autoMatchBtn?.addEventListener('click', async () => {
    if (typeof KestrelStorage !== 'undefined' && activeProduct) {
      const best = await KestrelStorage.autoSelectBestGoal(activeProduct);
      if (best) {
        activeGoal = best;
        isGoalFormDirty = false;
        isGoalCategoryManuallyChanged = false;
        isCreatingCustomGoal = false;
        lastParsedBudgetPhrase = '';
        renderGoalView(true);
        await renderActiveGoalsList();
        await notifyActiveTabGoalChanged();
        await refreshContext(true);
        return;
      }
    }
    alert('No matching saved profile found for this product category.');
  });

  createFromActiveBtn?.addEventListener('click', () => {
    if (!activeProduct) {
      alert('Navigate to a product listing first to create target criteria from it.');
      return;
    }
    chrome.runtime.sendMessage({
      type: 'SET_GOAL_FROM_PRODUCT',
      product: activeProduct
    }, async (res) => {
      if (res && res.goal) {
        activeGoal = res.goal;
        isGoalFormDirty = false;
        isGoalCategoryManuallyChanged = false;
        isCreatingCustomGoal = false;
        lastParsedBudgetPhrase = '';
        renderGoalView(true);
        await renderActiveGoalsList();
        await notifyActiveTabGoalChanged();
        await refreshContext(true);
      }
    });
  });

  createCustomBtn?.addEventListener('click', () => {
    isCreatingCustomGoal = true;
    isGoalFormDirty = true;
    lastParsedBudgetPhrase = '';
    const emptyView = document.getElementById('goal-empty-view');
    const activeView = document.getElementById('goal-active-view');
    emptyView?.classList.add('hidden');
    activeView?.classList.remove('hidden');
    if (goalInput) {
      goalInput.value = activeSearchReference?.normalizedQuery || '';
    }
    if (slider) slider.value = 40000;
    if (budgetInput) budgetInput.value = '';
    if (budgetVal) budgetVal.innerText = '₹40,000';
    if (catSelect) catSelect.value = 'general';
    if (sortSelect) sortSelect.value = 'value';
    goalInput?.focus();
  });
}

async function renderActiveGoalsList() {
  const container = document.getElementById('goals-carousel-container');
  if (!container) return;
  if (typeof KestrelStorage === 'undefined') return;

  const goals = await KestrelStorage.getAllGoals();
  const currentActive = await KestrelStorage.getActiveGoal();
  const activeId = currentActive ? (currentActive.goal_id || currentActive.id) : (activeGoal ? (activeGoal.goal_id || activeGoal.id) : null);

  if (!goals || goals.length === 0) {
    container.innerHTML = '<div style="font-size:11px; color:var(--text-muted); padding:4px 0;">No saved criteria profiles. Configure one below.</div>';
    return;
  }

  container.innerHTML = '';
  goals.forEach(g => {
    const gid = g.goal_id || g.id;
    const isCurrent = gid && activeId && gid === activeId;
    const item = document.createElement('div');
    item.className = 'goal-list-item';
    item.style.cssText = `
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 7px 10px;
      background: ${isCurrent ? 'rgba(2, 132, 199, 0.14)' : 'var(--bg-surface-elevated)'};
      border: 1px solid ${isCurrent ? '#0284c7' : 'var(--border)'};
      border-radius: 6px;
      cursor: pointer;
    `;

    const desc = g.raw_text_scrubbed || `${g.category || 'General'} (Max ₹${(g.max_price_inr || 0).toLocaleString('en-IN')})`;
    const budgetText = g.max_price_inr ? `₹${g.max_price_inr.toLocaleString('en-IN')}` : 'Uncapped';

    item.innerHTML = `
      <div style="flex:1; overflow:hidden;">
        <div style="font-size:11.5px; font-weight:600; color:var(--text-main); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
          ${isCurrent ? '[Active] ' : ''}${escapeHtml(desc)}
        </div>
        <div style="font-size:10px; color:var(--text-muted); margin-top:2px;">
          Ceiling: <span style="color:var(--primary-light); font-weight:600;">${budgetText}</span> • Category: ${escapeHtml(g.category || 'general')}
        </div>
      </div>
      <button class="btn-delete-single-goal" data-id="${escapeHtml(gid)}" style="background:none; border:none; color:var(--text-muted); font-size:12px; cursor:pointer; padding:4px;" title="Remove Profile">✕</button>
    `;

    item.addEventListener('click', async (e) => {
      if (e.target.closest('.btn-delete-single-goal')) return;
      const updated = await KestrelStorage.setActiveGoalId(gid);
      activeGoal = updated || g;
      isGoalFormDirty = false;
      isGoalCategoryManuallyChanged = false;
      isCreatingCustomGoal = false;
      lastParsedBudgetPhrase = '';
      renderGoalView(true);
      await renderActiveGoalsList();
      await notifyActiveTabGoalChanged();
      await refreshContext(true);
    });

    const delBtn = item.querySelector('.btn-delete-single-goal');
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nextAct = await KestrelStorage.deleteGoalById(gid);
      activeGoal = nextAct || null;
      isGoalFormDirty = false;
      isGoalCategoryManuallyChanged = false;
      isCreatingCustomGoal = false;
      lastParsedBudgetPhrase = '';
      renderGoalView(true);
      await renderActiveGoalsList();
      await notifyActiveTabGoalChanged();
      await refreshContext(true);
    });

    container.appendChild(item);
  });
}

function renderGoalView(forceSync = false) {
  const emptyView = document.getElementById('goal-empty-view');
  const activeView = document.getElementById('goal-active-view');
  const goalInput = document.getElementById('goal-text-input');
  const slider = document.getElementById('goal-budget-slider');
  const budgetVal = document.getElementById('budget-val');
  const catSelect = document.getElementById('goal-category-select');
  const sortSelect = document.getElementById('goal-sort-select');
  const reqSummary = document.getElementById('goal-requirements-summary');

  renderActiveGoalsList();

  if (!activeGoal || activeGoal.status !== 'ACTIVE') {
    if (isCreatingCustomGoal) {
      emptyView?.classList.add('hidden');
      activeView?.classList.remove('hidden');
      return;
    }
    lastRenderedGoalId = null;
    emptyView?.classList.remove('hidden');
    activeView?.classList.add('hidden');
  } else {
    emptyView?.classList.add('hidden');
    activeView?.classList.remove('hidden');

    const currentGoalId = activeGoal.goal_id || activeGoal.id || null;
    const goalChanged = Boolean(currentGoalId && currentGoalId !== lastRenderedGoalId);
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const isEditingInsideForm = Boolean(
      isGoalFormDirty ||
      (activeView && activeEl && typeof activeView.contains === 'function' && activeView.contains(activeEl) &&
       /^(INPUT|SELECT|TEXTAREA)$/i.test(activeEl.tagName || ''))
    );

    if (forceSync || goalChanged || !isEditingInsideForm) {
      if ((forceSync || goalChanged) && activeView && activeEl && typeof activeView.contains === 'function' && activeView.contains(activeEl) && typeof activeEl.blur === 'function') {
        activeEl.blur();
      }
      if (goalInput) goalInput.value = activeGoal.raw_text_scrubbed || '';
      if (activeGoal.max_price_inr && slider && budgetVal) {
        const budget = activeGoal.max_price_inr;
        if (budget > parseInt(slider.max, 10)) {
          slider.max = Math.max(500000, budget);
        }
        slider.value = budget;
        const budgetInput = document.getElementById('goal-budget-input');
        if (budgetInput) budgetInput.value = budget;
        budgetVal.innerText = `₹${budget.toLocaleString('en-IN')}`;
      }
      if (catSelect) {
        let canonicalCat = activeGoal.category || 'general';
        if (typeof FitChecker !== 'undefined' && typeof FitChecker.mapToCanonicalCategory === 'function') {
          canonicalCat = FitChecker.mapToCanonicalCategory(canonicalCat);
        } else if (typeof KestrelNormalize !== 'undefined' && typeof KestrelNormalize.normalizeCategory === 'function') {
          canonicalCat = KestrelNormalize.normalizeCategory(canonicalCat);
        }
        const hasOption = Array.from(catSelect.options || []).some(opt => opt.value === canonicalCat);
        catSelect.value = hasOption ? canonicalCat : 'general';
      }
      if (activeGoal.sort_by && sortSelect) {
        sortSelect.value = activeGoal.sort_by;
      }
      isGoalCategoryManuallyChanged = false;
      lastRenderedGoalId = currentGoalId;
    }

    if (reqSummary) {
      reqSummary.innerHTML = '';
      const req = activeGoal.requirements || {};
      if (req.use_cases && req.use_cases.length > 0) {
        const div = document.createElement('div');
        div.style.cssText = 'font-size:11px; color:var(--text-muted); margin-bottom:4px;';
        div.innerHTML = `<strong>Workloads:</strong> ${escapeHtml(req.use_cases.join(', '))}`;
        reqSummary.appendChild(div);
      }
      if (req.min_ram_gb) {
        const div = document.createElement('div');
        div.style.cssText = 'font-size:11px; color:var(--text-muted); margin-bottom:4px;';
        div.innerHTML = `<strong>Minimum Memory:</strong> ${escapeHtml(req.min_ram_gb)} GB`;
        reqSummary.appendChild(div);
      }
    }
  }
}

function renderOtherRetailersCard(retailers, productTitle) {
  const container = document.getElementById('compare-other-retailers');
  if (!container) return;
  if (!Array.isArray(retailers) || retailers.length === 0) {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }
  const chipsHtml = retailers.map(r => {
    let safeUrl = (r.url && (r.url.startsWith('https://') || r.url.startsWith('http://'))) ? r.url : '#';
    safeUrl = resolveDirectDestinationUrl(safeUrl, r.store, productTitle || '');
    if (typeof AffiliateEngine !== 'undefined' && safeUrl !== '#') {
      safeUrl = AffiliateEngine.transformUrl(safeUrl);
    }
    return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="other-retailer-chip">${escapeHtml(r.store)} ↗</a>`;
  }).join('');

  container.classList.remove('hidden');
  container.innerHTML = `
    <div class="other-retailers-title">Search Other Retailers</div>
    <div class="other-retailers-chips">${chipsHtml}</div>
  `;
}

function renderComparisonTable() {
  const activeKey = _productSig(activeProduct);
  // Never wipe already-rendered comparison results or fire duplicate requests for the same product
  if (activeKey && ((activeKey === lastRenderedCompareKey && lastCompareRendered) || inFlightCompareKey === activeKey)) {
    return;
  }
  lastCompareMatches = [];
  const tbody = document.getElementById('compare-tbody');
  const otherCard = document.getElementById('compare-other-retailers');
  if (!tbody) return;

  if (!activeProduct || !activeProduct.price) {
    lastRenderedCompareKey = '';
    inFlightCompareKey = '';
    lastCompareRendered = false;
    tbody.innerHTML = '<tr><td colspan="4" class="text-muted" style="text-align:center; padding:14px;">No active product loaded</td></tr>';
    if (otherCard) { otherCard.classList.add('hidden'); otherCard.innerHTML = ''; }
    return;
  }

  lastRenderedCompareKey = activeKey;
  inFlightCompareKey = activeKey;
  lastCompareRendered = false;

  const currentStore = activeProduct.store || 'Active Merchant';
  tbody.innerHTML = `
    <tr>
      <td><strong>${escapeHtml(currentStore)}</strong> <span class="text-muted">(Active)</span></td>
      <td>₹${activeProduct.price.toLocaleString('en-IN')}</td>
      <td>Baseline</td>
      <td><span class="text-muted">Viewing</span></td>
    </tr>
    <tr>
      <td colspan="4" class="text-muted" style="text-align:center; font-size:11px; padding:10px;">Querying multi-merchant price matrix...</td>
    </tr>
  `;
  if (otherCard) { otherCard.classList.add('hidden'); otherCard.innerHTML = ''; }

  chrome.runtime.sendMessage({
    type: 'COMPARE_PRODUCT',
    product: activeProduct
  }, (res) => {
    if (inFlightCompareKey === activeKey) inFlightCompareKey = '';
    // Ignore stale response if user already navigated to a different product
    if (_productSig(activeProduct) !== activeKey) return;
    const baselineRow = `
      <tr>
        <td><strong>${escapeHtml(currentStore)}</strong> <span class="text-muted">(Active)</span></td>
        <td>₹${activeProduct.price.toLocaleString('en-IN')}</td>
        <td>Baseline</td>
        <td><span class="text-muted">Viewing</span></td>
      </tr>
    `;

    if (!res) {
      lastRenderedCompareKey = '';
      lastCompareRendered = false;
      lastCompareMatches = [];
      checkBackendStatus();
      const cleanTitle = (activeProduct.title || '').replace(/\([^\)]*\)/g, '').trim().split(/\s+/).slice(0, 7).join(' ');
      const offlineRows = getCategoryFallbackStores(activeProduct.title || cleanTitle, currentStore);
      tbody.innerHTML = baselineRow + `
        <tr>
          <td colspan="4" class="text-muted" style="text-align:center; font-size:11px; padding:10px;">Live comparison timed out or unavailable. Use the retailer links below to compare manually.</td>
        </tr>
      `;
      renderOtherRetailersCard(offlineRows, activeProduct.title || cleanTitle);
      return;
    }

    if (res.error) {
      lastCompareMatches = [];
      lastRenderedCompareKey = '';
      checkBackendStatus();
      const cleanTitle = (activeProduct.title || '').replace(/\([^\)]*\)/g, '').trim().split(/\s+/).slice(0, 7).join(' ');
      const offlineRows = getCategoryFallbackStores(activeProduct.title || cleanTitle, currentStore);
      tbody.innerHTML = baselineRow + `
        <tr>
          <td colspan="4" class="text-muted" style="text-align:center; font-size:11px; padding:10px;">Live comparison unavailable offline. Use the retailer links below to compare manually.</td>
        </tr>
      `;
      renderOtherRetailersCard(offlineRows, activeProduct.title || cleanTitle);
      return;
    }

    if (!Array.isArray(res.matches) && !res.best_deal) {
      lastCompareMatches = [];
      lastRenderedCompareKey = '';
      lastCompareRendered = false;
      const cleanTitle = (activeProduct.title || '').replace(/\([^\)]*\)/g, '').trim().split(/\s+/).slice(0, 7).join(' ');
      const offlineRows = getCategoryFallbackStores(activeProduct.title || cleanTitle, currentStore);
      tbody.innerHTML = baselineRow + `
        <tr>
          <td colspan="4" class="text-muted" style="text-align:center; font-size:11px; padding:10px;">Live comparison timed out or unavailable. Use the retailer links below to compare manually.</td>
        </tr>
      `;
      renderOtherRetailersCard(offlineRows, activeProduct.title || cleanTitle);
      return;
    }
    const matches = res.matches || (res.best_deal ? [res.best_deal] : []);
    const verifiedMatches = [];
    const searchFallbacks = [];

    matches.forEach(m => {
      if (!m || !m.store) return;
      const isSearchFallback = Boolean((m.is_search_url && m.cheaperBy === 0 && m.price === activeProduct.price) || !m.price || m.price <= 0);
      if (isSearchFallback) {
        searchFallbacks.push(m);
      } else {
        verifiedMatches.push(m);
      }
    });

    let rowsHtml = baselineRow;

    if (verifiedMatches.length === 0) {
      rowsHtml += `
        <tr>
          <td colspan="4" class="text-muted" style="text-align:center; font-size:11px; padding:10px;">No competing verified merchant prices found for this exact model.</td>
        </tr>
      `;
    } else {
      verifiedMatches.forEach(m => {
        const priceDisplay = `₹${(m.price || 0).toLocaleString('en-IN')}`;
        let diffDisplay = '';
        if (m.cheaperBy > 0) {
          diffDisplay = `<span class="text-green font-bold">-₹${m.cheaperBy.toLocaleString('en-IN')}</span>`;
        } else if (m.price === activeProduct.price) {
          diffDisplay = `<span class="text-muted">Parity</span>`;
        } else {
          const extra = m.price - (activeProduct.price || 0);
          diffDisplay = `<span class="text-muted">+₹${extra.toLocaleString('en-IN')}</span>`;
        }

        let safeUrl = (m.url && (m.url.startsWith('https://') || m.url.startsWith('http://'))) ? m.url : '#';
        safeUrl = resolveDirectDestinationUrl(safeUrl, m.store, activeProduct.title || '');
        if (typeof AffiliateEngine !== 'undefined' && safeUrl !== '#') {
          safeUrl = AffiliateEngine.transformUrl(safeUrl);
        }

        const btnText = m.is_search_url ? 'Search ↗' : 'View ↗';

        rowsHtml += `
          <tr>
            <td><strong>${escapeHtml(m.store)}</strong></td>
            <td class="${m.cheaperBy > 0 ? 'text-green font-bold' : ''}">${priceDisplay}</td>
            <td>${diffDisplay}</td>
            <td>
              <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="compare-action-btn">${btnText}</a>
            </td>
          </tr>
        `;
      });
    }

    lastCompareMatches = verifiedMatches.slice();
    lastCompareRendered = true;
    tbody.innerHTML = rowsHtml;
    let combinedFallbacks = searchFallbacks.slice();
    if (verifiedMatches.length < 3 && combinedFallbacks.length === 0) {
      const existingStores = new Set([currentStore.toLowerCase(), ...verifiedMatches.map(m => String(m.store || '').toLowerCase())]);
      const extraStores = getCategoryFallbackStores(activeProduct.title || '', currentStore)
        .filter(s => !existingStores.has(String(s.store || '').toLowerCase()));
      combinedFallbacks = extraStores.slice(0, 3);
    }
    renderOtherRetailersCard(combinedFallbacks, activeProduct.title || '');
  });
}

function setupReviews() {
  document.getElementById('btn-refresh-reviews')?.addEventListener('click', () => loadReviews(true));
}

function loadReviews() {
  const force = arguments[0] === true;
  const prosList = document.getElementById('review-pros');
  const consList = document.getElementById('review-cons');
  const compList = document.getElementById('review-complaints');
  const noteEl = document.getElementById('review-sample-note');
  const bannerContainer = document.getElementById('review-banner-container');

  if (!activeProduct || !activeProduct.title) {
    lastRenderedReviewsKey = '';
    inFlightReviewsKey = '';
    lastReviewsRendered = false;
    if (bannerContainer) bannerContainer.innerHTML = '';
    if (prosList) prosList.innerHTML = '<li class="text-muted">No active product selected</li>';
    if (consList) consList.innerHTML = '<li class="text-muted">No active product selected</li>';
    if (compList) compList.innerHTML = '<li class="text-muted">No active product selected</li>';
    return;
  }

  const reqProductSig = _productSig(activeProduct);
  if (!force && reqProductSig && ((reqProductSig === lastRenderedReviewsKey && lastReviewsRendered) || inFlightReviewsKey === reqProductSig)) {
    return;
  }

  lastRenderedReviewsKey = reqProductSig;
  inFlightReviewsKey = reqProductSig;
  lastReviewsRendered = false;

  if (bannerContainer) bannerContainer.innerHTML = '';
  if (prosList) prosList.innerHTML = '<li class="text-muted">Analyzing highlights...</li>';
  if (consList) consList.innerHTML = '<li class="text-muted">Evaluating trade-offs...</li>';
  if (compList) compList.innerHTML = '<li class="text-muted">Checking buyer considerations...</li>';
  if (noteEl) noteEl.innerText = `Analyzing ${(activeProduct.title || 'product').slice(0, 48)}...`;

  chrome.runtime.sendMessage({
    type: 'GET_REVIEWS_SUMMARY',
    product: activeProduct
  }, (res) => {
    if (inFlightReviewsKey === reqProductSig) inFlightReviewsKey = '';
    if (_productSig(activeProduct) !== reqProductSig) return;
    if (!res || res.error) {
      lastRenderedReviewsKey = '';
      lastReviewsRendered = false;
      if (bannerContainer) bannerContainer.innerHTML = '';
      if (noteEl) noteEl.innerText = 'Review telemetry currently unavailable.';
      return;
    }
    lastReviewsRendered = true;

    if (bannerContainer) {
      if (res.analysis_type === 'customer_reviews') {
        const count = res.review_count !== undefined ? res.review_count : ((activeProduct.reviews || []).length);
        bannerContainer.innerHTML = `<div class="badge-status-pill" style="background:rgba(16,185,129,0.14); color:#34d399; border:1px solid rgba(16,185,129,0.3); margin-bottom:8px;">Customer Review Telemetry (${count} verified samples)</div>`;
      } else if (res.analysis_type === 'specification_analysis') {
        bannerContainer.innerHTML = `<div class="badge-status-pill badge-neutral" style="margin-bottom:8px; line-height:1.4; display:flex; flex-direction:column; align-items:flex-start; gap:4px; padding:8px 10px;"><strong>AI Spec Analysis</strong> <span style="display:block; font-size:10px; font-weight:normal; opacity:0.9;">No buyer reviews loaded — evaluated from product specs &amp; category standards.</span></div>`;
      } else {
        bannerContainer.innerHTML = '';
      }
    }

    if (prosList) {
      prosList.innerHTML = '';
      (res.pros || []).forEach(p => {
        const li = document.createElement('li');
        li.textContent = p;
        prosList.appendChild(li);
      });
      if ((res.pros || []).length === 0) {
        prosList.innerHTML = `<li>Competitive hardware configuration for ${escapeHtml(activeProduct.title.slice(0, 45))}</li>`;
      }
    }
    if (consList) {
      consList.innerHTML = '';
      (res.cons || []).forEach(c => {
        const li = document.createElement('li');
        li.textContent = c;
        consList.appendChild(li);
      });
      if ((res.cons || []).length === 0) {
        consList.innerHTML = '<li>Standard segment trade-offs apply under peak continuous load</li>';
      }
    }
    if (compList) {
      compList.innerHTML = '';
      (res.frequent_complaints || []).forEach(f => {
        const li = document.createElement('li');
        li.textContent = f;
        compList.appendChild(li);
      });
      if ((res.frequent_complaints || []).length === 0) {
        compList.innerHTML = '<li>No recurring hardware defects identified; verify seller warranty terms</li>';
      }
    }
    if (noteEl) {
      let displayVerdict = (res.verdict || '').replace(/^Specification & Category Benchmark Analysis:\s*/i, '');
      noteEl.innerText = displayVerdict || `Evaluated ${activeProduct.title} against segment standards.`;
    }
  });
}

function renderPriceSparkline(points) {
  const svg = document.getElementById('sparkline-svg');
  const pathEl = document.getElementById('sparkline-path');
  const areaEl = document.getElementById('sparkline-area');
  const lowDot = document.getElementById('sparkline-low-dot');
  const cursorLine = document.getElementById('sparkline-cursor-line');
  const hoverDot = document.getElementById('sparkline-hover-dot');
  const tooltip = document.getElementById('sparkline-tooltip');
  const overlay = document.getElementById('sparkline-overlay');
  const dateStart = document.getElementById('chart-date-start');
  const dateMid = document.getElementById('chart-date-mid');
  const dateEnd = document.getElementById('chart-date-end');

  if (!svg || !points || points.length === 0) return;

  const sortedPoints = [...points].sort((a, b) => new Date(a.date) - new Date(b.date));

  if (sortedPoints.length > 0) {
    const firstDate = String(sortedPoints[0].date || '');
    const lastDate = String(sortedPoints[sortedPoints.length - 1].date || '');
    if (dateStart) dateStart.innerText = firstDate;
    if (dateMid) {
      const distinctDates = new Set(sortedPoints.map(p => String(p.date || '')).filter(Boolean));
      const midDate = sortedPoints.length > 2 ? String(sortedPoints[Math.floor(sortedPoints.length / 2)].date || '') : '';
      if (distinctDates.size >= 3 && midDate && midDate !== firstDate && midDate !== lastDate) {
        dateMid.innerText = midDate;
      } else {
        dateMid.innerText = '';
      }
    }
    if (dateEnd) {
      dateEnd.innerText = (lastDate === firstDate)
        ? (sortedPoints.length > 1 ? `Latest (${sortedPoints.length} pts)` : 'Latest')
        : lastDate;
    }
  }

  const width = 360;
  const height = 140;
  const paddingX = 14;
  const paddingTop = 16;
  const paddingBottom = 16;

  const prices = sortedPoints.map(p => p.price);
  let minP = Math.min(...prices);
  let maxP = Math.max(...prices);

  if (minP === maxP) {
    minP = Math.max(0, minP * 0.95);
    maxP = maxP * 1.05;
  } else {
    const range = maxP - minP;
    minP = Math.max(0, minP - range * 0.08);
    maxP = maxP + range * 0.08;
  }

  const plotW = width - (paddingX * 2);
  const plotH = height - (paddingTop + paddingBottom);

  const coords = sortedPoints.map((pt, i) => {
    const x = paddingX + (i / Math.max(1, sortedPoints.length - 1)) * plotW;
    const normY = (pt.price - minP) / (maxP - minP);
    const y = paddingTop + (1 - normY) * plotH;
    return { x, y, pt };
  });

  let pathD = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const curr = coords[i];
    const next = coords[i + 1];
    const cpx = (curr.x + next.x) / 2;
    pathD += ` C ${cpx.toFixed(1)} ${curr.y.toFixed(1)}, ${cpx.toFixed(1)} ${next.y.toFixed(1)}, ${next.x.toFixed(1)} ${next.y.toFixed(1)}`;
  }

  if (pathEl) pathEl.setAttribute('d', pathD);

  const lastX = coords[coords.length - 1].x.toFixed(1);
  const firstX = coords[0].x.toFixed(1);
  const areaD = `${pathD} L ${lastX} ${height} L ${firstX} ${height} Z`;
  if (areaEl) areaEl.setAttribute('d', areaD);

  let lowestIdx = 0;
  let actualLowest = prices[0];
  prices.forEach((p, idx) => {
    if (p < actualLowest) {
      actualLowest = p;
      lowestIdx = idx;
    }
  });

  const lowCoord = coords[lowestIdx];
  if (lowDot) {
    if (
      coords.length >= 2 &&
      lowCoord &&
      Number.isFinite(lowCoord.x) && Number.isFinite(lowCoord.y) &&
      lowCoord.x >= 0 && lowCoord.x <= width &&
      lowCoord.y >= 0 && lowCoord.y <= height
    ) {
      lowDot.setAttribute('cx', lowCoord.x.toFixed(1));
      lowDot.setAttribute('cy', lowCoord.y.toFixed(1));
      lowDot.style.display = 'block';
    } else {
      lowDot.style.display = 'none';
    }
  }

  if (overlay) {
    overlay.onmousemove = (e) => {
      const rect = svg.getBoundingClientRect();
      const mouseX = ((e.clientX - rect.left) / rect.width) * width;

      let closest = coords[0];
      let minDiff = Infinity;
      for (const c of coords) {
        const diff = Math.abs(c.x - mouseX);
        if (diff < minDiff) {
          minDiff = diff;
          closest = c;
        }
      }

      if (cursorLine) {
        cursorLine.setAttribute('x1', closest.x.toFixed(1));
        cursorLine.setAttribute('x2', closest.x.toFixed(1));
        cursorLine.style.display = 'block';
      }
      if (hoverDot) {
        hoverDot.setAttribute('cx', closest.x.toFixed(1));
        hoverDot.setAttribute('cy', closest.y.toFixed(1));
        hoverDot.style.display = 'block';
      }
      if (tooltip) {
        tooltip.innerText = `${closest.pt.date} • ₹${closest.pt.price.toLocaleString('en-IN')}`;
        tooltip.style.display = 'block';
        const leftPercent = (closest.x / width) * 100;
        tooltip.style.left = `${Math.min(85, Math.max(15, leftPercent))}%`;
      }
    };

    overlay.onmouseleave = () => {
      if (cursorLine) cursorLine.style.display = 'none';
      if (hoverDot) hoverDot.style.display = 'none';
      if (tooltip) tooltip.style.display = 'none';
    };
  }
}

function loadPriceHistory() {
  if (!activeProduct) return;

  const currentEl = document.getElementById('hist-current');
  const lowestEl = document.getElementById('hist-lowest');
  const avgEl = document.getElementById('hist-average');
  const highestEl = document.getElementById('hist-highest');
  const volatilityEl = document.getElementById('hist-volatility');
  const verdictTitle = document.getElementById('price-verdict-title');
  const verdictText = document.getElementById('price-verdict-text');
  const listEl = document.getElementById('history-points-list');
  const buyWaitBadge = document.getElementById('buy-wait-badge');
  const buyWaitAdvice = document.getElementById('buy-wait-advice');

  const knownPrice = activeProduct?.price || 0;
  if (currentEl) currentEl.innerText = `₹${knownPrice.toLocaleString('en-IN')}`;
  if (lowestEl) lowestEl.innerText = `₹${knownPrice.toLocaleString('en-IN')}`;
  if (avgEl) avgEl.innerText = `₹${knownPrice.toLocaleString('en-IN')}`;
  if (highestEl) highestEl.innerText = `₹${knownPrice.toLocaleString('en-IN')}`;
  if (volatilityEl) volatilityEl.innerText = '0.0%';

  chrome.runtime.sendMessage({
    type: 'GET_PRICE_HISTORY',
    product: activeProduct,
    days: 90
  }, (res) => {
    if (!res || res.error) {
      if (verdictTitle) verdictTitle.innerText = 'Price Telemetry Active';
      if (verdictText) verdictText.innerText = `Baseline price recorded at ₹${knownPrice.toLocaleString('en-IN')}. Historical curves populate as observations accumulate.`;
      const svgEl = document.getElementById('sparkline-svg');
      let fallbackEl = document.getElementById('sparkline-fallback-box');
      if (svgEl) svgEl.style.display = 'none';
      if (!fallbackEl) {
        fallbackEl = document.createElement('div');
        fallbackEl.id = 'sparkline-fallback-box';
        fallbackEl.style.cssText = 'padding: 22px 14px; text-align: center; color: var(--text-muted); font-size: 11.5px; line-height: 1.5; background: var(--bg-surface); border-radius: 6px; border: 1px dashed var(--border);';
        document.getElementById('sparkline-container')?.appendChild(fallbackEl);
      }
      fallbackEl.style.display = 'block';
      fallbackEl.innerHTML = `
        <div style="font-weight: 600; color: var(--text-main); margin-bottom: 4px;">Price Telemetry Initialized</div>
        Recorded ₹${knownPrice.toLocaleString('en-IN')} as today's baseline observation.
      `;
      return;
    }

    if (currentEl) currentEl.innerText = `₹${(res.current_price || knownPrice).toLocaleString('en-IN')}`;
    if (lowestEl) lowestEl.innerText = `₹${(res.lowest_price || knownPrice).toLocaleString('en-IN')}`;
    if (avgEl) avgEl.innerText = `₹${(res.average_price || knownPrice).toLocaleString('en-IN')}`;
    if (highestEl) highestEl.innerText = `₹${(res.highest_price || knownPrice).toLocaleString('en-IN')}`;
    if (volatilityEl) volatilityEl.innerText = `${res.volatility_percentage || 0.0}%`;

    if (res.has_historical_data === false || res.data_status === 'insufficient_history' || res.data_status === 'insufficient_data') {
      if (verdictTitle) verdictTitle.innerText = 'Price Telemetry Active';
      if (verdictText) verdictText.innerText = res.message || res.verdict || 'Price tracking active. Historical curve will establish as observations accumulate.';
    } else {
      if (verdictTitle) {
        verdictTitle.innerText = res.verdict_code === 'BEST_DEAL' ? '90-Day Low Price' : (res.verdict_code === 'BELOW_AVERAGE' ? 'Below 90-Day Mean' : 'Standard Market Price');
      }
      if (verdictText) {
        verdictText.innerText = res.verdict || '';
      }
    }

    const svgEl = document.getElementById('sparkline-svg');
    let fallbackEl = document.getElementById('sparkline-fallback-box');
    const historyNoticeEl = document.getElementById('history-fallback-notice');
    const hasMultiPointHistory = Array.isArray(res.history_points) && res.history_points.length >= 2;

    if (!hasMultiPointHistory && (res.has_historical_data === false || res.data_status === 'insufficient_history' || res.data_status === 'insufficient_data')) {
      if (svgEl) svgEl.style.display = 'none';
      if (historyNoticeEl) historyNoticeEl.style.display = 'block';
      if (!fallbackEl) {
        fallbackEl = document.createElement('div');
        fallbackEl.id = 'sparkline-fallback-box';
        fallbackEl.style.cssText = 'padding: 22px 14px; text-align: center; color: var(--text-muted); font-size: 11.5px; line-height: 1.5; background: var(--bg-surface); border-radius: 6px; border: 1px dashed var(--border);';
        document.getElementById('sparkline-container')?.appendChild(fallbackEl);
      }
      fallbackEl.style.display = 'block';
      const trackedSince = (res.history_points && res.history_points.length > 0 && res.history_points[0].date)
        ? res.history_points[0].date
        : new Date().toISOString().split('T')[0];
      fallbackEl.innerHTML = `
        <div style="font-weight: 600; color: var(--text-main); margin-bottom: 4px;">Baseline Observation Recorded (${escapeHtml(trackedSince)})</div>
        ${escapeHtml(res.message || res.verdict || 'Historical trend curve will render once multiple dates are observed.')}
      `;
    } else if (res.history_points && res.history_points.length > 0) {
      if (fallbackEl) fallbackEl.style.display = 'none';
      if (historyNoticeEl) historyNoticeEl.style.display = 'none';
      if (svgEl) svgEl.style.display = 'block';
      renderPriceSparkline(res.history_points);
    }

    if (listEl) {
      listEl.innerHTML = '';
      (res.history_points || []).slice(-10).reverse().forEach(p => {
        const li = document.createElement('li');
        const spanDate = document.createElement('span');
        spanDate.textContent = p.date;
        const strongPrice = document.createElement('strong');
        strongPrice.textContent = `₹${(p.price || 0).toLocaleString('en-IN')}`;
        li.appendChild(spanDate);
        li.appendChild(document.createTextNode(' '));
        li.appendChild(strongPrice);
        listEl.appendChild(li);
      });
    }
  });

  chrome.runtime.sendMessage({
    type: 'GET_BUY_VS_WAIT',
    product: activeProduct
  }, (res) => {
    if (!res || res.error) return;
    if (buyWaitBadge) {
      const rec = typeof res.recommendation === 'string' ? res.recommendation.replace(/_/g, ' ') : 'FAIR VALUATION';
      buyWaitBadge.innerText = rec;
      buyWaitBadge.className = res.recommendation === 'BUY_NOW' ? 'state-pill pill-green' : 'state-pill pill-yellow';
    }
    if (buyWaitAdvice) {
      buyWaitAdvice.innerText = res.advice || '';
    }
  });
}

async function loadOffSiteIntel() {
  const force = arguments[0] === true;
  if (!activeProduct) {
    lastRenderedIntelKey = '';
    inFlightIntelKey = '';
    lastIntelRendered = false;
    return;
  }

  const reqProductSig = _productSig(activeProduct);
  if (!force && reqProductSig && ((reqProductSig === lastRenderedIntelKey && lastIntelRendered) || inFlightIntelKey === reqProductSig)) {
    return;
  }

  lastRenderedIntelKey = reqProductSig;
  inFlightIntelKey = reqProductSig;
  lastIntelRendered = false;

  const scoreEl = document.getElementById('intel-score');
  const flawsList = document.getElementById('intel-flaws-list');
  const redditText = document.getElementById('intel-reddit-text');
  const durText = document.getElementById('intel-durability-text');

  // Immediately remove stale sources from any prior product before scanning
  document.getElementById('intel-sources-box')?.remove();
  // Show loading state while GET_OFFSITE_SENTIMENT executes
  if (scoreEl) scoreEl.innerText = '...';
  if (flawsList) flawsList.innerHTML = '<li class="text-muted">Scanning community defect reports...</li>';
  if (redditText) redditText.innerText = 'Scanning Reddit & YouTube discussions for this model...';
  if (durText) durText.innerText = 'Evaluating ownership durability telemetry...';

  chrome.runtime.sendMessage({
    type: 'GET_OFFSITE_SENTIMENT',
    product: activeProduct
  }, (res) => {
    if (inFlightIntelKey === reqProductSig) inFlightIntelKey = '';
    if (_productSig(activeProduct) !== reqProductSig) return;

    const existingSourcesBox = document.getElementById('intel-sources-box');
    if (res && res.data_status === 'food_advisory') {
      lastIntelRendered = true;
      if (existingSourcesBox) existingSourcesBox.remove();
      if (scoreEl) scoreEl.innerText = 'N/A';
      if (flawsList) {
        flawsList.innerHTML = '';
        const flaws = Array.isArray(res.hidden_flaws) ? res.hidden_flaws.filter(Boolean) : [];
        if (flaws.length > 0) {
          flaws.forEach(f => {
            const li = document.createElement('li');
            li.textContent = f;
            flawsList.appendChild(li);
          });
        } else {
          flawsList.innerHTML = '<li class="text-muted">No recurring defect threads reported for this model yet.</li>';
        }
      }
      if (redditText) redditText.innerText = res.reddit_consensus || 'External forum sources are limited for packaged food/grocery items.';
      if (durText) durText.innerText = res.long_term_reliability || 'Verify package expiry date and FSSAI/ingredient details.';
      return;
    }

    // Distinguish true backend/network errors from valid "no matching external threads found"
    if (!res || res.error) {
      lastRenderedIntelKey = '';
      lastIntelRendered = false;
      if (existingSourcesBox) existingSourcesBox.remove();
      if (scoreEl) scoreEl.innerText = '—';
      if (flawsList) flawsList.innerHTML = '<li class="text-muted">External defect telemetry currently unavailable.</li>';
      if (durText) durText.innerText = 'Long-term ownership data unavailable.';
      if (redditText) {
        redditText.innerHTML = `
          <div style="padding:10px; background:var(--bg-surface-elevated); border-radius:6px; border:1px solid var(--border); text-align:center;">
            <p style="margin:0 0 8px 0; color:var(--text-muted); font-size:11.5px;">Community consensus telemetry offline.</p>
            <button id="btn-retry-intel" class="btn-action-primary" style="padding:4px 12px; font-size:11px;">Retry Telemetry</button>
          </div>
        `;
        document.getElementById('btn-retry-intel')?.addEventListener('click', () => loadOffSiteIntel(true));
      }
      return;
    }

    const hasPartialSources = Array.isArray(res.sources) && res.sources.length > 0;
    if ((res.data_status === 'unavailable' || res.community_score == null) && !hasPartialSources) {
      lastIntelRendered = true;
      if (existingSourcesBox) existingSourcesBox.remove();
      if (scoreEl) scoreEl.innerText = 'N/A';
      if (flawsList) {
        flawsList.innerHTML = '';
        if (Array.isArray(res.hidden_flaws) && res.hidden_flaws.length > 0) {
          res.hidden_flaws.forEach(f => {
            const li = document.createElement('li');
            li.textContent = f;
            flawsList.appendChild(li);
          });
        } else {
          flawsList.innerHTML = '<li class="text-muted">No recurring defect threads reported for this model yet.</li>';
        }
      }
      if (redditText) {
        redditText.innerText = 'No matching Reddit or YouTube discussions found for this exact SKU.';
      }
      if (durText) {
        durText.innerText = res.long_term_reliability || 'No external ownership threads indexed yet; review store buyer feedback and warranty coverage.';
      }
      return;
    }

    lastIntelRendered = true;
    const numScore = Number(res.community_score);
    const hasYouTubeOnly = Array.isArray(res.sources) && res.sources.some(s => /youtube/i.test(String(s.platform || '')));
    if (scoreEl) {
      if (res.community_score != null && !isNaN(numScore) && numScore > 0) {
        scoreEl.innerText = `${numScore}/10`;
      } else {
        scoreEl.innerText = hasYouTubeOnly ? 'Video' : 'N/A';
      }
    }
    if (flawsList) {
      flawsList.innerHTML = '';
      const flaws = Array.isArray(res.hidden_flaws) ? res.hidden_flaws.filter(Boolean) : [];
      if (flaws.length > 0) {
        flaws.forEach(f => {
          const li = document.createElement('li');
          li.textContent = f;
          flawsList.appendChild(li);
        });
      } else {
        flawsList.innerHTML = '<li class="text-muted">No recurring defect threads reported for this model yet.</li>';
      }
    }
    if (redditText) redditText.innerText = res.reddit_consensus || 'No model-specific forum anomalies found. Verified review sources are listed below.';
    if (durText) durText.innerText = res.long_term_reliability || 'Standard segment reliability profile.';

    if (!res.sources || !Array.isArray(res.sources) || res.sources.length === 0) {
      if (existingSourcesBox) existingSourcesBox.remove();
    } else {
      let sourcesBox = document.getElementById('intel-sources-box');
      if (!sourcesBox && redditText?.parentElement) {
        sourcesBox = document.createElement('div');
        sourcesBox.id = 'intel-sources-box';
        sourcesBox.style.cssText = 'margin-top:10px; padding-top:8px; border-top:1px solid var(--border);';
        redditText.parentElement.appendChild(sourcesBox);
      }
      if (sourcesBox) {
        sourcesBox.innerHTML = '<h5 style="font-size:11px; font-weight:600; margin:0 0 6px 0; color:var(--text-main);">Verified External Sources:</h5>';
        const linkList = document.createElement('ul');
        linkList.style.cssText = 'list-style:none; padding:0; margin:0; font-size:11px;';
        res.sources.forEach(src => {
          if (src.url) {
            const cleanUrl = resolveDirectDestinationUrl(src.url, src.platform || '', activeProduct?.title || '');
            const li = document.createElement('li');
            li.style.marginBottom = '4px';
            const a = document.createElement('a');
            a.href = cleanUrl;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.style.color = 'var(--primary-light)';
            a.style.textDecoration = 'none';
            a.textContent = `[${src.platform}] ${src.channel || src.community || src.title || 'External Reference'} ↗`;
            li.appendChild(a);
            linkList.appendChild(li);
          }
        });
        if (linkList.children.length > 0) {
          sourcesBox.appendChild(linkList);
        }
      }
    }
  });
}

function loadAvailableStoreCoupons(force = false) {
  const container = document.getElementById('available-coupons-list');
  const codeInput = document.getElementById('coupon-code-input');
  if (!container) return;

  const storeKey = String(activeProduct?.store || 'amazon.in').toLowerCase().trim();
  if (!force && lastCouponsStoreKey === storeKey && loadedStoreCoupons.length > 0 && container.querySelector('.coupon-chip')) {
    return;
  }

  chrome.runtime.sendMessage({
    type: 'GET_STORE_COUPONS',
    store: storeKey
  }, (res) => {
    if (!res || !res.coupons || !Array.isArray(res.coupons) || res.coupons.length === 0) {
      loadedStoreCoupons = [];
      lastCouponsStoreKey = '';
      container.innerHTML = '<span class="text-muted" style="font-size:11px;">No active promotional codes found for this merchant.</span>';
      return;
    }

    loadedStoreCoupons = res.coupons.map(c => ({
      ...c,
      code: String(c.code || '').trim(),
      discount_pct: c.discount_pct ?? c.discount_percentage ?? c.discountPct ?? 0,
      discount_flat: c.discount_flat ?? c.flatDiscount ?? 0,
      max_discount: c.max_discount ?? c.maxDiscount ?? 0,
      min_spend: c.min_spend ?? c.min_cart ?? c.minCart ?? 0
    }));
    lastCouponsStoreKey = storeKey;

    container.innerHTML = '';
    const isGenericFallback = Boolean(res.is_generic_fallback || loadedStoreCoupons.every(c => c.unverified_generic));
    if (isGenericFallback) {
      const note = document.createElement('div');
      note.className = 'text-muted';
      note.style.cssText = 'font-size:10.5px; margin-bottom:6px; width:100%;';
      note.textContent = 'No verified store-specific codes for this merchant. General codes below are unverified guesses:';
      container.appendChild(note);
    }
    loadedStoreCoupons.forEach(c => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'coupon-chip';
      const descText = c.unverified_generic
        ? `${c.description || 'General code'} • Unverified guess`
        : (c.description || 'Apply');
      chip.title = `${c.code}: ${descText}`;
      chip.innerHTML = `<strong>${escapeHtml(c.code)}</strong> <span style="font-size:10px; opacity:0.85;">(${escapeHtml(descText)})</span>`;
      chip.addEventListener('click', () => {
        activeSelectedCouponMeta = c;
        if (codeInput) {
          codeInput.value = c.code;
          codeInput.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          renderCouponStacker();
        }
        try { navigator.clipboard?.writeText(c.code).catch(() => {}); } catch (e) {}
        try {
          if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.query) {
            chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
              const activeTab = tabs && tabs[0];
              const tabId = activeTab && activeTab.id;
              const tabUrl = activeTab && activeTab.url ? String(activeTab.url) : '';
              if (tabId && (!tabUrl || /^https?:\/\//i.test(tabUrl))) {
                chrome.tabs.sendMessage(tabId, { type: 'AUTOFILL_COUPON_ON_PAGE', code: c.code }, () => {
                  void chrome.runtime.lastError;
                });
              }
            });
          }
        } catch (e) {}
        showSidepanelToast(`Applied & copied promo code: ${c.code}`);
      });
      container.appendChild(chip);
    });
  });
}

function showSidepanelToast(message, isError = false) {
  const existing = document.getElementById('kestrel-sidepanel-toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.id = 'kestrel-sidepanel-toast';
  toast.className = `sidepanel-toast${isError ? ' toast-error' : ''}`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => { toast.remove(); }, 3800);
}

function setupSmartCartShare() {
  document.getElementById('btn-share-cart')?.addEventListener('click', () => {
    if (!activeProduct) {
      showSidepanelToast('Open a product listing first to export a shareable comparison link.', true);
      return;
    }

    const sharedItems = [
      {
        title: activeProduct.title,
        price: activeProduct.price,
        store: activeProduct.store,
        fit_status: 'green',
        reason: 'Active product listing (Baseline)',
        url: activeProduct.url
      }
    ];
    if (Array.isArray(lastCompareMatches) && lastCompareMatches.length > 0) {
      lastCompareMatches.forEach(m => {
        if (!m || !m.store || !m.price) return;
        const deltaNote = m.cheaperBy > 0
          ? `Cheaper by ₹${m.cheaperBy.toLocaleString('en-IN')}`
          : (m.price === activeProduct.price ? 'Same price as active store' : `₹${(m.price - activeProduct.price).toLocaleString('en-IN')} higher`);
        sharedItems.push({
          title: activeProduct.title,
          price: m.price,
          store: m.store,
          fit_status: m.cheaperBy > 0 ? 'green' : 'yellow',
          reason: deltaNote,
          url: m.url || activeProduct.url
        });
      });
    }

    const isGoalAligned = Boolean(
      activeGoal && activeGoal.status === 'ACTIVE' && typeof FitChecker !== 'undefined' &&
      FitChecker.evaluate(activeGoal, activeProduct).status !== 'red'
    );
    const cartData = {
      title: (activeProduct.title || '').slice(0, 60) || activeGoal?.raw_text_scrubbed || 'Kestrel Product Comparison',
      goal_summary: isGoalAligned ? (activeGoal.raw_text_scrubbed || 'Kestrel Multi-Merchant Comparison') : 'Kestrel Multi-Merchant Comparison',
      items: sharedItems
    };

    chrome.runtime.sendMessage({
      type: 'CREATE_SMART_CART',
      cartData: cartData
    }, async (res) => {
      if (res && res.share_url) {
        const stored = await chrome.storage.local.get(['kestrel_settings', 'kestrel_live_lab_settings']);
        const settingsObj = stored.kestrel_settings || stored.kestrel_live_lab_settings || {};
        const rawBase = settingsObj.backendUrl || '';
        const shareOrigin = (rawBase || 'http://127.0.0.1:8000').replace(/\/+$/, '');
        const fullUrl = `${shareOrigin}${res.share_url}`;
        navigator.clipboard?.writeText(fullUrl).catch(() => {});
        showSidepanelToast(`Comparison link copied: ${fullUrl}`);
      } else {
        showSidepanelToast('Unable to export comparison link right now.', true);
      }
    });
  });
}

function setupCouponStacker() {
  const bankSelect = document.getElementById('coupon-bank-select');
  const codeInput = document.getElementById('coupon-code-input');
  const exchangeInput = document.getElementById('coupon-exchange-input');
  const coinsInput = document.getElementById('coupon-coins-input');
  const testBtn = document.getElementById('btn-test-coupons');

  [bankSelect, codeInput, exchangeInput, coinsInput].forEach(el => {
    el?.addEventListener('input', renderCouponStacker);
    el?.addEventListener('change', renderCouponStacker);
  });

  testBtn?.addEventListener('click', () => {
    const store = activeProduct?.store || 'Amazon India';
    const basePrice = activeProduct?.price || 5000;
    if (typeof DealStackingEngine !== 'undefined') {
      const best = DealStackingEngine.testAvailableCoupons(store, basePrice, loadedStoreCoupons);
      if (best.bestCoupon) {
        codeInput.value = best.bestCoupon;
        renderCouponStacker();
      } else {
        alert('All promotional codes evaluated. Listed price is already optimal.');
      }
    }
  });
}

function renderCouponStacker() {
  const basePriceEl = document.getElementById('stack-base-price');
  const couponDiscEl = document.getElementById('stack-coupon-discount');
  const bankDiscEl = document.getElementById('stack-bank-discount');
  const otherDiscEl = document.getElementById('stack-other-discount');
  const finalPriceEl = document.getElementById('stack-final-price');
  const savingsSummEl = document.getElementById('stack-savings-summary');

  if (!basePriceEl) return;

  const basePrice = Math.max(0, activeProduct?.price || 0);
  const userBank = document.getElementById('coupon-bank-select')?.value || null;
  const couponCode = (document.getElementById('coupon-code-input')?.value || '').trim() || null;

  const exchangeInput = document.getElementById('coupon-exchange-input');
  const coinsInput = document.getElementById('coupon-coins-input');

  let exchangeVal = Math.max(0, parseInt(exchangeInput?.value || '0', 10) || 0);
  let coinsVal = Math.max(0, parseInt(coinsInput?.value || '0', 10) || 0);

  if (exchangeInput && String(exchangeVal) !== exchangeInput.value) {
    exchangeInput.value = String(exchangeVal);
  }
  if (coinsInput && String(coinsVal) !== coinsInput.value) {
    coinsInput.value = String(coinsVal);
  }

  if (basePrice > 0) {
    if (exchangeVal > basePrice) {
      exchangeVal = basePrice;
      if (exchangeInput) exchangeInput.value = exchangeVal;
    }
    if (exchangeVal + coinsVal > basePrice) {
      coinsVal = Math.max(0, basePrice - exchangeVal);
      if (coinsInput) coinsInput.value = coinsVal;
    }
  }

  if (typeof DealStackingEngine !== 'undefined') {
    const res = DealStackingEngine.calculateStackedPrice({
      basePrice,
      couponCode,
      couponMeta: activeSelectedCouponMeta,
      availableCoupons: loadedStoreCoupons,
      userBank,
      exchangeValue: exchangeVal,
      cashbackCoins: coinsVal
    });

    basePriceEl.innerText = `₹${res.basePrice.toLocaleString('en-IN')}`;
    if (couponDiscEl) couponDiscEl.innerText = `-₹${res.couponDiscount.toLocaleString('en-IN')}`;
    if (bankDiscEl) bankDiscEl.innerText = `-₹${res.bankDiscount.toLocaleString('en-IN')}`;
    if (otherDiscEl) otherDiscEl.innerText = `-₹${(res.exchangeDeduction + res.cashbackDeduction).toLocaleString('en-IN')}`;
    if (finalPriceEl) finalPriceEl.innerText = `₹${res.finalPrice.toLocaleString('en-IN')}`;
    if (savingsSummEl) savingsSummEl.innerText = `Estimated Total Savings: ₹${res.totalSavings.toLocaleString('en-IN')} (Subject to merchant checkout eligibility)`;
  } else {
    basePriceEl.innerText = `₹${basePrice.toLocaleString('en-IN')}`;
    if (finalPriceEl) finalPriceEl.innerText = `₹${basePrice.toLocaleString('en-IN')}`;
  }
}

function setupTrackerView() {
  document.getElementById('btn-add-manual-order')?.addEventListener('click', () => {
    const ordersList = document.getElementById('tracker-orders-list');
    if (!ordersList) return;
    const existingForm = document.getElementById('manual-order-inline-form');
    if (existingForm) {
      existingForm.remove();
      return;
    }
    const form = document.createElement('div');
    form.id = 'manual-order-inline-form';
    form.style.cssText = 'display:flex; flex-direction:column; gap:6px; padding:10px; margin-bottom:10px; background:var(--bg-surface-elevated); border:1px solid var(--border); border-radius:8px;';
    form.innerHTML = `
      <input type="text" id="manual-order-title" class="form-input" placeholder="Product name" value="${escapeHtml(activeProduct?.title?.slice(0, 60) || '')}" />
      <div style="display:flex; gap:6px;">
        <input type="number" id="manual-order-price" class="form-input" placeholder="Price paid (₹)" value="${activeProduct?.price || ''}" style="flex:1;" />
        <input type="text" id="manual-order-store" class="form-input" placeholder="Merchant (e.g. Amazon.in)" value="${escapeHtml(activeProduct?.store || 'Amazon.in')}" style="flex:1;" />
      </div>
      <div style="display:flex; gap:6px; justify-content:flex-end;">
        <button type="button" id="manual-order-cancel" class="btn-secondary-sm">Cancel</button>
        <button type="button" id="manual-order-save" class="btn-action-primary" style="padding:4px 10px; font-size:11px;">Save Order</button>
      </div>
    `;
    ordersList.parentElement?.insertBefore(form, ordersList);
    form.querySelector('#manual-order-cancel')?.addEventListener('click', () => form.remove());
    form.querySelector('#manual-order-save')?.addEventListener('click', async () => {
      const title = (form.querySelector('#manual-order-title')?.value || '').trim();
      if (!title) {
        showSidepanelToast('Enter a product name to record the order.', true);
        return;
      }
      const price = parseInt(form.querySelector('#manual-order-price')?.value || '0', 10) || 0;
      const store = (form.querySelector('#manual-order-store')?.value || '').trim() || 'Amazon.in';
      if (typeof PurchaseTracker !== 'undefined') {
        const record = PurchaseTracker.createRecord({
          productId: 'man_' + Date.now().toString(36),
          title,
          store,
          pricePaid: price,
          returnDays: 7,
          warrantyDays: 365,
          source: 'MANUAL_ENTRY'
        });
        const purchases = await KestrelStorage.getPurchases();
        purchases.unshift(record);
        await chrome.storage.local.set({ 'kestrel_purchases': purchases });
        form.remove();
        renderTrackerView();
        showSidepanelToast(`Order recorded: ${title.slice(0, 35)}`);
      }
    });
  });

  document.getElementById('btn-toggle-daemon')?.addEventListener('click', async () => {
    if (!activeProduct) {
      showSidepanelToast('Navigate to a product listing to enable automated price & stock monitoring.', true);
      return;
    }
    const statusText = document.getElementById('daemon-status-text');
    const toggleBtn = document.getElementById('btn-toggle-daemon');
    if (toggleBtn.innerText.includes('Monitoring')) {
      toggleBtn.innerText = 'Enable Monitor';
      if (statusText) {
        statusText.innerText = 'Ready to monitor price and stock changes';
        statusText.style.color = 'var(--text-muted)';
      }
      if (typeof KestrelStorage !== 'undefined' && typeof KestrelStorage.removeWatchItem === 'function') {
        await KestrelStorage.removeWatchItem(activeProduct.product_id, activeProduct.store);
      }
      chrome.runtime.sendMessage({
        type: 'REMOVE_PRICE_WATCH',
        productId: activeProduct.product_id,
        store: activeProduct.store
      }, () => {
        void chrome.runtime.lastError;
        renderWatchlistSection();
        syncMonitorToggleState();
      });
      renderWatchlistSection();
      showSidepanelToast('Stopped price monitoring for this product.');
    } else {
      toggleBtn.innerText = 'Monitoring Active';
      if (statusText) {
        statusText.innerText = `Watching: ${(activeProduct.title || '').slice(0, 32)}...`;
        statusText.style.color = '#34d399';
      }
      chrome.runtime.sendMessage({
        type: 'ADD_PRICE_WATCH',
        product: activeProduct,
        targetPrice: Math.max(1, Math.round((activeProduct.price || 1000) * 0.95)),
        restockWatch: true,
        isRecurring: true
      }, () => {
        void chrome.runtime.lastError;
        renderWatchlistSection();
        syncMonitorToggleState();
      });
    }
  });
}

function findWatchedEntryForProduct(watchedItems, prod) {
  if (!prod || !Array.isArray(watchedItems) || watchedItems.length === 0) return null;
  const pid = String(prod.product_id || '');
  const pStore = String(prod.store || '').toLowerCase();
  return watchedItems.find(w => {
    if (!w) return false;
    if (pid && String(w.product_id || '') === pid) {
      if (!pStore || !w.store || String(w.store).toLowerCase() === pStore) return true;
    }
    return false;
  }) || null;
}

async function syncMonitorToggleState(preloadedWatched = null) {
  const toggleBtn = document.getElementById('btn-toggle-daemon');
  const statusText = document.getElementById('daemon-status-text');
  if (!toggleBtn && !statusText) return;
  let watchedItems = preloadedWatched;
  if (!Array.isArray(watchedItems) && typeof KestrelStorage !== 'undefined' && typeof KestrelStorage.getWatchedItems === 'function') {
    watchedItems = await KestrelStorage.getWatchedItems();
  }
  const list = Array.isArray(watchedItems) ? watchedItems : [];
  const activeMatch = findWatchedEntryForProduct(list, activeProduct);
  if (activeMatch) {
    if (toggleBtn) toggleBtn.innerText = 'Monitoring Active';
    if (statusText) {
      const targetStr = activeMatch.target_price ? ` (Target ₹${Number(activeMatch.target_price).toLocaleString('en-IN')})` : '';
      statusText.innerText = `Watching: ${(activeMatch.title || activeProduct?.title || '').slice(0, 28)}...${targetStr}`;
      statusText.style.color = '#34d399';
    }
  } else if ((!activeProduct || !activeProduct.product_id) && list.length > 0) {
    if (toggleBtn) toggleBtn.innerText = `${list.length} Watched Active`;
    if (statusText) {
      statusText.innerText = `${list.length} product${list.length === 1 ? '' : 's'} actively monitored`;
      statusText.style.color = '#34d399';
    }
  } else {
    if (toggleBtn) toggleBtn.innerText = 'Enable Monitor';
    if (statusText) {
      statusText.innerText = 'Ready to monitor price and stock changes';
      statusText.style.color = 'var(--text-muted)';
    }
  }
}

async function renderWatchlistSection(preloadedWatched = null) {
  const container = document.getElementById('tracker-watchlist-container');
  const countPill = document.getElementById('watchlist-count-pill');
  if (!container) return;

  let watchedItems = preloadedWatched;
  if (!Array.isArray(watchedItems) && typeof KestrelStorage !== 'undefined' && typeof KestrelStorage.getWatchedItems === 'function') {
    watchedItems = await KestrelStorage.getWatchedItems();
  }
  watchedItems = Array.isArray(watchedItems) ? watchedItems : [];

  if (countPill) {
    countPill.innerText = `${watchedItems.length} Watched`;
  }

  if (watchedItems.length === 0) {
    container.innerHTML = '<li class="text-muted">No products watched yet. Click "Enable Monitor" or "Track Price" on any card.</li>';
    return;
  }

  container.innerHTML = '';
  watchedItems.forEach(w => {
    const li = document.createElement('li');
    li.className = 'watchlist-item';
    li.style.cssText = 'display:flex; justify-content:space-between; align-items:flex-start; gap:8px; padding:8px 10px; margin-bottom:6px; background:var(--bg-surface-elevated); border:1px solid var(--border); border-radius:8px;';

    const safeTitle = escapeHtml((w.title || 'Watched Product').slice(0, 62));
    const safeStore = escapeHtml(w.store || 'Store');
    const lastPrice = Number(w.last_price || 0);
    const targetPrice = Number(w.target_price || 0);
    const hasUrl = typeof w.url === 'string' && (w.url.startsWith('https://') || w.url.startsWith('http://'));
    const statusLabel = w.alert_sent ? 'Alert Sent' : (w.restock_watch ? 'Price & Stock' : 'Watching');
    const statusColor = w.alert_sent ? '#fbbf24' : '#34d399';

    const titleMarkup = hasUrl
      ? `<a href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--text-main); text-decoration:none; font-weight:600; font-size:11.5px;">${safeTitle} ↗</a>`
      : `<span style="color:var(--text-main); font-weight:600; font-size:11.5px;">${safeTitle}</span>`;

    li.innerHTML = `
      <div style="flex:1; min-width:0;">
        <div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${titleMarkup}</div>
        <div class="watchlist-price-line" style="font-size:10.5px; color:var(--text-muted); margin-top:3px;">
          <span>${safeStore}</span><span>•</span><span style="white-space:nowrap;">Now: <strong>₹${lastPrice.toLocaleString('en-IN')}</strong></span><span>•</span><span class="watchlist-target-price">Target: <strong style="color:var(--primary-light);">₹${targetPrice.toLocaleString('en-IN')}</strong></span>
        </div>
        <div style="font-size:10px; color:${statusColor}; font-weight:600; margin-top:2px;">${statusLabel}</div>
      </div>
      <button type="button" class="btn-unwatch-item" data-pid="${escapeHtml(w.product_id || '')}" data-store="${escapeHtml(w.store || '')}" data-wid="${escapeHtml(w.watch_id || '')}" title="Remove from Watchlist" style="background:none; border:1px solid var(--border); color:var(--text-muted); border-radius:6px; padding:3px 7px; font-size:10.5px; cursor:pointer; flex-shrink:0;">Unwatch</button>
    `;

    li.querySelector('.btn-unwatch-item')?.addEventListener('click', async () => {
      if (typeof KestrelStorage !== 'undefined' && typeof KestrelStorage.removeWatchItem === 'function') {
        await KestrelStorage.removeWatchItem(w.product_id || w.watch_id, w.store || null);
      }
      chrome.runtime.sendMessage({
        type: 'REMOVE_PRICE_WATCH',
        productId: w.product_id,
        watchId: w.watch_id,
        backendWatchId: w.backend_watch_id || w.watch_id,
        store: w.store
      }, () => { void chrome.runtime.lastError; });
      await renderWatchlistSection();
      await syncMonitorToggleState();
      showSidepanelToast('Removed item from price watchlist.');
    });

    container.appendChild(li);
  });
}

async function renderTrackerView() {
  const listEl = document.getElementById('tracker-orders-list');
  const totalValEl = document.getElementById('spend-total-val');
  const countValEl = document.getElementById('spend-count-val');
  const topStoreEl = document.getElementById('spend-top-store');
  const spendBreakdownEl = document.getElementById('spend-breakdown-list');

  const watchedItems = (typeof KestrelStorage !== 'undefined' && typeof KestrelStorage.getWatchedItems === 'function')
    ? await KestrelStorage.getWatchedItems()
    : [];
  await renderWatchlistSection(watchedItems);
  await syncMonitorToggleState(watchedItems);

  if (!listEl) return;

  const purchases = await KestrelStorage.getPurchases();

  if (purchases.length === 0) {
    listEl.innerHTML = '<li class="text-muted">No orders recorded yet. Completed orders appear here automatically.</li>';
  } else {
    listEl.innerHTML = purchases.map(p => {
      let statusHtml = '';
      if (typeof PurchaseTracker !== 'undefined') {
        const st = PurchaseTracker.getStatus(p);
        statusHtml = `
          <div style="font-size:10.5px; margin-top:3px;">
            <span style="color:${st.isUrgentReturn ? '#f87171' : '#34d399'}; font-weight:600;">
              ${st.returnActive ? `${st.returnDaysLeft}d remaining in return window` : 'Return window closed'}
            </span>
            <span style="color:var(--text-muted); margin-left:8px;">Warranty: ${st.warrantyDaysLeft}d remaining</span>
          </div>
        `;
      }
      const safeTitle = escapeHtml(p.title?.slice(0, 38) || 'Recorded Order');
      const safePrice = (p.price_paid || 0).toLocaleString('en-IN');
      const safeStore = escapeHtml(p.store || 'Merchant');
      const safeDate = escapeHtml(p.purchased_at?.slice(0, 10) || '');
      return `
        <li style="display:block; padding:8px 0; border-bottom:1px solid var(--border);">
          <div style="display:flex; justify-content:space-between; font-weight:600;">
            <span style="color:var(--text-main);">${safeTitle}</span>
            <span>₹${safePrice}</span>
          </div>
          <div style="font-size:10.5px; color:var(--text-muted);">${safeStore} • Date: ${safeDate}</div>
          ${statusHtml}
        </li>
      `;
    }).join('');
  }

  if (typeof PurchaseTracker !== 'undefined') {
    const stats = PurchaseTracker.computeSpendAnalytics(purchases);
    if (totalValEl) totalValEl.innerText = `₹${stats.totalSpend.toLocaleString('en-IN')}`;
    if (countValEl) countValEl.innerText = stats.purchaseCount;

    const topStore = Object.entries(stats.byStore).sort((a, b) => b[1] - a[1])[0];
    if (topStoreEl) topStoreEl.innerText = topStore ? topStore[0] : '—';

    if (spendBreakdownEl) {
      if (Object.keys(stats.byStore).length > 0) {
        spendBreakdownEl.innerHTML = Object.entries(stats.byStore).map(([s, amt]) => `
          <li><span>${escapeHtml(s)}</span> <strong>₹${(amt || 0).toLocaleString('en-IN')}</strong></li>
        `).join('');
      } else {
        spendBreakdownEl.innerHTML = '<li class="text-muted">No expenditure records available.</li>';
      }
    }
  }
}
