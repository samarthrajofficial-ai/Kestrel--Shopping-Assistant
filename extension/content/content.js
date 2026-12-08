/**
 * Kestrel Content Script
 * Injected into store pages. Manages store adapters, DOM extraction, Shadow DOM enterprise badge,
 * universal multi-retailer product card hover badges, and purchase detection.
 */

(function () {
  let currentAdapter = null;
  let shadowRoot = null;
  let lastUrl = window.location.href;
  let badgeRenderRequestId = 0;
  let lastRenderedBadgeKey = '';
  let isRenderingBadge = false;
  let inFlightBadgeKey = '';
  let isSidePanelOpen = false;
  let currentExtractedProduct = null;
  let variantUpdateDebounce = null;
  let searchCardsIntervalId = null;
  let searchStorageListenerRegistered = false;

  const VERIFIED_RETAILER_HOSTS = /amazon\.(?:in|com)|flipkart\.com|croma\.com|reliancedigital\.in|myntra\.com|ajio\.com|nykaa\.com|mdcomputers\.in|vedantcomputers\.com|tatacliq\.com|vijaysales\.com|jiomart\.com|meesho\.com|snapdeal\.com|robu\.in|primeabgb\.com|zepto(?:now)?\.(?:com|co\.in)|blinkit\.com|swiggy\.com|bigbasket\.com|lenskart\.com|pepperfry\.com|boat-lifestyle\.com|gonoise\.com|blingqueen\.in|jewelpanda\.com/i;

  const RETAILER_SEARCH_PATTERNS = {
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
    'robu': 'https://robu.in/?post_type=product&s='
  };

  function resolveDirectRetailerUrl(rawUrl, storeName = '', productTitle = '') {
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
        // Never allow Google Shopping (ibp=oshop / tbm=shop) to open; route directly to the retailer
        const qText = productTitle || parsed.searchParams.get('q') || '';
        const encodedQ = encodeURIComponent(qText.trim());
        const sLower = (storeName || '').toLowerCase().trim();
        for (const [key, pattern] of Object.entries(RETAILER_SEARCH_PATTERNS)) {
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

  function normalizeSearchQuery(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw.replace(/\+/g, ' '));
    } catch (e) {
      decoded = raw.replace(/\+/g, ' ');
    }
    return decoded.replace(/\s+/g, ' ').trim();
  }

  function _quickReadPdpTitleAndPrice() {
    const tEl = document.querySelector('#productTitle, h1.VU-ZEz, h1.yhB1nd, h1');
    const quickTitle = (tEl && (tEl.innerText || tEl.textContent) || '').replace(/\s+/g, ' ').trim();
    const pEl = document.querySelector('#corePriceDisplay_desktop_feature_div .a-price-whole, .priceToPay .a-price-whole, div.Nx9bqj, div._30jeq3, .pdp-price');
    const pText = (pEl && (pEl.innerText || pEl.textContent) || '').replace(/[^\d]/g, '');
    const quickPrice = pText ? parseInt(pText, 10) : 0;
    return { quickTitle, quickPrice };
  }

  function recheckVariantUpdate() {
    if (!currentAdapter || typeof currentAdapter.isProductPage !== 'function' || !currentAdapter.isProductPage()) return;
    if (currentExtractedProduct) {
      const { quickTitle, quickPrice } = _quickReadPdpTitleAndPrice();
      if (quickTitle && quickPrice > 0 && quickTitle === currentExtractedProduct.title && quickPrice === currentExtractedProduct.price) {
        return;
      }
    }
    const updated = currentAdapter.extractProduct();
    if (updated && updated.price && updated.price > 0) {
      if (currentExtractedProduct && currentExtractedProduct.price === updated.price && currentExtractedProduct.title === updated.title) {
        return;
      }
      currentExtractedProduct = updated;
      chrome.runtime.sendMessage({
        type: 'CURRENT_PRODUCT_PAGE',
        product: updated
      });
      chrome.runtime.sendMessage(
        { type: 'GET_PAGE_EVALUATION', product: updated },
        (response) => {
          if (response) {
            const insertionPoint = currentAdapter.getInsertionPoint ? currentAdapter.getInsertionPoint() : null;
            injectShadowBadge(insertionPoint, updated, response, !insertionPoint);
          }
        }
      );
    }
  }

  document.addEventListener('click', (e) => {
    const target = e.target.closest('button, [role="radio"], [data-attr="size"], .size-btn, .swatch, .size-swatch, .size-variant, .size-options');
    if (target) {
      setTimeout(recheckVariantUpdate, 400);
    }
  }, { passive: true });

  document.addEventListener('change', (e) => {
    if (e.target.matches && e.target.matches('select[id*="size" i], select[name*="size" i], select[id*="variant" i], select[id*="dropdown" i]')) {
      setTimeout(recheckVariantUpdate, 400);
    }
  }, { passive: true });

  try {
    chrome.storage.local.get(['kestrel_sidepanel_open', 'kestrel_live_lab_sidepanel_open'], (res) => {
      isSidePanelOpen = Boolean(res && (res.kestrel_sidepanel_open || res.kestrel_live_lab_sidepanel_open));
      updateFloatingVisibility();
    });
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.kestrel_sidepanel_open !== undefined || changes.kestrel_live_lab_sidepanel_open !== undefined) {
        const val = changes.kestrel_sidepanel_open?.newValue ?? changes.kestrel_live_lab_sidepanel_open?.newValue;
        isSidePanelOpen = Boolean(val);
        updateFloatingVisibility();
      }
    });
  } catch (e) {}

  function updateFloatingVisibility() {
    const floatEl = document.getElementById('kestrel-floating-anchor');
    if (floatEl) floatEl.style.display = 'block';
    document.querySelectorAll('#kestrel-inline-badge-root').forEach(el => {
      el.style.display = '';
    });
  }

  function pickAdapter() {
    const url = window.location.href;
    if (window.AmazonAdapter && window.AmazonAdapter.matches(url)) return window.AmazonAdapter;
    if (window.FlipkartAdapter && window.FlipkartAdapter.matches(url)) return window.FlipkartAdapter;
    if (window.RelianceDigitalAdapter && window.RelianceDigitalAdapter.matches(url)) return window.RelianceDigitalAdapter;
    if (window.MyntraAdapter && window.MyntraAdapter.matches(url)) return window.MyntraAdapter;
    if (window.MDComputersAdapter && window.MDComputersAdapter.matches(url)) return window.MDComputersAdapter;
    if (window.VedantAdapter && window.VedantAdapter.matches(url)) return window.VedantAdapter;
    if (window.QuickCommerceAdapter && window.QuickCommerceAdapter.matches(url)) return window.QuickCommerceAdapter;
    return window.DefaultAdapter;
  }

  let pollAbortId = 0;
  let inFlightInitPromise = null;
  let inFlightInitUrl = '';
  let pdpHydrationRetryCount = 0;
  let pdpHydrationRetryTimer = null;
  let survivalGuardTimers = [];
  let survivalRecoveryTimer = null;

  function _isLikelyPdpUrl(urlStr = '') {
    try {
      const targetUrl = urlStr || (typeof window !== 'undefined' && window.location?.href) || '';
      const parsed = new URL(targetUrl);
      const p = parsed.pathname || '';
      if (/^\/cart\/sc_/i.test(p) || /\/search\b/i.test(p)) return false;
      return /\/(?:dp\/|gp\/product\/|p\/|product\/|products\/)/i.test(p) || /\/\d+\/buy(?:\/|$)/i.test(p) || /[?&]pid=/i.test(parsed.search || '');
    } catch (e) {
      return /\/(?:dp|gp\/product|p|product|products)\//i.test(window.location.pathname || '') &&
        !/\/search\b/i.test(window.location.pathname || '');
    }
  }

  function schedulePdpSurvivalGuard() {
    survivalGuardTimers.forEach(t => clearTimeout(t));
    survivalGuardTimers = [];
    const expectedUrl = window.location.href;
    [800, 1800, 2800, 4200].forEach((delayMs) => {
      const t = setTimeout(async () => {
        if (window.location.href !== expectedUrl) return;
        const adapter = pickAdapter();
        if (!adapter || typeof adapter.isProductPage !== 'function' || !adapter.isProductPage()) return;
        const host = document.getElementById('kestrel-inline-badge-root');
        if (!host || !host.isConnected) {
          // React Native Web / SPA hydration replaced the container — re-mount floating on document.body
          await renderKestrelBadge(null, true, true);
        }
        if (/amazon\./i.test(adapter.store || window.location.hostname || '')) {
          try {
            const curRevLen = Array.isArray(currentExtractedProduct?.reviews) ? currentExtractedProduct.reviews.length : 0;
            if (curRevLen < 2) {
              const refreshed = adapter.extractProduct();
              const newRevLen = Array.isArray(refreshed?.reviews) ? refreshed.reviews.length : 0;
              if (refreshed && refreshed.title && (newRevLen >= 2 || newRevLen > curRevLen)) {
                currentExtractedProduct = refreshed;
                chrome.runtime.sendMessage({ type: 'CURRENT_PRODUCT_PAGE', product: refreshed }, () => { void chrome.runtime.lastError; });
              }
            }
          } catch (e) {}
        }
      }, delayMs);
      survivalGuardTimers.push(t);
    });
  }

  let amazonReviewSyncTimers = [];
  function scheduleAmazonDelayedReviewSync(initialProd) {
    amazonReviewSyncTimers.forEach(t => clearTimeout(t));
    amazonReviewSyncTimers = [];
    if (!initialProd || !/amazon\./i.test(initialProd.store || window.location.hostname || '')) return;
    if (Array.isArray(initialProd.reviews) && initialProd.reviews.length >= 2) return;
    const expectedUrl = window.location.href;
    [1000, 2200, 3600].forEach((delayMs) => {
      const t = setTimeout(() => {
        if (window.location.href !== expectedUrl) return;
        const curLen = Array.isArray(currentExtractedProduct?.reviews) ? currentExtractedProduct.reviews.length : 0;
        if (curLen >= 2) return;
        const adp = pickAdapter();
        if (!adp || typeof adp.extractProduct !== 'function') return;
        try {
          const refreshed = adp.extractProduct();
          const newLen = Array.isArray(refreshed?.reviews) ? refreshed.reviews.length : 0;
          if (refreshed && refreshed.title && (newLen >= 2 || newLen > curLen)) {
            currentExtractedProduct = refreshed;
            chrome.runtime.sendMessage({ type: 'CURRENT_PRODUCT_PAGE', product: refreshed }, () => {
              void chrome.runtime.lastError;
            });
          }
        } catch (e) {}
      }, delayMs);
      amazonReviewSyncTimers.push(t);
    });
  }

  async function init() {
    const options = (arguments.length > 0 && arguments[0]) ? arguments[0] : {};
    const forceRestart = Boolean(options && options.forceRestart);
    const runUrl = window.location.href;
    if (!forceRestart && inFlightInitPromise && inFlightInitUrl === runUrl) {
      return inFlightInitPromise;
    }

    const runPromise = (async () => {
      try {
        const sData = await chrome.storage.local.get(['kestrel_settings', 'kestrel_live_lab_settings']);
        const st = sData?.kestrel_settings || sData?.kestrel_live_lab_settings || {};
        const host = (window.location.hostname || '').replace(/^www\./i, '').toLowerCase();
        if (host && Array.isArray(st.disabledSites) && st.disabledSites.includes(host)) {
          return false;
        }
      } catch (e) {}
      currentAdapter = pickAdapter();
      if (!currentAdapter) return false;

      // Check for State D: Purchase Confirmation page
      if (currentAdapter.isThankYouPage()) {
        handlePurchaseDetection();
        return false;
      }

      // Check for F-19: Checkout / Cart page for coupon assistance (strictly on verified retail hosts; never on Kestrel's own /cart/sc_ or localhost)
      const isKestrelOwnHost = /^(?:127\.0\.0\.1|localhost)$/i.test(window.location.hostname || '') ||
        /(?:^|\.)kestrelshopping\.me$/i.test(window.location.hostname || '') ||
        /^\/cart\/sc_/i.test(window.location.pathname || '');
      if (!isKestrelOwnHost && VERIFIED_RETAILER_HOSTS.test(window.location.hostname || '') &&
          /checkout|cart|buy/i.test(window.location.pathname) && !currentAdapter.isProductPage()) {
        renderCheckoutCouponHelper();
        return false;
      }

      // Check for search result / catalog browse pages (do NOT bail out at t=0ms on likely PDP routes still hydrating via SPA/SSR)
      const isLikelyPdpRoute = _isLikelyPdpUrl(window.location.href);
      if (!currentAdapter.isProductPage()) {
        if (!isLikelyPdpRoute) {
          setupSearchResultsBadges();
          // Only infer search queries on verified e-commerce retailer hosts, never on DefaultAdapter arbitrary sites!
          if (VERIFIED_RETAILER_HOSTS.test(window.location.hostname) && currentAdapter !== window.DefaultAdapter) {
            const rawKeywords = currentAdapter.getSearchKeywords ? currentAdapter.getSearchKeywords() : null;
            const searchKeywords = normalizeSearchQuery(rawKeywords);
            if (searchKeywords && (!window.FitChecker || !window.FitChecker.isNonShoppingQuery(searchKeywords))) {
              chrome.runtime.sendMessage({
                type: 'SEARCH_INFERRED',
                query: searchKeywords,
                store: currentAdapter.store || window.location.hostname
              });
            }
          }
          return false;
        }
      }

      // On product detail pages, ensure any prior search-card polling interval is cleared
      if (searchCardsIntervalId) {
        clearInterval(searchCardsIntervalId);
        searchCardsIntervalId = null;
      }

      // Robust SPA Polling: 12 x 150ms (1.8s fast path) + 16 x 250ms (4.0s heavy SPA budget = 5.8s total)
      pollAbortId++;
      const thisRunId = pollAbortId;

      for (let attempt = 0; attempt < 28; attempt++) {
        if (thisRunId !== pollAbortId || window.location.href !== runUrl) return false;

        currentAdapter = pickAdapter();
        const isProd = currentAdapter && currentAdapter.isProductPage();
        const insertion = isProd ? currentAdapter.getInsertionPoint() : null;
        let prod = null;
        try {
          prod = isProd ? currentAdapter.extractProduct() : null;
        } catch (e) {}

        if (isProd && prod && prod.title && (prod.price > 0 || prod.is_out_of_stock === true)) {
          scheduleAmazonDelayedReviewSync(prod);
          await renderKestrelBadge(insertion);
          schedulePdpSurvivalGuard();
          const mounted = Boolean(
            currentExtractedProduct &&
            (currentExtractedProduct.price > 0 || currentExtractedProduct.is_out_of_stock === true) &&
            document.getElementById('kestrel-inline-badge-root')
          );
          if (mounted) {
            pdpHydrationRetryCount = 0;
            if (pdpHydrationRetryTimer) { clearTimeout(pdpHydrationRetryTimer); pdpHydrationRetryTimer = null; }
            return true;
          }
        }

        await new Promise(r => setTimeout(r, attempt < 12 ? 150 : 250));
      }

      if (thisRunId !== pollAbortId || window.location.href !== runUrl) return false;
      currentAdapter = pickAdapter();
      if (currentAdapter && currentAdapter.isProductPage()) {
        let prod = null;
        try { prod = currentAdapter.extractProduct(); } catch (e) {}
        if (prod && prod.title) {
          scheduleAmazonDelayedReviewSync(prod);
          await renderKestrelBadge(null, true);
          schedulePdpSurvivalGuard();
          const mounted = Boolean(
            currentExtractedProduct &&
            (currentExtractedProduct.price > 0 || currentExtractedProduct.is_out_of_stock === true) &&
            document.getElementById('kestrel-inline-badge-root')
          );
          if (mounted) {
            pdpHydrationRetryCount = 0;
            if (pdpHydrationRetryTimer) { clearTimeout(pdpHydrationRetryTimer); pdpHydrationRetryTimer = null; }
            return true;
          }
        }
      }
      if (isLikelyPdpRoute && pdpHydrationRetryCount < 3 && window.location.href === runUrl) {
        pdpHydrationRetryCount++;
        if (pdpHydrationRetryTimer) clearTimeout(pdpHydrationRetryTimer);
        pdpHydrationRetryTimer = setTimeout(() => {
          pdpHydrationRetryTimer = null;
          if (
            window.location.href === runUrl &&
            (!document.getElementById('kestrel-inline-badge-root') ||
              !(currentExtractedProduct && (currentExtractedProduct.price > 0 || currentExtractedProduct.is_out_of_stock === true)))
          ) {
            init({ forceRestart: true });
          }
        }, 1200);
      }
      return false;
    })();

    inFlightInitUrl = runUrl;
    inFlightInitPromise = runPromise;
    try {
      return await runPromise;
    } finally {
      if (inFlightInitPromise === runPromise) {
        inFlightInitPromise = null;
        inFlightInitUrl = '';
      }
    }
  }

  async function handlePurchaseDetection() {
    try {
      let orderInfo = {};
      if (currentAdapter && typeof currentAdapter.extractOrderInfo === 'function') {
        orderInfo = currentAdapter.extractOrderInfo() || {};
      }
      chrome.runtime.sendMessage({
        type: 'ORDER_PURCHASED',
        store: currentAdapter.store || window.location.hostname,
        url: window.location.href,
        pricePaid: orderInfo.pricePaid || 0,
        orderId: orderInfo.orderId || null,
        productTitle: orderInfo.productTitle || document.title
      });
    } catch (e) {
      console.warn('[Kestrel] Purchase detection error:', e);
    }
  }

  async function getDynamicSelectors(storeName) {
    const cleanStore = (storeName || window.location.hostname || '')
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/\.(com|in|org|net)$/, '')
      .replace(/[^a-z0-9]/g, '');
    const storeKey = 'kestrel_dyn_sel_' + cleanStore;
    try {
      const cached = await chrome.storage.local.get([storeKey]);
      if (cached && cached[storeKey] && (Date.now() - cached[storeKey].timestamp < 86400000)) {
        return cached[storeKey].selectors;
      }

      return new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        const timer = setTimeout(() => finish(null), 400);
        try {
          chrome.runtime.sendMessage({ type: 'GET_STORE_SELECTORS', store: cleanStore }, (res) => {
            clearTimeout(timer);
            void chrome.runtime.lastError;
            if (res && res.selectors) {
              chrome.storage.local.set({ [storeKey]: { selectors: res.selectors, timestamp: Date.now() } });
              finish(res.selectors);
            } else {
              finish(null);
            }
          });
        } catch (err) {
          clearTimeout(timer);
          finish(null);
        }
      });
    } catch (e) {
      return null;
    }
  }

  async function renderKestrelBadge(preferredInsertionPoint = null, forceFloating = false, forceRedraw = false) {
    const preProd = currentAdapter ? (() => { try { return currentAdapter.extractProduct(); } catch (e) { return null; } })() : null;
    const preKey = preProd ? `${window.location.href}|${preProd.product_id || ''}|${preProd.price || 0}` : '';
    if (!forceRedraw && preKey && preKey === lastRenderedBadgeKey && document.getElementById('kestrel-inline-badge-root')) {
      return;
    }
    if (!forceRedraw && isRenderingBadge && preKey && preKey === inFlightBadgeKey) {
      return;
    }

    isRenderingBadge = true;
    inFlightBadgeKey = preKey;
    badgeRenderRequestId++;
    const thisRequestId = badgeRenderRequestId;

    try {
      const storeName = currentAdapter?.store || 'amazon';
      const needsDynSelectors = Boolean(
        currentAdapter === window.DefaultAdapter || !preProd || !preProd.title || !(preProd.price > 0)
      );
      const dynSelectors = needsDynSelectors ? await getDynamicSelectors(storeName) : null;

      const isVisibleInsertionNode = (el) => {
        if (!el) return false;
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          try {
            const cs = window.getComputedStyle(el);
            if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return false;
          } catch (e) {}
        }
        if (typeof el.getBoundingClientRect === 'function') {
          const r = el.getBoundingClientRect();
          if (!r || r.width < 1 || r.height < 1) return false;
        } else if (el.offsetParent === null) {
          return false;
        }
        return true;
      };

      const forceFloatingForRnw = Boolean(
        currentAdapter &&
        typeof currentAdapter.isReactNativeWebPdp === 'function' &&
        currentAdapter.isReactNativeWebPdp()
      );
      let insertionPoint = (!forceFloatingForRnw && isVisibleInsertionNode(preferredInsertionPoint)) ? preferredInsertionPoint : null;
      if (!insertionPoint && !forceFloating && !forceFloatingForRnw) {
        if (dynSelectors && dynSelectors.insertion_point) {
          for (const sel of dynSelectors.insertion_point) {
            const el = document.querySelector(sel);
            if (isVisibleInsertionNode(el)) { insertionPoint = el; break; }
          }
        }
        if (!insertionPoint && currentAdapter) {
          const adapterPoint = currentAdapter.getInsertionPoint();
          if (isVisibleInsertionNode(adapterPoint)) {
            insertionPoint = adapterPoint;
          }
        }
        if (!insertionPoint) {
          const visibleH1 = document.querySelector('h1');
          if (isVisibleInsertionNode(visibleH1)) insertionPoint = visibleH1;
        }
      }

      let isFloating = false;
      if (!insertionPoint || forceFloating || forceFloatingForRnw) {
        isFloating = true;
        let floatAnchor = document.getElementById('kestrel-floating-anchor');
        if (!floatAnchor) {
          floatAnchor = document.createElement('div');
          floatAnchor.id = 'kestrel-floating-anchor';
          floatAnchor.style.cssText = 'position:fixed; bottom:20px; right:20px; z-index:2147483647; max-width:350px;';
          document.body.appendChild(floatAnchor);
        }
        floatAnchor.style.display = 'block';
        insertionPoint = floatAnchor;
      }

      let product = currentAdapter ? currentAdapter.extractProduct() : null;
      if (product && dynSelectors) {
        if (dynSelectors.title) {
          for (const sel of dynSelectors.title) {
            const el = document.querySelector(sel);
            if (el && el.innerText.trim()) { product.title = el.innerText.trim(); break; }
          }
        }
        if (dynSelectors.price && (!product.price || product.price <= 0)) {
          for (const sel of dynSelectors.price) {
            const isHeroSel = /#pdp-product-price|data-testid=['"]new-price['"]/i.test(sel);
            const nodes = document.querySelectorAll ? Array.from(document.querySelectorAll(sel)) : [];
            const list = nodes.length > 0 ? nodes : (document.querySelector(sel) ? [document.querySelector(sel)] : []);
            let bestSelPrice = 0;
            for (const el of list) {
              const txt = (el && (el.innerText || el.textContent || '')).trim();
              if (!txt) continue;
              if (!isHeroSel) {
                if (/cashback|instant\s*discount|emi|voucher|coupon/i.test(txt)) continue;
                if (el.closest && el.closest('[class*="offer" i], [class*="cashback" i], [class*="emi" i], [class*="banner" i]')) continue;
              }
              const p = typeof KestrelNormalize !== 'undefined'
                ? (KestrelNormalize.normalizePrice(txt) || 0)
                : (parseInt(txt.replace(/[^\d]/g, ''), 10) || 0);
              if (!isNaN(p) && p > bestSelPrice) bestSelPrice = p;
            }
            if (bestSelPrice > 0) { product.price = bestSelPrice; break; }
          }
        }
      }
      if (
        (!product || !product.title || !product.price || product.price <= 0) &&
        currentExtractedProduct &&
        currentExtractedProduct.url === window.location.href &&
        currentExtractedProduct.price > 0
      ) {
        product = currentExtractedProduct;
      }
      if (!product || !product.title) return;
      if (isFloating) {
        if ((!product.price || product.price <= 0) && !product.is_out_of_stock) return;
        if (!currentAdapter || typeof currentAdapter.isProductPage !== 'function' || !currentAdapter.isProductPage()) return;
      }

      currentExtractedProduct = product;
      const finalKey = `${window.location.href}|${product.product_id || ''}|${product.price || 0}`;
      inFlightBadgeKey = finalKey;

      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const t = setTimeout(done, 700);
        try {
          chrome.runtime.sendMessage({
            type: 'CURRENT_PRODUCT_PAGE',
            product: product
          }, () => {
            clearTimeout(t);
            void chrome.runtime.lastError;
            done();
          });
        } catch (e) {
          clearTimeout(t);
          done();
        }
      });

      const buildLocalFallbackEval = () => {
        const mrpVal = product.mrp || 0;
        const pVal = product.price || 0;
        let pricePosition = null;
        if (mrpVal > pVal && pVal > 0) {
          const discPct = Math.round(((mrpVal - pVal) / mrpVal) * 100);
          pricePosition = `Listed at ₹${pVal.toLocaleString('en-IN')} (${discPct}% below ₹${mrpVal.toLocaleString('en-IN')} MRP)`;
        } else if (pVal > 0) {
          pricePosition = `Listed at ₹${pVal.toLocaleString('en-IN')} on ${product.store || 'store'}`;
        }
        return {
          state: 'A',
          status: 'NONE',
          goal: null,
          searchReference: null,
          priceUnavailable: !(pVal > 0),
          fit: null,
          crossStore: null,
          crossStorePending: Boolean(pVal > 0),
          pricePosition
        };
      };

      const response = await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        const evalTimer = setTimeout(() => finish(buildLocalFallbackEval()), 1000);
        try {
          chrome.runtime.sendMessage({ type: 'GET_PAGE_EVALUATION', product: product, forceRefresh: Boolean(forceRedraw) }, (res) => {
            clearTimeout(evalTimer);
            void chrome.runtime.lastError;
            finish(res || buildLocalFallbackEval());
          });
        } catch (e) {
          clearTimeout(evalTimer);
          finish(buildLocalFallbackEval());
        }
      });

      if (!response) return;
      if (thisRequestId !== badgeRenderRequestId) return;
      lastRenderedBadgeKey = finalKey;
      const card = injectShadowBadge(insertionPoint, product, response, isFloating);
      if (response.crossStorePending && card) {
        chrome.runtime.sendMessage(
          { type: 'COMPARE_PRODUCT', product: product },
          (compRes) => {
            if (thisRequestId !== badgeRenderRequestId) return;
            updateBadgeCrossStoreDeal(card, product, compRes || { error: 'OFFLINE' });
          }
        );
      }
    } finally {
      if (thisRequestId === badgeRenderRequestId) {
        isRenderingBadge = false;
        inFlightBadgeKey = '';
      }
    }
  }

  function _positionFloatingBadgeSafely(host) {
    if (!host || typeof host.getBoundingClientRect !== 'function' || typeof window === 'undefined') return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const hostRect = host.getBoundingClientRect();
    const w = Math.min(Math.max(hostRect.width || 340, 300), 350);
    const h = Math.min(Math.max(hostRect.height || 230, 180), 320);

    // Collect interactive CTA / price / variant / offer / heading rects to avoid overlapping them
    const avoidRects = [];
    try {
      const nodes = document.querySelectorAll('button, [role="button"], h1, [class*="offer" i]');
      for (const el of nodes) {
        if (isKestrelOwnNode(el) || typeof el.getBoundingClientRect !== 'function') continue;
        const r = el.getBoundingClientRect();
        if (!r || r.width < 12 || r.height < 12 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
        // Weight buttons/CTAs & product headings heavily
        const isCritical = el.tagName === 'H1' || el.tagName === 'BUTTON' || el.getAttribute?.('role') === 'button';
        avoidRects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, weight: isCritical ? 5 : 2 });
      }
      // Also avoid visible rupee price spans on Flipkart RNW
      const rupeeNodes = Array.from(document.querySelectorAll('div, span')).slice(0, 600);
      for (const el of rupeeNodes) {
        if (isKestrelOwnNode(el) || (el.children && el.children.length > 1)) continue;
        const txt = (el.innerText || '').trim();
        if (!txt || txt.length > 18 || !/^₹\s*[\d,]+/.test(txt)) continue;
        const r = el.getBoundingClientRect();
        if (r && r.width > 10 && r.height > 10 && r.bottom > 0 && r.top < vh) {
          avoidRects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, weight: 4 });
        }
      }
    } catch (e) {}

    const candidates = [
      { name: 'bottom-left-raised', left: 16, top: Math.max(76, vh - h - 84), css: 'top:auto;right:auto;bottom:84px;left:16px;' },
      { name: 'bottom-left',        left: 16, top: Math.max(76, vh - h - 16), css: 'top:auto;right:auto;bottom:16px;left:16px;' },
      { name: 'top-left-safe',      left: 16, top: 76,                         css: 'top:76px;right:auto;bottom:auto;left:16px;' },
      { name: 'top-right-safe',     left: Math.max(16, vw - w - 16), top: 76,  css: 'top:76px;right:16px;bottom:auto;left:auto;' },
      { name: 'bottom-right',       left: Math.max(16, vw - w - 16), top: Math.max(76, vh - h - 16), css: 'top:auto;right:16px;bottom:16px;left:auto;' }
    ];

    let best = candidates[0];
    let bestScore = Infinity;
    for (const c of candidates) {
      const cLeft = c.left;
      const cTop = c.top;
      const cRight = cLeft + w;
      const cBottom = cTop + h;
      let score = 0;
      for (const a of avoidRects) {
        const ix = Math.max(0, Math.min(cRight, a.right) - Math.max(cLeft, a.left));
        const iy = Math.max(0, Math.min(cBottom, a.bottom) - Math.max(cTop, a.top));
        if (ix > 0 && iy > 0) score += ix * iy * a.weight;
      }
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }

    host.style.cssText = `position:fixed; ${best.css} z-index:2147483647; max-width:340px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.45); border-radius: 10px; overflow: hidden;`;
  }

  function injectShadowBadge(targetElement, product, evalData, isFloating = false) {
    document.querySelectorAll('#kestrel-inline-badge-root').forEach(el => el.remove());

    const host = document.createElement('div');
    host.id = 'kestrel-inline-badge-root';
    if (isFloating) {
      if (!product || ((!product.price || product.price <= 0) && !product.is_out_of_stock)) return;
      if (currentAdapter && typeof currentAdapter.isProductPage === 'function' && !currentAdapter.isProductPage()) return;
      host.style.cssText = 'position:fixed; bottom:20px; right:20px; z-index:2147483647; max-width:360px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.45); border-radius: 10px; overflow: hidden;';
    }

    shadowRoot = host.attachShadow({ mode: 'open' });

    const styleLink = document.createElement('link');
    styleLink.rel = 'stylesheet';
    styleLink.href = chrome.runtime.getURL('content/badge.css');
    shadowRoot.appendChild(styleLink);

    const card = document.createElement('div');
    const status = evalData.fit ? evalData.fit.status : 'grey';
    const deal = (evalData.crossStore && evalData.crossStore.best_deal) ? evalData.crossStore.best_deal : evalData.crossStore;
    const isPulse = Boolean(deal && (deal.cheaperBy >= 500 || deal.savings >= 500));
    card.className = `kestrel-card status-${status}${isPulse ? ' pulse-deal' : ''}`;

    const state = evalData.state; // 'A', 'B', 'C', 'D'
    const fit = evalData.fit || {};
    const crossStore = evalData.crossStore || null;
    const pricePosition = evalData.pricePosition || null;

    const searchRef = evalData.searchReference || null;
    const pausedGoalLabel = evalData.pausedGoalLabel || null;
    const priceUnavailable = Boolean(evalData.priceUnavailable || !product.price || product.price <= 0);

    let headerBadgeHtml = '';
    if (state === 'D') {
      headerBadgeHtml = `<span class="kestrel-badge-tag tag-green">Purchased</span>`;
    } else if (priceUnavailable && state === 'A') {
      headerBadgeHtml = `<span class="kestrel-badge-tag tag-grey">Price Unavailable</span>`;
    } else if (state === 'C_HYBRID') {
      headerBadgeHtml = `<span class="kestrel-badge-tag tag-yellow">New Search</span>`;
    } else if (state === 'B' || state === 'C') {
      const pillText = fit.pillLabel || getFitTagLabel(status, state);
      headerBadgeHtml = `<span class="kestrel-badge-tag tag-${status}">${escapeHtml(pillText)}</span>`;
    } else {
      headerBadgeHtml = `<span class="kestrel-badge-tag tag-grey">Price &amp; Deal Check</span>`;
    }

    let contentHtml = `
      <div class="kestrel-header">
        <div class="kestrel-brand" id="kestrel-brand-header" title="Open Kestrel Workspace">
          <img src="${chrome.runtime.getURL('icons/icon32.png')}" alt="Kestrel" class="kestrel-brand-logo" />
          <span>Kestrel</span>
        </div>
        ${headerBadgeHtml}
      </div>
    `;

    // State C: Ephemeral Search Reference sub-header (clean CSS classes)
    if (state === 'C') {
      const rawQuery = (searchRef && searchRef.normalizedQuery) || (evalData.goal && (evalData.goal.raw_text_scrubbed || evalData.goal.title)) || '';
      const query = normalizeSearchQuery(rawQuery);
      if (query) {
        contentHtml += `
          <div class="kestrel-inferred-header">
            <span>From your search: "<strong>${escapeHtml(query)}</strong>"</span>
            <button id="kestrel-btn-lock-goal" class="kestrel-lock-btn">Pin as Need</button>
          </div>
        `;
      }
    }

    // Hybrid State (Saved Goal + Newer Different Search)
    if (state === 'C_HYBRID') {
      const query = normalizeSearchQuery((searchRef && searchRef.normalizedQuery) || '');
      contentHtml += `
        <div class="kestrel-inferred-header">
          <span>Comparing to your search "<strong>${escapeHtml(query)}</strong>" (Saved goal: ${escapeHtml(pausedGoalLabel || 'Other')} paused for this page)</span>
          <button id="kestrel-btn-lock-goal" class="kestrel-lock-btn">Switch Goal</button>
        </div>
      `;
    }

    // State D: Purchased Mode
    if (state === 'D') {
      contentHtml += `
        <div class="kestrel-purchased-banner">
          Saved to Orders — price alerts muted &amp; return window tracked.
        </div>
      `;
    } else {
      // Scannable telemetry chips: Category, Key Specs, Rating, Stock
      const telemetryChips = [];
      const detectedType = evalData.detectedType || (typeof FitChecker !== 'undefined' && typeof FitChecker.detectProductType === 'function' ? FitChecker.detectProductType(product.title || '') : null);
      const catLabel = evalData.detectedCategoryLabel || (detectedType && typeof FitChecker !== 'undefined' && typeof FitChecker.getCategoryDisplayName === 'function' ? FitChecker.getCategoryDisplayName(detectedType) : null);
      if (catLabel && catLabel !== 'Product') {
        telemetryChips.push(`<span class="kestrel-meta-chip chip-category">${escapeHtml(catLabel)}</span>`);
      }

      const titleStr = product.title || '';
      const ramVal = (product.specs && (product.specs.ram || product.specs.memory)) || ((titleStr.match(/\b(\d+\s*GB)\s*(?:RAM|DDR\d|LPDDR\d)/i) || [])[1] ? `${(titleStr.match(/\b(\d+\s*GB)\s*(?:RAM|DDR\d|LPDDR\d)/i) || [])[1].replace(/\s+/g, '')} RAM` : null);
      if (ramVal && String(ramVal).length <= 18) {
        telemetryChips.push(`<span class="kestrel-meta-chip">${escapeHtml(String(ramVal).trim())}</span>`);
      }
      const storageMatch = titleStr.match(/\b(128\s*GB|256\s*GB|512\s*GB|1\s*TB|2\s*TB)\b/i);
      if (storageMatch && (!ramVal || !String(ramVal).toLowerCase().includes(storageMatch[1].toLowerCase()))) {
        telemetryChips.push(`<span class="kestrel-meta-chip">${escapeHtml(storageMatch[1].replace(/\s+/g, '').toUpperCase())}</span>`);
      }
      const gpuMatch = titleStr.match(/\b((?:RTX|GTX)\s*\d{3,4}(?:\s*Ti|\s*Super)?|RX\s*\d{4}(?:\s*XT)?)\b/i);
      if (gpuMatch) {
        telemetryChips.push(`<span class="kestrel-meta-chip">${escapeHtml(gpuMatch[1].toUpperCase())}</span>`);
      }

      if (product.rating && product.rating > 0) {
        const countPart = product.review_count ? ` (${Number(product.review_count).toLocaleString('en-IN')})` : '';
        telemetryChips.push(`<span class="kestrel-meta-chip chip-rating">${Number(product.rating).toFixed(1)}★${escapeHtml(countPart)}</span>`);
      }

      if (product.is_out_of_stock || product.in_stock === false) {
        telemetryChips.push(`<span class="kestrel-meta-chip chip-stock-out">Out of Stock</span>`);
      } else if (product.in_stock === true) {
        telemetryChips.push(`<span class="kestrel-meta-chip chip-stock-in">In Stock</span>`);
      }

      if (telemetryChips.length > 0) {
        contentHtml += `<div class="kestrel-meta-chips">${telemetryChips.join('')}</div>`;
      }

      if (priceUnavailable) {
        contentHtml += `
          <div class="kestrel-price-position">
            Listed price could not be confirmed on this page.
          </div>
        `;
      } else if (pricePosition) {
        contentHtml += `
          <div class="kestrel-price-position">
            ${escapeHtml(pricePosition)}
          </div>
        `;
      }

      if (state === 'B' || state === 'C' || state === 'C_HYBRID') {
        contentHtml += `
          <div class="kestrel-reason">
            ${escapeHtml(fit.reason || 'Checking product details...')}
          </div>
        `;
        if (fit.bottleneck) {
          contentHtml += `
            <div class="kestrel-bottleneck">
              ${escapeHtml(fit.bottleneck)}
            </div>
          `;
        }
      }

      const deal = (crossStore && crossStore.best_deal) ? crossStore.best_deal : crossStore;
      if (deal && deal.cheaperBy > 0) {
        const directUrl = resolveDirectRetailerUrl(deal.url || '#', deal.store || '', product.title || '');
        const safeUrl = (directUrl && (directUrl.startsWith('https://') || directUrl.startsWith('http://'))) ? directUrl : '#';
        const dealPriceDisplay = deal.price ? `₹${deal.price.toLocaleString('en-IN')}` : '';
        const priceLabel = deal.is_search_url ? 'Estimated Offer' : 'Verified Lower Price';
        contentHtml += `
          <div class="kestrel-cross-store">
            <span>${priceLabel}: <strong>${escapeHtml(dealPriceDisplay)}</strong> on <strong>${escapeHtml(deal.store)}</strong> (Save ₹${deal.cheaperBy.toLocaleString('en-IN')})</span>
            <span class="kestrel-store-link" data-url="${escapeHtml(safeUrl)}" data-store="${escapeHtml(deal.store || '')}">Visit Store ↗</span>
          </div>
        `;
      } else if (evalData.crossStorePending && !priceUnavailable) {
        contentHtml += `
          <div class="kestrel-cross-store-status">
            Checking prices across Indian retailers...
          </div>
        `;
      } else if (crossStore && Array.isArray(crossStore.matches) && crossStore.matches.length > 0) {
        const priced = crossStore.matches.filter(m => m && !m.is_search_url && m.price > 0).map(m => m.price).sort((a, b) => a - b);
        if (priced.length > 0) {
          const rangeNote = priced.length >= 2
            ? ` (₹${priced[0].toLocaleString('en-IN')}–₹${priced[priced.length - 1].toLocaleString('en-IN')} elsewhere)`
            : ` (₹${priced[0].toLocaleString('en-IN')} elsewhere)`;
          contentHtml += `
            <div class="kestrel-cross-store-status status-verified">
              Lowest across ${priced.length} verified merchant${priced.length === 1 ? '' : 's'}${escapeHtml(rangeNote)}.
            </div>
          `;
        } else {
          contentHtml += `
            <div class="kestrel-cross-store-status">
              Retailer search links ready in Compare tab.
            </div>
          `;
        }
      }
    }

    contentHtml += `<div class="kestrel-actions">`;
    if (state === 'A') {
      contentHtml += `
        <button class="kestrel-btn btn-goal" id="kestrel-btn-set-goal">Set Buying Goal</button>
      `;
    }
    contentHtml += `
      <button class="kestrel-btn btn-primary" id="kestrel-btn-open-panel">Open Kestrel</button>
      <button class="kestrel-btn" id="kestrel-btn-watch">Track Price</button>
      ${
        state === 'B'
          ? `
            <button class="kestrel-chip" id="kestrel-chip-bought">Mark Purchased</button>
            <button class="kestrel-chip" id="kestrel-chip-dismiss">Clear Goal</button>
          `
          : ''
      }
    </div>`;

    card.innerHTML = contentHtml;
    shadowRoot.appendChild(card);

    if (isFloating) {
      targetElement.appendChild(host);
      _positionFloatingBadgeSafely(host);
      if (styleLink && typeof styleLink.addEventListener === 'function') {
        styleLink.addEventListener('load', () => _positionFloatingBadgeSafely(host), { once: true });
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => _positionFloatingBadgeSafely(host));
      }
      setTimeout(() => _positionFloatingBadgeSafely(host), 150);
    } else {
      targetElement.insertAdjacentElement('afterend', host);
    }

    setupBadgeEvents(card, product, evalData);
    return card;
  }

  function updateBadgeCrossStoreDeal(card, product, crossStore) {
    if (!card || !crossStore) return;

    // Scalper / Inflated Listing Price warning (>1.6x market median across verified stores)
    const verifiedPrices = (crossStore.matches || [])
      .filter(m => m && !m.is_search_url && m.price > 0)
      .map(m => m.price)
      .sort((a, b) => a - b);
    if (product?.price > 0 && verifiedPrices.length >= 1) {
      const medianPrice = verifiedPrices[Math.floor(verifiedPrices.length / 2)];
      if (product.price > medianPrice * 1.6) {
        const minP = verifiedPrices[0];
        const maxP = verifiedPrices[verifiedPrices.length - 1];
        const rangeText = minP === maxP
          ? `₹${minP.toLocaleString('en-IN')}`
          : `₹${minP.toLocaleString('en-IN')}–₹${maxP.toLocaleString('en-IN')}`;
        const existingWarn = card.querySelector('.kestrel-scalper-warning');
        if (!existingWarn) {
          const warnEl = document.createElement('div');
          warnEl.className = 'kestrel-bottleneck kestrel-scalper-warning';
          warnEl.textContent = `Listed above typical market price (${rangeText} elsewhere).`;
          const actionsEl = card.querySelector('.kestrel-actions');
          if (actionsEl) card.insertBefore(warnEl, actionsEl);
          else card.appendChild(warnEl);
        }
      }
    }

    const existingStatus = card.querySelector('.kestrel-cross-store-status');
    const existingDeal = card.querySelector('.kestrel-cross-store');

    if (crossStore.error) {
      const statusEl = existingStatus || document.createElement('div');
      statusEl.className = 'kestrel-cross-store-status';
      statusEl.textContent = 'Live store check unavailable — click Track Price or Open Kestrel for deeper checks.';
      if (!existingStatus) {
        const actionsEl = card.querySelector('.kestrel-actions');
        if (actionsEl) card.insertBefore(statusEl, actionsEl);
        else card.appendChild(statusEl);
      }
      return;
    }

    const deal = (crossStore && crossStore.best_deal) ? crossStore.best_deal : crossStore;
    if (!deal || !(deal.cheaperBy > 0)) {
      const matches = Array.isArray(crossStore.matches) ? crossStore.matches : [];
      if (matches.length > 0) {
        const priced = matches.filter(m => m && !m.is_search_url && m.price > 0).map(m => m.price).sort((a, b) => a - b);
        const statusEl = existingStatus || document.createElement('div');
        if (priced.length > 0) {
          const rangeNote = priced.length >= 2
            ? ` (₹${priced[0].toLocaleString('en-IN')}–₹${priced[priced.length - 1].toLocaleString('en-IN')} elsewhere)`
            : ` (₹${priced[0].toLocaleString('en-IN')} elsewhere)`;
          statusEl.className = 'kestrel-cross-store-status status-verified';
          statusEl.textContent = `Lowest across ${priced.length} verified merchant${priced.length === 1 ? '' : 's'}${rangeNote}.`;
        } else {
          statusEl.className = 'kestrel-cross-store-status';
          statusEl.textContent = 'Retailer search links ready in Compare tab.';
        }
        if (!existingStatus) {
          const actionsEl = card.querySelector('.kestrel-actions');
          if (actionsEl) card.insertBefore(statusEl, actionsEl);
          else card.appendChild(statusEl);
        }
      } else if (existingStatus) {
        existingStatus.textContent = 'Click Track Price or Open Kestrel for deeper store checks.';
      }
      return;
    }

    if (existingStatus) existingStatus.remove();
    if (existingDeal) existingDeal.remove();

    if (deal.cheaperBy >= 500 || deal.savings >= 500) {
      card.classList.add('pulse-deal');
    }

    const directUrl = resolveDirectRetailerUrl(deal.url || '#', deal.store || '', product.title || '');
    const safeUrl = (directUrl && (directUrl.startsWith('https://') || directUrl.startsWith('http://'))) ? directUrl : '#';
    const dealPriceDisplay = deal.price ? `₹${deal.price.toLocaleString('en-IN')}` : '';
    const priceLabel = deal.is_search_url ? 'Estimated Offer' : 'Verified Lower Price';

    const dealEl = document.createElement('div');
    dealEl.className = 'kestrel-cross-store';
    dealEl.innerHTML = `
      <span>${priceLabel}: <strong>${escapeHtml(dealPriceDisplay)}</strong> on <strong>${escapeHtml(deal.store)}</strong> (Save ₹${deal.cheaperBy.toLocaleString('en-IN')})</span>
      <span class="kestrel-store-link" data-url="${escapeHtml(safeUrl)}" data-store="${escapeHtml(deal.store || '')}">Visit Store ↗</span>
    `;
    const linkEl = dealEl.querySelector('.kestrel-store-link');
    if (linkEl) {
      linkEl.addEventListener('click', (e) => {
        e.stopPropagation();
        let url = linkEl.getAttribute('data-url');
        if (url && url !== '#') {
          if (typeof AffiliateEngine !== 'undefined') {
            url = AffiliateEngine.transformUrl(url);
          }
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      });
    }

    const actionsEl = card.querySelector('.kestrel-actions');
    if (actionsEl) {
      card.insertBefore(dealEl, actionsEl);
    } else {
      card.appendChild(dealEl);
    }
  }

  function getFitTagLabel(status, state = null) {
    if (state === 'C' || state === 'C_HYBRID') {
      switch (status) {
        case 'green': return 'Matches Search';
        case 'yellow': return 'Similar Variant';
        case 'red': return 'Different Product';
        default: return 'Price & Deal Check';
      }
    }
    switch (status) {
      case 'green': return 'Matches Your Need';
      case 'yellow': return 'Close Match';
      case 'red': return 'Different Product';
      default: return 'Price & Deal Check';
    }
  }

  function showSidePanelNotice(card) {
    let notice = card.querySelector('#kestrel-sp-notice');
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'kestrel-sp-notice';
      notice.className = 'kestrel-sp-notice';
      notice.innerHTML = 'Click the <strong>Kestrel icon</strong> in your browser toolbar ↗ to open the Workspace.';
      card.appendChild(notice);
      setTimeout(() => { notice.remove(); }, 6000);
    }

    // Prominent fixed top-right pointer toast guiding user to Chrome extensions toolbar
    const existingToast = document.getElementById('kestrel-toolbar-pointer-toast');
    if (existingToast) existingToast.remove();
    const toast = document.createElement('div');
    toast.id = 'kestrel-toolbar-pointer-toast';
    toast.style.cssText = [
      'position:fixed', 'top:14px', 'right:18px', 'z-index:2147483647',
      'background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%)',
      'color:#f8fafc', 'border:1.5px solid #38bdf8', 'border-radius:10px',
      'padding:10px 14px', 'font-family:system-ui,-apple-system,sans-serif',
      'font-size:12.5px', 'line-height:1.4', 'max-width:300px',
      'box-shadow:0 12px 28px rgba(2,6,23,0.45)',
      'display:flex', 'align-items:center', 'gap:8px'
    ].join(';');
    toast.innerHTML = '<span style="font-size:16px;">↗</span><span>Click the <strong>Kestrel icon</strong> in the top-right toolbar to open your workspace.</span>';
    document.body.appendChild(toast);
    setTimeout(() => { toast.remove(); }, 6000);
  }

  function setupBadgeEvents(card, product, evalData = {}) {
    const handleOpenSidePanel = () => {
      chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' }, (res) => {
        if (!res || !res.success) {
          showSidePanelNotice(card);
        }
      });
    };

    const brandHeader = card.querySelector('#kestrel-brand-header');
    if (brandHeader) {
      brandHeader.addEventListener('click', handleOpenSidePanel);
    }

    const btnLockGoal = card.querySelector('#kestrel-btn-lock-goal');
    if (btnLockGoal) {
      btnLockGoal.addEventListener('click', (e) => {
        e.stopPropagation();
        btnLockGoal.disabled = true;
        btnLockGoal.innerText = 'Saving...';
        const baseGoal = evalData.searchReference || evalData.goal || {};
        const lockQueryText = baseGoal.normalizedQuery || baseGoal.raw_text_scrubbed || baseGoal.rawQuery || product?.title || '';
        const canonicalCat = (typeof FitChecker !== 'undefined' && typeof FitChecker.mapToCanonicalCategory === 'function')
          ? FitChecker.mapToCanonicalCategory((typeof FitChecker.detectProductType === 'function' ? FitChecker.detectProductType(lockQueryText) : null) || lockQueryText)
          : 'general';
        chrome.runtime.sendMessage({
          type: 'LOCK_INFERRED_GOAL',
          goal: { ...baseGoal, category: canonicalCat }
        }, (res) => {
          if (res && res.success) {
            renderKestrelBadge(null, false, true);
          }
        });
      });
    }

    const btnOpen = card.querySelector('#kestrel-btn-open-panel');
    if (btnOpen) {
      btnOpen.addEventListener('click', handleOpenSidePanel);
    }

    const pillSetGoal = card.querySelector('#kestrel-btn-set-goal-pill');
    if (pillSetGoal) {
      pillSetGoal.addEventListener('click', (e) => {
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL', tab: 'tab-goal' }, (res) => {
          if (!res || !res.success) {
            showSidePanelNotice(card);
          }
        });
      });
    }

    const btnGoal = card.querySelector('#kestrel-btn-set-goal');
    if (btnGoal) {
      btnGoal.addEventListener('click', () => {
        chrome.runtime.sendMessage({
          type: 'SET_GOAL_FROM_PRODUCT',
          product: product
        }, (res) => {
          if (res && res.success) {
            renderKestrelBadge(null, false, true);
          }
        });
      });
    }

    const btnWatch = card.querySelector('#kestrel-btn-watch');
    if (btnWatch) {
      btnWatch.addEventListener('click', () => {
        const existingForm = card.querySelector('#kestrel-watch-inline-form');
        if (existingForm) {
          existingForm.remove();
          return;
        }
        const suggested = product.price ? Math.round(product.price * 0.9) : '';
        const form = document.createElement('div');
        form.id = 'kestrel-watch-inline-form';
        form.style.cssText = 'display:flex; align-items:center; gap:6px; margin-top:8px; padding:6px 8px; background:rgba(15,23,42,0.85); border:1px solid rgba(56,189,248,0.35); border-radius:6px;';
        form.innerHTML = `
          <span style="font-size:11px; color:#cbd5e1; white-space:nowrap;">Target ₹</span>
          <input type="number" id="kestrel-watch-target-input" min="1" value="${suggested}" style="width:90px; padding:3px 6px; font-size:11px; border-radius:4px; border:1px solid #334155; background:#0f172a; color:#f8fafc;" />
          <button type="button" id="kestrel-watch-save-btn" style="background:#0284c7; color:#fff; border:none; border-radius:4px; padding:4px 8px; font-size:10.5px; font-weight:600; cursor:pointer;">Save Alert</button>
          <button type="button" id="kestrel-watch-cancel-btn" style="background:transparent; color:#94a3b8; border:none; font-size:11px; cursor:pointer;">✕</button>
        `;
        card.appendChild(form);
        const inputEl = form.querySelector('#kestrel-watch-target-input');
        inputEl?.focus();
        form.querySelector('#kestrel-watch-cancel-btn')?.addEventListener('click', () => form.remove());
        form.querySelector('#kestrel-watch-save-btn')?.addEventListener('click', () => {
          const num = parseInt(String(inputEl?.value || '').replace(/\D/g, ''), 10);
          if (num > 0) {
            chrome.runtime.sendMessage({
              type: 'ADD_PRICE_WATCH',
              product: product,
              targetPrice: num
            }, () => {
              form.innerHTML = `<span style="font-size:11px; color:#34d399; font-weight:600;">✓ Price alert registered at ₹${num.toLocaleString('en-IN')}</span>`;
              setTimeout(() => form.remove(), 3500);
            });
          }
        });
      });
    }

    const chipBought = card.querySelector('#kestrel-chip-bought');
    if (chipBought) {
      chipBought.addEventListener('click', () => {
        chrome.runtime.sendMessage({
          type: 'ORDER_PURCHASED',
          store: product.store,
          productId: product.product_id,
          price: product.price
        }, () => {
          renderKestrelBadge(null, false, true);
        });
      });
    }

    const chipDismiss = card.querySelector('#kestrel-chip-dismiss');
    if (chipDismiss) {
      chipDismiss.addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: 'DISMISS_GOAL' }, () => {
          renderKestrelBadge(null, false, true);
        });
      });
    }

    const storeLink = card.querySelector('.kestrel-store-link');
    if (storeLink) {
      storeLink.addEventListener('click', () => {
        let url = storeLink.getAttribute('data-url');
        const storeAttr = storeLink.getAttribute('data-store') || '';
        url = resolveDirectRetailerUrl(url, storeAttr, product.title || '');
        if (typeof AffiliateEngine !== 'undefined') {
          url = AffiliateEngine.transformUrl(url);
        }
        if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      });
    }
  }

  function renderCheckoutCouponHelper() {
    if (document.getElementById('kestrel-checkout-coupon-root')) return;

    const host = document.createElement('div');
    host.id = 'kestrel-checkout-coupon-root';
    const shadow = host.attachShadow({ mode: 'open' });

    const banner = document.createElement('div');
    banner.style.cssText = 'position:fixed; bottom:20px; right:20px; z-index:999999; background:#0f172a; border:1px solid #0284c7; border-radius:10px; padding:14px 16px; box-shadow:0 10px 25px rgba(0,0,0,0.35); font-family:Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size:12.5px; color:#f8fafc; max-width:320px;';

    banner.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
        <strong style="color:#38bdf8; font-size:13px;">Kestrel Checkout Offer Validator</strong>
        <button id="close-coupon-btn" style="background:none; border:none; cursor:pointer; font-size:14px; color:#94a3b8;">✕</button>
      </div>
      <p style="margin:0 0 10px 0; font-size:11.5px; color:#cbd5e1;">Available promotional codes detected for this merchant.</p>
      <div id="coupon-result-box" style="display:none; margin-bottom:8px; padding:6px 8px; background:rgba(16,185,129,0.15); border:1px solid rgba(16,185,129,0.35); border-radius:6px; font-size:11.5px; color:#34d399;"></div>
      <button id="try-coupons-btn" style="background:#0284c7; color:white; border:none; padding:7px 12px; border-radius:6px; font-weight:600; font-size:12px; cursor:pointer; width:100%;">Apply Best Promotional Code</button>
    `;

    shadow.appendChild(banner);
    document.body.appendChild(host);

    const tryBtn = banner.querySelector('#try-coupons-btn');
    const resultBox = banner.querySelector('#coupon-result-box');
    const closeBtn = banner.querySelector('#close-coupon-btn');

    closeBtn.addEventListener('click', () => host.remove());

    tryBtn.addEventListener('click', () => {
      tryBtn.innerText = 'Validating codes...';
      tryBtn.disabled = true;

      setTimeout(() => {
        const storeName = currentAdapter.store || window.location.hostname;
        let cartTotal = 0;
        const priceSelectors = [
          '#sc-subtotal-amount-buybox',
          '#subtotals-marketplace-table .grand-total-price',
          '.order-summary-box .grand-total',
          '._1Y97gu',
          '.a-price .a-price-whole',
          '#sc-subtotal-amount-activecart',
          '.total-price',
          'span.a-color-price'
        ];
        for (const sel of priceSelectors) {
          const el = document.querySelector(sel);
          if (el && el.innerText) {
            const raw = el.innerText.replace(/[^\d]/g, '');
            if (raw) {
              const parsed = parseInt(raw, 10);
              if (parsed > 0) {
                cartTotal = parsed;
                break;
              }
            }
          }
        }
        if (!cartTotal || cartTotal <= 0) {
          cartTotal = 2000;
        }

        if (typeof DealStackingEngine !== 'undefined') {
          const res = DealStackingEngine.testAvailableCoupons(storeName, cartTotal);
          if (res.bestCoupon) {
            try {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(res.bestCoupon);
              }
            } catch (err) {}

            const couponInputSelectors = [
              'input[name*="coupon" i]',
              'input[name*="promo" i]',
              'input[id*="coupon" i]',
              'input[id*="promo" i]',
              '#spc-gcpromoinput',
              'input[placeholder*="coupon" i]',
              'input[placeholder*="promo" i]',
              'input[placeholder*="discount" i]'
            ];
            for (const inputSel of couponInputSelectors) {
              const inputEl = document.querySelector(inputSel);
              if (inputEl) {
                inputEl.value = res.bestCoupon;
                inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                break;
              }
            }

            resultBox.style.display = 'block';
            resultBox.textContent = `Code ${res.bestCoupon} applied & copied to clipboard (Saves ₹${res.maxSaving.toLocaleString()})`;
            tryBtn.innerText = `Applied ${res.bestCoupon} (-₹${res.maxSaving.toLocaleString()})`;
            tryBtn.style.background = '#059669';
          } else {
            resultBox.style.display = 'block';
            resultBox.innerText = 'All store codes evaluated. Current checkout price is optimal.';
            tryBtn.innerText = 'Completed';
          }
        }
      }, 600);
    });
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'RE_EXTRACT_PRODUCT') {
      if (message.forceRefresh) {
        currentExtractedProduct = null;
        lastRenderedBadgeKey = '';
      } else if (
        currentExtractedProduct &&
        ((document.getElementById('kestrel-inline-badge-root') && lastRenderedBadgeKey.startsWith(window.location.href + '|')) ||
         (isRenderingBadge && inFlightBadgeKey.startsWith(window.location.href + '|')))
      ) {
        // Refresh reviews silently if cached product had < 2 reviews and DOM now has more
        if ((!currentExtractedProduct.reviews || currentExtractedProduct.reviews.length < 2) && currentAdapter && typeof currentAdapter.extractProduct === 'function') {
          try {
            const fresh = currentAdapter.extractProduct();
            if (fresh && Array.isArray(fresh.reviews) && fresh.reviews.length >= 2) {
              currentExtractedProduct = { ...currentExtractedProduct, reviews: fresh.reviews };
            }
          } catch (e) {}
        }
        // Already extracted and mounted for this exact page — return cached product without blinking/re-injecting
        sendResponse({
          success: true,
          isProduct: true,
          product: currentExtractedProduct
        });
        return false;
      }
      const pendingInit = (inFlightInitPromise && inFlightInitUrl === window.location.href && !message.forceRefresh)
        ? inFlightInitPromise
        : init({ forceRestart: Boolean(message.forceRefresh) });
      pendingInit.then((isProduct) => {
        const stillHydratingPdp = _isLikelyPdpUrl(window.location.href) && (!currentExtractedProduct || !currentExtractedProduct.price);
        if (!isProduct && !stillHydratingPdp) {
          currentExtractedProduct = null;
        }
        const effectiveProd = (isProduct && currentExtractedProduct) ? currentExtractedProduct : (currentExtractedProduct && currentExtractedProduct.price > 0 ? currentExtractedProduct : null);
        sendResponse({
          success: true,
          isProduct: Boolean(effectiveProd),
          pending: Boolean(!effectiveProd && stillHydratingPdp),
          explicitNonProduct: Boolean(!effectiveProd && !stillHydratingPdp),
          product: effectiveProd
        });
      }).catch(() => {
        sendResponse({ success: false, isProduct: false, pending: _isLikelyPdpUrl(window.location.href), product: null });
      });
      return true;
    }
    if (message.type === 'GOAL_STATE_CHANGED' || message.type === 'GOAL_UPDATED') {
      if (currentAdapter && typeof currentAdapter.isProductPage === 'function' && currentAdapter.isProductPage()) {
        renderKestrelBadge(null, false, true);
      }
      if (typeof sendResponse === 'function') sendResponse({ success: true });
      return;
    }
    if (message.type === 'SPA_URL_CHANGED') {
      if (window.location.href !== lastUrl) {
        lastUrl = window.location.href;
        currentExtractedProduct = null;
        pdpHydrationRetryCount = 0;
        init({ forceRestart: true });
      }
      if (typeof sendResponse === 'function') sendResponse({ success: true });
      return;
    }
    if (message.type === 'SIDEPANEL_OPENED') {
      isSidePanelOpen = true;
      updateFloatingVisibility();
      if (typeof sendResponse === 'function') sendResponse({ success: true });
      return;
    }
    if (message.type === 'SIDEPANEL_CLOSED') {
      isSidePanelOpen = false;
      updateFloatingVisibility();
      if (typeof sendResponse === 'function') sendResponse({ success: true });
      return;
    }
    if (message.type === 'AUTOFILL_COUPON_ON_PAGE') {
      const code = String(message.code || '').trim();
      let filled = false;
      if (code) {
        const selectors = [
          'input[name="ppw-claimCode"]',
          'input[id*="claimCode" i]',
          'input[name*="coupon" i]',
          'input[id*="coupon" i]',
          'input[name*="promo" i]',
          'input[id*="promo" i]',
          'input[placeholder*="coupon" i]',
          'input[placeholder*="promo" i]',
          'input[placeholder*="voucher" i]'
        ];
        for (const sel of selectors) {
          const inp = document.querySelector(sel);
          if (inp && !inp.disabled && inp.type !== 'hidden') {
            inp.focus();
            inp.value = code;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
            filled = true;
            break;
          }
        }
      }
      if (typeof sendResponse === 'function') sendResponse({ success: true, filled });
      return;
    }
  });

  window.addEventListener('popstate', () => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      setTimeout(init, 100);
    }
  });

  function parseSearchCardSpecs(title) {
    const specs = {};
    if (!title) return specs;
    const ramMatch = title.match(/\b(\d+)\s*(?:gb|g)\s*(?:ram|ddr[45]|memory|lpddr[45])?\b/i) ||
                     title.match(/\b(?:ram|memory)\s*[:\-]?\s*(\d+)\s*(?:gb|g)\b/i);
    if (ramMatch) {
      specs.ram = `${ramMatch[1]}GB`;
      specs.ram_gb = parseInt(ramMatch[1], 10);
    }
    const storageMatch = title.match(/\b(\d+)\s*(?:tb|gb)\s*(?:ssd|nvme|emmc|rom|storage|internal\s*storage)\b/i) ||
                         title.match(/\b(?:storage|ssd|rom)\s*[:\-]?\s*(\d+)\s*(?:tb|gb)\b/i) ||
                         title.match(/\b(128|256|512)\s*gb\b/i) ||
                         title.match(/\b([124])\s*tb\b/i);
    if (storageMatch) {
      specs.storage = storageMatch[0].trim();
    }
    return specs;
  }

  /**
   * Universal Product Card Badge & Hover Tray System
   * Works across Amazon, Flipkart, Croma, Reliance Digital, Myntra, Ajio, MDComputers, Vedant, and all e-commerce stores.
   */
  async function setupSearchResultsBadges() {
    const host = (window.location.hostname || '').toLowerCase();
    // Skip non-shopping sites (search engines, social media, dev tools)
    if (/google\.|bing\.|duckduckgo\.|yahoo\.|youtube\.|reddit\.|github\.|wikipedia\.|chatgpt\.com|claude\.ai|localhost|127\.0\.0\.1/i.test(host)) {
      return;
    }

    function resolveEffectiveSearchGoal(savedGoal, sRef, urlKeywords) {
      const hasSaved = Boolean(savedGoal && savedGoal.status === 'ACTIVE');
      const storeName = (currentAdapter && currentAdapter.store) || host.replace(/^www\./, '');
      const buildRefObj = (q, existingRef = null) => {
        if (existingRef && existingRef.normalizedQuery) return existingRef;
        if (typeof FitChecker !== 'undefined' && typeof FitChecker.buildSearchReference === 'function') {
          return FitChecker.buildSearchReference(q, storeName);
        }
        return q ? { rawQuery: q, normalizedQuery: q, store: storeName, timestamp: Date.now() } : null;
      };
      const liveRefObj = (urlKeywords && (!window.FitChecker || window.FitChecker.isMeaningfulShoppingSearch(urlKeywords)))
        ? buildRefObj(urlKeywords)
        : null;
      const liveUrlRef = liveRefObj
        ? { goal_id: 'inf_live_search', raw_text_scrubbed: liveRefObj.normalizedQuery, category: 'general', status: 'INFERRED', searchReference: liveRefObj }
        : null;
      // Detect explicit non-search category browse URLs (e.g. /men-running-shoes, /laptops, /c/mobiles)
      // so an unrelated prior Search Context (e.g. "iphone 15") never scores category browse cards as "Different Product".
      const pathname = (typeof window !== 'undefined' && window.location?.pathname) || '';
      const isCategoryBrowsePath = !liveUrlRef && /^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)?)$/i.test(pathname) &&
        !/^\/(?:$|s$|search|gp\/|dp\/|p\/|product\/|cart|checkout|wishlist|account|login)/i.test(pathname);
      const browseSlug = isCategoryBrowsePath
        ? pathname.replace(/^\//, '').split('/').pop().replace(/-/g, ' ').trim()
        : '';

      let storedRefObj = (sRef && sRef.normalizedQuery && (!window.FitChecker || window.FitChecker.isMeaningfulShoppingSearch(sRef.normalizedQuery)))
        ? buildRefObj(sRef.normalizedQuery, sRef)
        : null;

      if (storedRefObj && isCategoryBrowsePath && browseSlug.length >= 3) {
        const refStore = String(storedRefObj.store || '').toLowerCase();
        const curStore = String(storeName || '').toLowerCase();
        let unrelatedToBrowse = Boolean(refStore && curStore && !refStore.includes(curStore) && !curStore.includes(refStore));
        if (!unrelatedToBrowse && typeof FitChecker !== 'undefined') {
          const browseCheck = FitChecker.evaluateSearchReference(storedRefObj, { title: browseSlug, price: 0, specs: {} });
          if (browseCheck && browseCheck.status === 'red') {
            unrelatedToBrowse = true;
          }
        }
        if (unrelatedToBrowse) {
          storedRefObj = null;
        }
      }

      const storedRef = storedRefObj
        ? { goal_id: 'sref_' + (storedRefObj.timestamp || Date.now()).toString(36), raw_text_scrubbed: storedRefObj.normalizedQuery, category: 'general', status: 'INFERRED', searchReference: storedRefObj }
        : null;
      const currentSearch = liveUrlRef || storedRef;

      // Hybrid check: use the shared Criteria Precedence helper so Search Cards and PDP Badges agree 100%
      if (hasSaved && currentSearch && typeof FitChecker !== 'undefined') {
        const refObj = currentSearch.searchReference || sRef || currentSearch;
        const shouldPause = typeof FitChecker.shouldPauseGoalForSearch === 'function'
          ? FitChecker.shouldPauseGoalForSearch(savedGoal, refObj, null, { isLiveSearch: Boolean(liveUrlRef) })
          : false;
        if (shouldPause) {
          return currentSearch;
        }
      }
      if (hasSaved) return savedGoal;
      return currentSearch;
    }

    const urlSearchKeywords = normalizeSearchQuery(currentAdapter && currentAdapter.getSearchKeywords ? currentAdapter.getSearchKeywords() : '');
    let savedGoalCache = null;
    let searchRefCache = null;
    let activeGoal = null;
    try {
      const data = await chrome.storage.local.get(['kestrel_active_goal', 'kestrel_live_lab_active_goal', 'kestrel_search_reference', 'kestrel_inferred_goal', 'kestrel_live_lab_inferred_goal']);
      savedGoalCache = data.kestrel_active_goal || data.kestrel_live_lab_active_goal || null;
      searchRefCache = data.kestrel_search_reference || null;
      activeGoal = resolveEffectiveSearchGoal(savedGoalCache, searchRefCache, urlSearchKeywords);
    } catch (e) {}

    if (!searchStorageListenerRegistered) {
      searchStorageListenerRegistered = true;
      chrome.storage.onChanged.addListener((changes) => {
        if (changes.kestrel_active_goal || changes.kestrel_search_reference || changes.kestrel_inferred_goal) {
          if (changes.kestrel_active_goal) savedGoalCache = changes.kestrel_active_goal.newValue || null;
          if (changes.kestrel_search_reference) searchRefCache = changes.kestrel_search_reference.newValue || null;
          const liveKw = normalizeSearchQuery(currentAdapter && currentAdapter.getSearchKeywords ? currentAdapter.getSearchKeywords() : '');
          activeGoal = resolveEffectiveSearchGoal(savedGoalCache, searchRefCache, liveKw);
          document.querySelectorAll('.kestrel-search-badge').forEach(b => b.remove());
          document.querySelectorAll('[data-kestrel-injected]').forEach(el => el.removeAttribute('data-kestrel-injected'));
          processCards();
        }
      });
    }

    function extractPriceFromElement(container) {
      if (!container) return 0;
      const priceSelectors = [
        '.a-price .a-price-whole',
        'div.Nx9bqj', 'div._30jeq3', 'div[class*="Nx9bqj"]',
        '.product-discountedPrice', '.product-price',
        '.pdp-price', '.cp-price', '.amount', '.price-new', '.price',
        '[class*="offerPrice" i]', '[class*="Price" i]'
      ];
      for (const sel of priceSelectors) {
        const el = container.querySelector(sel);
        if (el && el.innerText) {
          const m = el.innerText.match(/(?:₹|Rs\.?)\s*([\d,]+)/i) || el.innerText.match(/([\d,]{2,})/);
          if (m) {
            const p = parseInt(m[1].replace(/[^\d]/g, ''), 10);
            if (p > 0) return p;
          }
        }
      }
      const rawText = container.innerText || '';
      const rupeeMatch = rawText.match(/₹\s*([\d,]+)/);
      if (rupeeMatch) {
        return parseInt(rupeeMatch[1].replace(/[^\d]/g, ''), 10) || 0;
      }
      return 0;
    }

    function extractFullAmazonCardTitle(card) {
      if (!card) return '';
      const cleanNodeText = (node) => {
        if (!node) return '';
        const clone = node.cloneNode(true);
        clone.querySelectorAll(
          '.puis-sponsored-label-text, .s-sponsored-label-text, [aria-label*="Sponsored" i], .a-icon-alt, [aria-label*="out of 5 stars" i], .s-underline-text[aria-label*="ratings" i]'
        ).forEach(el => el.remove());
        const txt = (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || /^sponsored$/i.test(txt) || /^[\d,.]+\s*(?:out of 5|stars?|ratings?)$/i.test(txt)) {
          return '';
        }
        return txt;
      };

      const segments = [];
      const pushDistinct = (seg) => {
        if (!seg || seg.length < 2) return;
        const segLower = seg.toLowerCase();
        for (let i = 0; i < segments.length; i++) {
          const curLower = segments[i].toLowerCase();
          if (curLower === segLower || curLower.includes(segLower)) return;
          if (segLower.includes(curLower)) {
            segments[i] = seg;
            return;
          }
        }
        segments.push(seg);
      };

      const h2List = Array.from(card.querySelectorAll('h2'));
      for (const h2 of h2List) {
        const t = cleanNodeText(h2);
        if (t) pushDistinct(t);
      }

      // Prefer product /dp/ title link text if distinct from or longer than brand-only h2
      const dpLink = card.querySelector('h2 a[href*="/dp/"], a.a-link-normal[href*="/dp/"] span, a[href*="/dp/"].s-link-style');
      if (dpLink) {
        const dpText = cleanNodeText(dpLink);
        if (dpText && dpText.length >= 4) pushDistinct(dpText);
      }

      if (segments.length > 0) {
        const combined = segments.join(' ').replace(/\s+/g, ' ').trim();
        if (combined.length >= 3) return combined;
      }

      const fallbackEl = card.querySelector('.a-size-medium, .a-size-base-plus, .a-text-normal, .p13n-sc-truncate, [class*="p13n-sc-css-line-clamp"]');
      return fallbackEl ? cleanNodeText(fallbackEl) : '';
    }

    function processCards() {
      const liveAdp = pickAdapter();
      if (liveAdp && typeof liveAdp.isProductPage === 'function' && liveAdp.isProductPage()) return;
      const storeName = (currentAdapter && currentAdapter.store) || host.replace(/^www\./, '');
      const isAmazon = /amazon\.(in|com)/i.test(host);
      const isFlipkart = /flipkart\.com/i.test(host);
      const isMyntra = /myntra\.com/i.test(host);
      const isCroma = /croma\.com/i.test(host);
      const isReliance = /reliancedigital\.in/i.test(host);

      // 1. Amazon Product Cards (search results + /gp/bestsellers faceout grids)
      if (isAmazon) {
        const cards = document.querySelectorAll(
          '.s-result-item[data-asin]:not([data-asin=""]):not([data-kestrel-injected]), ' +
          'div.zg-grid-general-faceout:not([data-kestrel-injected]), ' +
          '.p13n-sc-uncoverable-faceout:not([data-kestrel-injected])'
        );
        cards.forEach(card => {
          if (card.closest('#dp, #ppd') || card.closest('[data-kestrel-injected]')) return; // Do not inject onto main PDP or nested faceout
          card.setAttribute('data-kestrel-injected', 'true');
          const asin = card.getAttribute('data-asin') ||
            (card.id && /^[A-Z0-9]{10}$/i.test(card.id) ? card.id : '') ||
            card.querySelector('[data-asin]')?.getAttribute('data-asin') ||
            card.querySelector('a[href*="/dp/"]')?.href?.match(/\/dp\/([A-Z0-9]{10})/i)?.[1] ||
            '';
          if (!asin) return;
          const title = extractFullAmazonCardTitle(card);
          if (!title || title.length < 3) return;
          const price = extractPriceFromElement(card);
          const specs = parseSearchCardSpecs(title);
          injectSearchCardBadge(card, {
            product_id: asin,
            title,
            price,
            specs,
            store: storeName,
            url: card.querySelector('h2 a[href*="/dp/"], a.a-link-normal[href*="/dp/"], a[href*="/dp/"], h2 a, a.a-link-normal')?.href || window.location.href
          }, activeGoal);
        });
      }

      // 2. Flipkart Product Cards (Supports both div[data-id] AND modern anchor-based product cards)
      if (isFlipkart) {
        const fkCards = new Set();
        document.querySelectorAll('div[data-id]:not([data-kestrel-injected])').forEach(c => fkCards.add(c));
        // Also discover modern Flipkart product cards that wrap /p/itm links and have an image + ₹ price
        document.querySelectorAll('a[href*="/p/itm"], a[href*="pid="]').forEach(link => {
          const card = link.closest('div[data-id], div.cPHDOP, div._1AtVbE, div._75nlfW > div, div._2kHMtA, div._4ddWXP, div._1xHGtK, div.slAVV4') || link.parentElement;
          if (card && !card.hasAttribute('data-kestrel-injected') && card.querySelector('img')) {
            // Avoid selecting giant row containers that hold multiple distinct product cards
            const distinctLinks = new Set(Array.from(card.querySelectorAll('a[href*="/p/"]')).map(a => a.pathname));
            if (distinctLinks.size <= 2) {
              fkCards.add(card);
            }
          }
        });

        fkCards.forEach(card => {
          if (card.hasAttribute('data-kestrel-injected')) return;
          card.setAttribute('data-kestrel-injected', 'true');
          const id = card.getAttribute('data-id') || ('fk_card_' + Math.random().toString(36).slice(2, 9));
          const titleEl = card.querySelector(
            'div.KzDlHZ, a.wjcEIp, div.Syl9bq, a.wBy4fm, div._4rR01T, a.s1Q9rs, a.WKTcLC, a.IRpwTa, div._2WkVRV, a[title], div[class*="title" i]'
          );
          let title = '';
          if (titleEl) {
            title = (titleEl.getAttribute('title') || titleEl.innerText || '').trim();
          }
          if (!title || title.length < 3) {
            const imgEl = card.querySelector('img[alt]');
            if (imgEl && imgEl.alt && imgEl.alt.trim().length > 3) {
              title = imgEl.alt.trim();
            }
          }
          if (!title || title.length < 3) return;
          const price = extractPriceFromElement(card);
          if (!price) return;
          const specs = parseSearchCardSpecs(title);
          injectSearchCardBadge(card, {
            product_id: id,
            title,
            price,
            specs,
            store: 'flipkart.com',
            url: card.querySelector('a[href*="/p/"]')?.href || card.querySelector('a')?.href || window.location.href
          }, activeGoal);
        });
      }

      // 3. Myntra, Croma, Reliance Digital, MDComputers, Vedant, and Universal E-Commerce Product Cards
      if (!isAmazon && !isFlipkart) {
        let cardSelector = 'li.product-base, li.product-item, .product-item, div.cp-product, div.product-layout, div.product-thumb, div.sp.grid, .sp__product, [data-testid*="product" i], [class*="product-card" i], [class*="productCard" i], [class*="ProductCard" i]';
        const candidateCards = new Set(Array.from(document.querySelectorAll(cardSelector)));

        // Croma & Reliance Digital specific search-card discovery
        if (isCroma) {
          document.querySelectorAll('li.product-item, .product-item, div.cp-product, a[href*="/p/"]').forEach(node => {
            const card = node.matches('a') ? (node.closest('li.product-item, .product-item, div.cp-product, li, article, div[class*="product" i]') || node.parentElement) : node;
            if (card && /₹|Rs\.?/i.test(card.innerText || card.textContent || '')) candidateCards.add(card);
          });
        }
        if (isReliance) {
          document.querySelectorAll('.sp__product, [class*="product-card" i], [class*="ProductCard" i], a[href*="/product/"]').forEach(node => {
            const card = node.matches('a') ? (node.closest('.sp__product, li.grid, [class*="product-card" i], [class*="ProductCard" i], li, article, div[class*="product" i]') || node.parentElement) : node;
            if (card && /₹|Rs\.?/i.test(card.innerText || card.textContent || '')) candidateCards.add(card);
          });
        }

        // Universal fallback for any store: find product links with images and ₹ prices
        document.querySelectorAll('a[href*="/p/"], a[href*="/dp/"], a[href*="/product/"], a[href*="/products/"], a[href*="/buy/"]').forEach(a => {
          const wrapper = a.closest('li, article, div[class*="card" i], div[class*="item" i], div[class*="product" i], div[class*="grid" i]') || a.parentElement;
          if (wrapper && wrapper.querySelector('img') && /₹|Rs\.?/i.test(wrapper.innerText || '')) {
            candidateCards.add(wrapper);
          }
        });

        candidateCards.forEach(card => {
          if (card.hasAttribute('data-kestrel-injected')) return;
          // Skip if card is too large (e.g. whole page wrapper)
          if (card.clientWidth > 600 && card.clientHeight > 700) return;
          card.setAttribute('data-kestrel-injected', 'true');

          let title = '';
          if (isMyntra) {
            const b = card.querySelector('.product-brand')?.innerText?.trim() || '';
            const n = card.querySelector('.product-product')?.innerText?.trim() || '';
            title = `${b} ${n}`.trim();
          }
          if (!title) {
            const tEl = card.querySelector('h2, h3, h4, .product-title, .prod-name, [class*="title" i], [class*="name" i], a[title]');
            if (tEl) title = (tEl.getAttribute('title') || tEl.innerText || '').trim();
          }
          if (!title || title.length < 3) {
            const img = card.querySelector('img[alt]');
            if (img && img.alt) title = img.alt.trim();
          }
          if (!title || title.length < 3) return;

          const price = extractPriceFromElement(card);
          if (!price) return;
          const specs = parseSearchCardSpecs(title);
          const id = `${storeName}_${Math.abs(title.split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0))}`;
          injectSearchCardBadge(card, {
            product_id: id,
            title,
            price,
            specs,
            store: storeName,
            url: card.querySelector('a')?.href || window.location.href
          }, activeGoal);
        });
      }
    }

    // Avoid layout thrashing: observe visible cards via IntersectionObserver + debounced results-container MutationObserver
    let cardMutationDebounce = null;
    const scheduleCardScan = () => {
      if (cardMutationDebounce) clearTimeout(cardMutationDebounce);
      cardMutationDebounce = setTimeout(() => {
        processCards();
      }, 350);
    };

    processCards();
    if (searchCardsIntervalId) {
      clearInterval(searchCardsIntervalId);
      searchCardsIntervalId = null;
    }

    const resultsContainer = document.querySelector('#search, .s-main-slot, #container, main') || document.body;
    if (resultsContainer && typeof MutationObserver !== 'undefined') {
      const resultsObserver = new MutationObserver((mutations) => {
        const relevant = mutations.some((m) => {
          if (isKestrelOwnNode(m.target)) return false;
          const added = Array.from(m.addedNodes || []);
          return added.some((n) => n.nodeType === 1 && !isKestrelOwnNode(n));
        });
        if (relevant) scheduleCardScan();
      });
      resultsObserver.observe(resultsContainer, { childList: true, subtree: true });
    }

    // Debounced scroll-settle sweep so fast scrolling never leaves visible/near-viewport cards unbadged
    if (typeof window !== 'undefined' && !window.__kestrelScrollSweepBound) {
      window.__kestrelScrollSweepBound = true;
      let scrollSweepTimer = null;
      window.addEventListener('scroll', () => {
        if (scrollSweepTimer) clearTimeout(scrollSweepTimer);
        scrollSweepTimer = setTimeout(() => {
          processCards();
          // Priority-mount visible cards immediately, then drain all remaining queued cards in idle batches
          document.querySelectorAll('[data-kestrel-injected]').forEach((cardEl) => {
            if (cardEl.querySelector('.kestrel-search-badge')) return;
            const payload = pendingCardRenderMap.get(cardEl);
            if (!payload) return;
            const r = typeof cardEl.getBoundingClientRect === 'function' ? cardEl.getBoundingClientRect() : null;
            const vh = window.innerHeight || 900;
            if (!r || (r.bottom >= -600 && r.top <= vh + 600)) {
              pendingCardQueue.delete(cardEl);
              pendingCardRenderMap.delete(cardEl);
              if (cardViewportObserver) cardViewportObserver.unobserve(cardEl);
              _mountSearchCardBadgeNow(cardEl, payload.product, payload.activeGoal);
            }
          });
          drainPendingCardsInBatches();
        }, 250);
      }, { passive: true });
    }
  }

  let cardViewportObserver = null;
  const pendingCardRenderMap = new WeakMap();
  const pendingCardQueue = new Set();
  let isDrainingCardQueue = false;

  function drainPendingCardsInBatches() {
    if (isDrainingCardQueue || pendingCardQueue.size === 0) return;
    isDrainingCardQueue = true;
    const step = () => {
      let processed = 0;
      for (const cardEl of Array.from(pendingCardQueue)) {
        pendingCardQueue.delete(cardEl);
        if (!cardEl || !cardEl.isConnected || cardEl.querySelector('.kestrel-search-badge')) {
          pendingCardRenderMap.delete(cardEl);
          continue;
        }
        const payload = pendingCardRenderMap.get(cardEl);
        if (payload) {
          pendingCardRenderMap.delete(cardEl);
          if (cardViewportObserver) cardViewportObserver.unobserve(cardEl);
          _mountSearchCardBadgeNow(cardEl, payload.product, payload.activeGoal);
          processed++;
          if (processed >= 10) break;
        }
      }
      if (pendingCardQueue.size > 0) {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(step, { timeout: 120 });
        } else {
          setTimeout(step, 40);
        }
      } else {
        isDrainingCardQueue = false;
      }
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(step, { timeout: 120 });
    } else {
      setTimeout(step, 40);
    }
  }

  function _mountSearchCardBadgeNow(cardEl, product, activeGoal) {
    if (!cardEl || cardEl.querySelector('.kestrel-search-badge')) return;

    const computed = window.getComputedStyle(cardEl);
    if (computed.position === 'static') {
      cardEl.style.position = 'relative';
    }
    if (computed.overflow === 'hidden') {
      cardEl.style.overflow = 'visible';
    }

    const badge = document.createElement('div');
    badge.className = 'kestrel-search-badge';

    const hasActiveGoal = activeGoal && (activeGoal.status === 'ACTIVE' || activeGoal.status === 'INFERRED');
    const isInferred = hasActiveGoal && activeGoal.status === 'INFERRED';

    let matchLabel = 'Kestrel';
    let matchColor = '#38bdf8';
    let matchBg = 'rgba(14, 165, 233, 0.18)';

    // Check if card is an unrelated Sponsored ad on Amazon or other search pages
    const isSponsoredCard = Boolean(
      cardEl.classList?.contains('AdHolder') ||
      cardEl.matches?.('.AdHolder, [data-component-type="sp-sponsored-result"]') ||
      cardEl.querySelector?.('.puis-sponsored-label-text, .s-sponsored-label-info-icon, [data-component-type="sp-sponsored-result"]') ||
      /sponsored/i.test(cardEl.innerText?.slice(0, 160) || '')
    );

    if (hasActiveGoal && typeof FitChecker !== 'undefined') {
      let evalRes;
      if (isInferred && typeof FitChecker.evaluateSearchReference === 'function') {
        const sRef = activeGoal.searchReference || (typeof FitChecker.buildSearchReference === 'function'
          ? FitChecker.buildSearchReference(activeGoal.raw_text_scrubbed || activeGoal.title || '', product.store || '')
          : null);
        evalRes = sRef ? FitChecker.evaluateSearchReference(sRef, product) : FitChecker.evaluate(activeGoal, product);
      } else {
        evalRes = FitChecker.evaluate(activeGoal, product);
      }

      if (evalRes.status === 'green') {
        const baseLabel = evalRes.pillLabel || (isInferred ? 'Matches Search' : 'Matches Your Need');
        matchLabel = isSponsoredCard ? `Sponsored · ${baseLabel}` : baseLabel;
        matchColor = '#34d399';
        matchBg = 'rgba(16, 185, 129, 0.2)';
      } else if (evalRes.status === 'yellow') {
        matchLabel = isSponsoredCard ? (evalRes.matchType === 'different_brand' ? 'Sponsored · Different Brand' : 'Sponsored Alternative') : (evalRes.pillLabel || (isInferred ? 'Similar Variant' : 'Close Match'));
        if (isSponsoredCard && /^broad_/.test(evalRes.matchType || '')) matchLabel = `Sponsored · ${evalRes.pillLabel}`;
        matchColor = '#fbbf24';
        matchBg = 'rgba(245, 158, 11, 0.2)';
      } else {
        matchLabel = isSponsoredCard ? 'Sponsored · Unrelated' : (evalRes.pillLabel || 'Different Product');
        matchColor = '#f87171';
        matchBg = 'rgba(239, 68, 68, 0.22)';
      }
    }

    const cardRect = typeof cardEl.getBoundingClientRect === 'function' ? cardEl.getBoundingClientRect() : null;
    const isFlipkartHost = /flipkart\.com/i.test((typeof window !== 'undefined' && window.location?.hostname) || '');
    const anchorLeft = Boolean(isFlipkartHost || (cardRect && cardRect.left < 320));

    badge.style.cssText = `
      position: absolute !important;
      top: 6px !important;
      ${anchorLeft ? 'left: 6px !important; right: auto !important;' : 'right: 6px !important; left: auto !important;'}
      z-index: 2147483000 !important;
      display: inline-flex !important;
      flex-direction: column !important;
      align-items: ${anchorLeft ? 'flex-start' : 'flex-end'} !important;
      gap: 4px !important;
      max-width: calc(100% - 12px) !important;
      padding: 4px 8px !important;
      background: rgba(15, 23, 42, 0.94) !important;
      border: 1px solid rgba(255, 255, 255, 0.16) !important;
      border-radius: 8px !important;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
      font-size: 11px !important;
      font-style: normal !important;
      font-variant: normal !important;
      text-transform: none !important;
      letter-spacing: normal !important;
      line-height: 1.2 !important;
      box-sizing: border-box !important;
      box-shadow: 0 4px 14px rgba(0,0,0,0.35) !important;
      transition: all 0.18s ease !important;
      pointer-events: auto !important;
    `;

    const goalActionBtnText = isInferred ? 'Pin as Need' : 'Set Buying Goal';
    const goalActionBtnTitle = isInferred ? 'Pin this search as your buying goal' : 'Set this product as your buying goal';

    badge.innerHTML = `
      <span class="kestrel-match-pill" style="font-weight:700 !important; color:${matchColor} !important; background:${matchBg} !important; padding:3px 7px !important; border-radius:5px !important; white-space:nowrap !important; font-size:10.5px !important; text-transform:none !important; letter-spacing:normal !important; line-height:1.2 !important;">
        ${matchLabel}
      </span>
      <div class="kestrel-hover-tray" style="display:none !important; flex-wrap:wrap; align-items:center; gap:4px; text-transform:none !important; letter-spacing:normal !important;">
        <button class="kestrel-btn-action-goal" title="${goalActionBtnTitle}" style="background:#0284c7 !important; border:none !important; color:#ffffff !important; border-radius:5px !important; padding:3px 7px !important; font-size:10px !important; font-weight:600 !important; text-transform:none !important; letter-spacing:normal !important; cursor:pointer !important; white-space:nowrap !important;">
          ${goalActionBtnText}
        </button>
        <button class="kestrel-track-quick-btn" title="Track Price Drop" style="background:#334155 !important; border:none !important; color:#ffffff !important; border-radius:5px !important; padding:3px 7px !important; font-size:10px !important; font-weight:600 !important; text-transform:none !important; letter-spacing:normal !important; cursor:pointer !important; white-space:nowrap !important;">
          Track Price
        </button>
        <button class="kestrel-btn-hide" title="Dismiss Card" style="background:#475569 !important; border:none !important; color:#ffffff !important; border-radius:5px !important; padding:3px 6px !important; font-size:10px !important; font-weight:600 !important; text-transform:none !important; letter-spacing:normal !important; cursor:pointer !important;">
          ✕
        </button>
      </div>
    `;

    const hoverTray = badge.querySelector('.kestrel-hover-tray');
    const actionGoalBtn = badge.querySelector('.kestrel-btn-action-goal');
    const trackBtn = badge.querySelector('.kestrel-track-quick-btn');
    const hideBtn = badge.querySelector('.kestrel-btn-hide');

    const showTray = () => { if (hoverTray) hoverTray.style.setProperty('display', 'inline-flex', 'important'); };
    const hideTray = () => { if (hoverTray) hoverTray.style.setProperty('display', 'none', 'important'); };

    cardEl.addEventListener('mouseenter', showTray);
    cardEl.addEventListener('mouseleave', hideTray);
    badge.addEventListener('mouseenter', showTray);

    actionGoalBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      actionGoalBtn.disabled = true;
      if (isInferred) {
        actionGoalBtn.innerText = 'Saved';
        const lockText = activeGoal?.normalizedQuery || activeGoal?.raw_text_scrubbed || product?.title || '';
        const canonicalCat = (typeof FitChecker !== 'undefined' && typeof FitChecker.mapToCanonicalCategory === 'function')
          ? FitChecker.mapToCanonicalCategory((typeof FitChecker.detectProductType === 'function' ? FitChecker.detectProductType(lockText) : null) || lockText)
          : 'general';
        chrome.runtime.sendMessage({ type: 'LOCK_INFERRED_GOAL', goal: { ...(activeGoal || {}), category: canonicalCat } }, (res) => {
          if (res && res.goal) activeGoal = res.goal;
        });
      } else {
        actionGoalBtn.innerText = 'Target Set';
        chrome.runtime.sendMessage({ type: 'SET_GOAL_FROM_PRODUCT', product }, (res) => {
          if (res && res.goal) activeGoal = res.goal;
        });
      }
    });

    trackBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      trackBtn.disabled = true;
      trackBtn.innerText = 'Saving...';
      const targetPrice = Math.round((product.price || 1000) * 0.95);
      chrome.runtime.sendMessage({
        type: 'ADD_PRICE_WATCH',
        product: product,
        targetPrice: targetPrice > 0 ? targetPrice : product.price
      }, () => {
        trackBtn.innerText = 'Tracked';
        trackBtn.style.background = '#059669';
      });
    });

    hideBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      badge.style.display = 'none';
      cardEl.style.transition = 'opacity 0.2s';
      cardEl.style.opacity = '0.35';
    });

    cardEl.appendChild(badge);
  }

  function injectSearchCardBadge(cardEl, product, activeGoal) {
    if (!cardEl || cardEl.querySelector('.kestrel-search-badge')) return;
    if (typeof IntersectionObserver === 'undefined') {
      _mountSearchCardBadgeNow(cardEl, product, activeGoal);
      return;
    }
    if (!cardViewportObserver) {
      cardViewportObserver = new IntersectionObserver((entries, obs) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const payload = pendingCardRenderMap.get(entry.target);
            obs.unobserve(entry.target);
            if (payload) {
              pendingCardRenderMap.delete(entry.target);
              _mountSearchCardBadgeNow(entry.target, payload.product, payload.activeGoal);
            }
          }
        }
      }, { rootMargin: '600px 0px' });
    }
    pendingCardRenderMap.set(cardEl, { product, activeGoal });
    pendingCardQueue.add(cardEl);
    cardViewportObserver.observe(cardEl);
    drainPendingCardsInBatches();
  }

  const originalPushState = history.pushState;
  history.pushState = function (...args) {
    originalPushState.apply(this, args);
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      setTimeout(init, 100);
    }
  };

  const originalReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    originalReplaceState.apply(this, args);
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      setTimeout(init, 100);
    }
  };

  function isKestrelOwnNode(node) {
    if (!node || node.nodeType !== 1) return false;
    const id = node.id || '';
    if (id === 'kestrel-inline-badge-root' || id === 'kestrel-floating-anchor' || id === 'kestrel-toolbar-pointer-toast') {
      return true;
    }
    if (node.classList && node.classList.contains('kestrel-search-badge')) {
      return true;
    }
    if (typeof node.closest === 'function' && node.closest('#kestrel-inline-badge-root, #kestrel-floating-anchor, #kestrel-toolbar-pointer-toast')) {
      return true;
    }
    return false;
  }

  const PRICE_VARIANT_CONTAINER_SELECTOR = '#centerCol, #corePriceDisplay_desktop_feature_div, #apex_desktop, #titleSection, #twister, #twister_feature_div, [id*="variation_"], [class*="price" i], [class*="variant" i], [class*="swatch" i]';

  function isPriceOrVariantMutation(mutations) {
    if (!Array.isArray(mutations)) return false;
    return mutations.some((m) => {
      const t = m.target;
      if (!t || t.nodeType !== 1 || isKestrelOwnNode(t)) return false;
      if (typeof t.matches === 'function' && t.matches(PRICE_VARIANT_CONTAINER_SELECTOR)) return true;
      if (typeof t.closest === 'function' && t.closest(PRICE_VARIANT_CONTAINER_SELECTOR)) return true;
      return false;
    });
  }

  const observer = new MutationObserver((mutations) => {
    const hasNonKestrelMutation = !mutations || mutations.some((m) => {
      if (isKestrelOwnNode(m.target)) return false;
      const added = Array.from(m.addedNodes || []);
      const removed = Array.from(m.removedNodes || []);
      if (added.length > 0 && added.every(isKestrelOwnNode) && removed.every(isKestrelOwnNode)) return false;
      return true;
    });
    if (!hasNonKestrelMutation && window.location.href === lastUrl) {
      return;
    }
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      currentExtractedProduct = null;
      pdpHydrationRetryCount = 0;
      if (pdpHydrationRetryTimer) { clearTimeout(pdpHydrationRetryTimer); pdpHydrationRetryTimer = null; }
      init({ forceRestart: true });
      return;
    }
    if (
      !isRenderingBadge &&
      currentAdapter &&
      typeof currentAdapter.isProductPage === 'function' &&
      currentAdapter.isProductPage() &&
      lastRenderedBadgeKey &&
      lastRenderedBadgeKey.startsWith(window.location.href + '|') &&
      !document.getElementById('kestrel-inline-badge-root')
    ) {
      if (!survivalRecoveryTimer) {
        survivalRecoveryTimer = setTimeout(() => {
          survivalRecoveryTimer = null;
          if (!document.getElementById('kestrel-inline-badge-root') && !isRenderingBadge) {
            renderKestrelBadge(null, true, true);
          }
        }, 150);
      }
    } else if (
      !isRenderingBadge &&
      (!inFlightInitPromise || inFlightInitUrl !== window.location.href) &&
      !document.getElementById('kestrel-inline-badge-root') &&
      pdpHydrationRetryCount < 8 &&
      (_isLikelyPdpUrl(window.location.href) || (currentAdapter && typeof currentAdapter.isProductPage === 'function' && currentAdapter.isProductPage()))
    ) {
      if (!pdpHydrationRetryTimer) {
        pdpHydrationRetryTimer = setTimeout(() => {
          pdpHydrationRetryTimer = null;
          if (!document.getElementById('kestrel-inline-badge-root') && !isRenderingBadge && (!inFlightInitPromise || inFlightInitUrl !== window.location.href)) {
            pdpHydrationRetryCount++;
            init();
          }
        }, 450);
      }
    }
    if (
      currentAdapter &&
      typeof currentAdapter.isProductPage === 'function' &&
      currentAdapter.isProductPage() &&
      isPriceOrVariantMutation(mutations)
    ) {
      clearTimeout(variantUpdateDebounce);
      variantUpdateDebounce = setTimeout(recheckVariantUpdate, 1200);
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  // Fast MV3 SPA URL watcher (ISOLATED world cannot intercept main-world React Router pushState)
  setInterval(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      currentExtractedProduct = null;
      pdpHydrationRetryCount = 0;
      if (pdpHydrationRetryTimer) { clearTimeout(pdpHydrationRetryTimer); pdpHydrationRetryTimer = null; }
      init({ forceRestart: true });
    }
  }, 200);

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area && area !== 'local') return;
      const goalChanged = Boolean(
        changes.kestrel_active_goal ||
        changes.kestrel_live_lab_active_goal ||
        changes.kestrel_active_goal_id ||
        changes.kestrel_goals
      );
      if (goalChanged && currentAdapter && typeof currentAdapter.isProductPage === 'function' && currentAdapter.isProductPage()) {
        renderKestrelBadge(null, false, true);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('load', () => {
      if (
        _isLikelyPdpUrl(window.location.href) &&
        (!document.getElementById('kestrel-inline-badge-root') ||
          !(currentExtractedProduct && (currentExtractedProduct.price > 0 || currentExtractedProduct.is_out_of_stock === true)))
      ) {
        init();
      }
    }, { once: true });
  }
})();
