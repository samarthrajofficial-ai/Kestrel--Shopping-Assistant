/**
 * Kestrel Storage & State Machine (States A, B, C, C_HYBRID, D)
 * Cleanly separates explicit saved User Goals (kestrel_active_goal) from
 * ephemeral Search References (kestrel_search_reference).
 */

const STORAGE_KEYS = {
  ACTIVE_GOAL: 'kestrel_active_goal',
  ACTIVE_GOAL_ID: 'kestrel_active_goal_id',
  GOALS: 'kestrel_goals',
  SEARCH_REFERENCE: 'kestrel_search_reference',
  INFERRED_GOAL: 'kestrel_inferred_goal',
  WATCHED_ITEMS: 'kestrel_watched_items',
  PRICE_WATCHES: 'kestrel_watched_items',
  PURCHASES: 'kestrel_purchases',
  SETTINGS: 'kestrel_settings',
  RECENT_PRODUCTS: 'kestrel_recent_products'
};

const DEFAULT_SETTINGS = {
  backendUrl: 'http://127.0.0.1:8000',
  piiScrubbingEnabled: true,
  goalExpiryDays: 30,
  notificationsEnabled: true,
  optOutTrends: true,
  disabledSites: []
};

const IGNORED_SEARCH_TERMS = new Set([
  'gemini', 'google', 'google gemini', 'chatgpt', 'openai', 'claude', 'perplexity',
  'copilot', 'amazon', 'amazon.in', 'flipkart', 'flipkart.com', 'myntra', 'croma',
  'reliancedigital', 'youtube', 'facebook', 'instagram', 'whatsapp', 'gmail', 'mail',
  'login', 'signin', 'sign in', 'weather', 'news', 'translate', 'maps', 'speedtest',
  'localhost', 'home', 'cart', 'checkout', 'orders'
]);

let _storageQueue = Promise.resolve();
function _atomicStorageOp(fn) {
  const next = _storageQueue.then(() => fn());
  _storageQueue = next.catch(() => {});
  return next;
}

function _isMeaningfulSearch(raw) {
  if (!raw || typeof raw !== 'string') return false;
  if (typeof FitChecker !== 'undefined' && typeof FitChecker.isMeaningfulShoppingSearch === 'function') {
    return FitChecker.isMeaningfulShoppingSearch(raw);
  }
  const clean = raw.replace(/\+/g, ' ').trim().toLowerCase();
  return clean.length >= 2 && !IGNORED_SEARCH_TERMS.has(clean);
}

function _buildRef(rawQuery, store = '') {
  if (typeof FitChecker !== 'undefined' && typeof FitChecker.buildSearchReference === 'function') {
    return FitChecker.buildSearchReference(rawQuery, store);
  }
  if (!_isMeaningfulSearch(rawQuery)) return null;
  const normalizedQuery = rawQuery.replace(/\+/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    rawQuery: rawQuery.trim(),
    normalizedQuery,
    tokens: normalizedQuery.toLowerCase().split(/\s+/).filter(Boolean),
    inferredBrand: null,
    inferredModel: null,
    store: store || '',
    timestamp: Date.now(),
    ttlMs: 2 * 60 * 60 * 1000
  };
}

function _isRefExpired(ref) {
  if (!ref || !ref.timestamp) return true;
  const ttl = ref.ttlMs || (2 * 60 * 60 * 1000);
  return Date.now() > (ref.timestamp + ttl);
}

class KestrelStorage {
  /**
   * Determine current state:
   * - State D: Purchased (strictly scoped to matching product)
   * - State B: Active saved User Goal (matching current product category or no conflicting newer search)
   * - State C_HYBRID: User has a saved Goal for another category AND a newer meaningful Search Reference matching this page
   * - State C: Ephemeral Search Reference only (NO saved goal)
   * - State A: Neutral Product View (no goal, no meaningful search reference)
   */
  static async getCurrentState(currentProductId = null, currentProduct = null) {
    const data = await chrome.storage.local.get([
      STORAGE_KEYS.ACTIVE_GOAL,
      'kestrel_live_lab_active_goal',
      STORAGE_KEYS.SEARCH_REFERENCE,
      STORAGE_KEYS.INFERRED_GOAL,
      'kestrel_live_lab_inferred_goal',
      STORAGE_KEYS.PURCHASES,
      'kestrel_live_lab_purchases'
    ]);

    const purchases = data[STORAGE_KEYS.PURCHASES] || data['kestrel_live_lab_purchases'] || [];
    let activeGoal = data[STORAGE_KEYS.ACTIVE_GOAL] || data['kestrel_live_lab_active_goal'] || null;
    let searchRef = data[STORAGE_KEYS.SEARCH_REFERENCE] || null;

    // Backwards-compat: hydrate searchRef from legacy INFERRED_GOAL if present
    if (!searchRef) {
      const legacyInf = data[STORAGE_KEYS.INFERRED_GOAL] || data['kestrel_live_lab_inferred_goal'] || null;
      if (legacyInf && legacyInf.status === 'INFERRED') {
        const exp = new Date(legacyInf.expires_at || 0).getTime();
        if (exp > 0 && Date.now() > exp) {
          legacyInf.status = 'EXPIRED';
          await chrome.storage.local.set({ [STORAGE_KEYS.INFERRED_GOAL]: legacyInf });
        } else {
          searchRef = _buildRef(legacyInf.raw_text_scrubbed || legacyInf.title || '', legacyInf.store || '');
        }
      }
    }

    // Expire stale searchReference
    if (searchRef && (_isRefExpired(searchRef) || !_isMeaningfulSearch(searchRef.normalizedQuery || searchRef.rawQuery))) {
      searchRef = null;
      if (typeof chrome.storage.local.remove === 'function') {
        await chrome.storage.local.remove([STORAGE_KEYS.SEARCH_REFERENCE, STORAGE_KEYS.INFERRED_GOAL, 'kestrel_live_lab_inferred_goal']);
      }
    }

    // Prefer fresh in-tab search query (?keywords= or ?q=) if meaningful
    // Idempotent read: only write to storage if normalizedQuery or store actually changed (or existing searchRef was null/expired)
    if (currentProduct && currentProduct.page_search_query) {
      const freshRef = _buildRef(currentProduct.page_search_query, currentProduct.store || '');
      if (freshRef) {
        const sameAsExisting = Boolean(
          searchRef &&
          !_isRefExpired(searchRef) &&
          String(searchRef.normalizedQuery || '').trim().toLowerCase() === String(freshRef.normalizedQuery || '').trim().toLowerCase() &&
          String(searchRef.store || '').trim().toLowerCase() === String(freshRef.store || '').trim().toLowerCase()
        );
        if (!sameAsExisting) {
          searchRef = freshRef;
          await chrome.storage.local.set({ [STORAGE_KEYS.SEARCH_REFERENCE]: freshRef });
        }
      }
    }

    // 1. State D: Purchased (strictly scoped to matching product)
    const matchingPurchase = currentProductId && purchases.find(p => p.product_id === currentProductId);
    if (matchingPurchase) {
      return {
        state: 'D',
        status: 'PURCHASED',
        goal: activeGoal,
        searchReference: searchRef,
        purchase: matchingPurchase
      };
    }
    if (currentProductId && activeGoal && (activeGoal.status === 'PURCHASED' || activeGoal.status === 'PURCHASED_EXTERNAL') && activeGoal.purchased_product_id === currentProductId) {
      return { state: 'D', status: 'PURCHASED', goal: activeGoal, searchReference: searchRef };
    }

    // Validate Active Goal expiry
    let hasActiveGoal = false;
    if (activeGoal && activeGoal.status === 'ACTIVE') {
      const expiresAt = new Date(activeGoal.expires_at || 0).getTime();
      if (expiresAt > 0 && Date.now() > expiresAt) {
        activeGoal.status = 'EXPIRED';
        await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_GOAL]: activeGoal });
        activeGoal = null;
      } else {
        hasActiveGoal = true;
      }
    }

    // 2. Hybrid vs State B: User HAS an explicit Saved Goal
    if (hasActiveGoal) {
      if (searchRef && currentProduct && currentProduct.title && typeof FitChecker !== 'undefined') {
        const shouldPause = typeof FitChecker.shouldPauseGoalForSearch === 'function'
          ? FitChecker.shouldPauseGoalForSearch(activeGoal, searchRef, currentProduct)
          : false;

        // If Saved Goal conflicts with current product/search AND newer search matches this page (green/yellow)
        if (shouldPause) {
          let pausedLabel = 'Saved Goal';
          if (activeGoal.category && activeGoal.category !== 'general') {
            pausedLabel = activeGoal.category.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
          } else {
            const rawText = String(activeGoal.raw_text_scrubbed || 'Saved Goal').replace(/\s+/g, ' ').trim();
            if (rawText.length <= 28) {
              pausedLabel = rawText;
            } else {
              const priceMatch = rawText.match(/(?:under|below|around|within|<=|≤)?\s*(?:₹|Rs\.?\s*)\d[\d,]*(?:\s*k)?/i);
              if (priceMatch) {
                const pricePart = priceMatch[0].trim();
                const prefixRaw = rawText.slice(0, priceMatch.index).trim();
                const maxPrefixLen = Math.max(8, 28 - pricePart.length - 1);
                let prefix = prefixRaw;
                if (prefix.length > maxPrefixLen) {
                  prefix = prefix.slice(0, maxPrefixLen).replace(/\s+\S*$/, '').trim() || prefix.slice(0, maxPrefixLen).trim();
                }
                pausedLabel = `${prefix} ${pricePart}`.trim();
              } else {
                const cut = rawText.slice(0, 28);
                const wordSafe = cut.replace(/\s+\S*$/, '').trim();
                pausedLabel = wordSafe.length >= 6 ? wordSafe : cut.trim();
              }
            }
          }
          return {
            state: 'C_HYBRID',
            status: 'HYBRID',
            goal: activeGoal,
            searchReference: searchRef,
            pausedGoalLabel: pausedLabel
          };
        }
      }
      return { state: 'B', status: 'ACTIVE', goal: activeGoal, searchReference: searchRef };
    }

    // 3. State C: Ephemeral Search Reference Only (no saved goal)
    if (searchRef) {
      if (currentProduct && currentProduct.title && typeof FitChecker !== 'undefined') {
        const check = FitChecker.evaluateSearchReference(searchRef, currentProduct);
        // If user clicked an unrelated link from an old search, drop cleanly to State A
        if ((check.status === 'red' || check.staleInferred) && !currentProduct.page_search_query) {
          return { state: 'A', status: 'NONE', goal: null, searchReference: null };
        }
      }
      return {
        state: 'C',
        status: 'SEARCH_REFERENCE',
        goal: {
          goal_id: 'sref_' + searchRef.timestamp.toString(36),
          raw_text_scrubbed: searchRef.normalizedQuery,
          category: 'general',
          status: 'INFERRED',
          source: 'SEARCH_REFERENCE',
          store: searchRef.store
        },
        searchReference: searchRef
      };
    }

    // 4. State A: Neutral Product View
    return { state: 'A', status: 'NONE', goal: null, searchReference: null };
  }

  static async getActiveGoal() {
    const res = await chrome.storage.local.get([STORAGE_KEYS.ACTIVE_GOAL, 'kestrel_live_lab_active_goal']);
    const goal = res[STORAGE_KEYS.ACTIVE_GOAL] || res['kestrel_live_lab_active_goal'] || null;
    if (!goal || goal.status !== 'ACTIVE') return null;
    const expiresAt = new Date(goal.expires_at || 0).getTime();
    if (expiresAt > 0 && Date.now() > expiresAt) return null;
    return goal;
  }

  static clearActiveGoal(removeFromSavedList = false) {
    return _atomicStorageOp(async () => {
      const current = await this.getActiveGoal();
      const keysToRemove = [
        STORAGE_KEYS.ACTIVE_GOAL,
        STORAGE_KEYS.ACTIVE_GOAL_ID,
        'kestrel_live_lab_active_goal',
        STORAGE_KEYS.INFERRED_GOAL,
        'kestrel_live_lab_inferred_goal'
      ];
      if (typeof chrome.storage.local.remove === 'function') {
        await chrome.storage.local.remove(keysToRemove);
      } else {
        await chrome.storage.local.set({
          [STORAGE_KEYS.ACTIVE_GOAL]: null,
          [STORAGE_KEYS.ACTIVE_GOAL_ID]: null,
          'kestrel_live_lab_active_goal': null,
          [STORAGE_KEYS.INFERRED_GOAL]: null,
          'kestrel_live_lab_inferred_goal': null
        });
      }
      if (removeFromSavedList && current) {
        const cid = current.goal_id || current.id;
        let goals = await this.getAllGoals();
        goals = goals.filter(g => (g.goal_id !== cid && g.id !== cid));
        await chrome.storage.local.set({ [STORAGE_KEYS.GOALS]: goals });
      }
      return null;
    });
  }

  static async getSearchReference() {
    const res = await chrome.storage.local.get([STORAGE_KEYS.SEARCH_REFERENCE]);
    const ref = res[STORAGE_KEYS.SEARCH_REFERENCE] || null;
    if (!ref || _isRefExpired(ref)) return null;
    return ref;
  }

  static async setSearchReference(rawQuery, store = '') {
    const ref = _buildRef(rawQuery, store);
    if (!ref) {
      // Gibberish or non-shopping query: do NOT enter State C
      return null;
    }
    await chrome.storage.local.set({
      [STORAGE_KEYS.SEARCH_REFERENCE]: ref
    });
    return ref;
  }

  static async getAllGoals() {
    const res = await chrome.storage.local.get([STORAGE_KEYS.GOALS, STORAGE_KEYS.ACTIVE_GOAL]);
    let goals = res[STORAGE_KEYS.GOALS] || [];
    const activeGoal = res[STORAGE_KEYS.ACTIVE_GOAL] || null;

    if (goals.length === 0 && activeGoal && activeGoal.status === 'ACTIVE') {
      goals = [activeGoal];
      await chrome.storage.local.set({ [STORAGE_KEYS.GOALS]: goals, [STORAGE_KEYS.ACTIVE_GOAL_ID]: activeGoal.goal_id });
    }
    return goals;
  }

  static setActiveGoalId(goalId) {
    return _atomicStorageOp(async () => {
      const goals = await this.getAllGoals();
      const match = goals.find(g => (g.goal_id === goalId || g.id === goalId));
      if (match) {
        match.status = 'ACTIVE';
        match.updated_at = new Date().toISOString();
        await chrome.storage.local.set({
          [STORAGE_KEYS.GOALS]: goals,
          [STORAGE_KEYS.ACTIVE_GOAL]: match,
          'kestrel_live_lab_active_goal': match,
          [STORAGE_KEYS.ACTIVE_GOAL_ID]: match.goal_id || match.id
        });
        return match;
      }
      return null;
    });
  }

  static deleteGoalById(goalId) {
    return _atomicStorageOp(async () => {
      let goals = await this.getAllGoals();
      goals = goals.filter(g => (g.goal_id !== goalId && g.id !== goalId));
      const active = await this.getActiveGoal();
      let newActive = null;
      if (active && (active.goal_id === goalId || active.id === goalId)) {
        newActive = goals.length > 0 ? goals[0] : null;
      } else {
        newActive = active;
      }

      const updates = { [STORAGE_KEYS.GOALS]: goals };
      if (newActive) {
        updates[STORAGE_KEYS.ACTIVE_GOAL] = newActive;
        updates['kestrel_live_lab_active_goal'] = newActive;
        updates[STORAGE_KEYS.ACTIVE_GOAL_ID] = newActive.goal_id || newActive.id;
      } else if (typeof chrome.storage.local.remove === 'function') {
        await chrome.storage.local.remove([
          STORAGE_KEYS.ACTIVE_GOAL,
          STORAGE_KEYS.ACTIVE_GOAL_ID,
          'kestrel_live_lab_active_goal',
          STORAGE_KEYS.INFERRED_GOAL,
          'kestrel_live_lab_inferred_goal'
        ]);
      }
      await chrome.storage.local.set(updates);
      return newActive;
    });
  }

  static async autoSelectBestGoal(product) {
    if (!product || !product.title) return null;
    const goals = await this.getAllGoals();
    if (!goals || goals.length === 0) return null;
    if (goals.length === 1) {
      return await this.setActiveGoalId(goals[0].goal_id || goals[0].id);
    }

    const pTitle = (product.title || '').toLowerCase();
    const pCanon = this._resolveCanonicalCategory(product.title || '', product.category || '');

    let bestGoal = null;
    let highestScore = -1;

    for (const g of goals) {
      let score = 0;
      const gCanon = this._resolveCanonicalCategory(g.raw_text_scrubbed || '', g.category || '');
      const gText = (g.raw_text_scrubbed || '').toLowerCase();

      if (gCanon && gCanon !== 'general' && pCanon && pCanon !== 'general' && gCanon === pCanon) {
        score += 100;
      } else if (gCanon && gCanon !== 'general' && pTitle.includes(gCanon)) {
        score += 50;
      }

      if (typeof FitChecker !== 'undefined' && typeof FitChecker.evaluate === 'function') {
        try {
          const ev = FitChecker.evaluate(g, product);
          if (ev && ev.status === 'green') score += 50;
          else if (ev && ev.status === 'yellow') score += 25;
        } catch (e) {}
      }

      const tokens = (gText + ' ' + gCanon).split(/[^a-z0-9]+/).filter(t => t.length > 2 && !['under', 'below', 'around', 'best', 'for', 'with', 'the', 'and'].includes(t));
      tokens.forEach(t => {
        if (pTitle.includes(t)) score += 10;
      });

      if (score > highestScore && score >= 20) {
        highestScore = score;
        bestGoal = g;
      }
    }

    if (bestGoal) {
      return await this.setActiveGoalId(bestGoal.goal_id || bestGoal.id);
    }
    return null;
  }

  static saveGoal(goal) {
    return _atomicStorageOp(async () => {
      const settings = await this.getSettings();
      const expiryDays = settings.goalExpiryDays || 30;

      const enrichedGoal = {
        ...goal,
        goal_id: goal.goal_id || goal.id || 'g_' + Date.now().toString(36),
        id: goal.goal_id || goal.id || 'g_' + Date.now().toString(36),
        status: 'ACTIVE',
        created_at: goal.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString()
      };

      let goals = await this.getAllGoals();
      const existingIndex = goals.findIndex(g => (g.goal_id === enrichedGoal.goal_id || g.id === enrichedGoal.goal_id));
      if (existingIndex >= 0) {
        goals[existingIndex] = enrichedGoal;
      } else {
        goals.unshift(enrichedGoal);
      }

      await chrome.storage.local.set({
        [STORAGE_KEYS.GOALS]: goals,
        [STORAGE_KEYS.ACTIVE_GOAL]: enrichedGoal,
        'kestrel_live_lab_active_goal': enrichedGoal,
        [STORAGE_KEYS.ACTIVE_GOAL_ID]: enrichedGoal.goal_id
      });
      return enrichedGoal;
    });
  }

  static _resolveCanonicalCategory(rawText, fallbackCategory = '') {
    const candidate = String(rawText || fallbackCategory || '').trim();
    if (!candidate) return 'general';
    if (typeof FitChecker !== 'undefined' && typeof FitChecker.mapToCanonicalCategory === 'function') {
      const rawType = typeof FitChecker.detectProductType === 'function' ? FitChecker.detectProductType(candidate) : null;
      const mapped = FitChecker.mapToCanonicalCategory(rawType || fallbackCategory || candidate);
      if (mapped && mapped !== 'general') return mapped;
    }
    if (typeof KestrelNormalize !== 'undefined' && typeof KestrelNormalize.normalizeCategory === 'function') {
      const norm = KestrelNormalize.normalizeCategory(fallbackCategory || candidate);
      if (norm && /^[a-z0-9_]{2,28}$/.test(norm)) return norm;
    }
    return 'general';
  }

  static async setGoalFromProduct(product) {
    const category = this._resolveCanonicalCategory(product?.title || '', product?.category || '');

    const price = product.price || 0;
    const maxBudget = price > 0 ? Math.round(price * 1.1) : null;

    let cleanShortTitle = String(product.title || 'Product').replace(/\s+/g, ' ').trim();
    const wasTruncated = cleanShortTitle.length > 48;
    if (wasTruncated) {
      const cut = cleanShortTitle.slice(0, 48);
      const wordSafe = cut.replace(/\s+\S*$/, '').trim();
      cleanShortTitle = wordSafe.length >= 12 ? wordSafe : cut.trim();
    }
    // Strip trailing unclosed parenthesis/bracket or dangling stop words/punctuation
    if ((cleanShortTitle.match(/\(/g) || []).length > (cleanShortTitle.match(/\)/g) || []).length) {
      cleanShortTitle = cleanShortTitle.replace(/\s*\([^)]*$/, '').trim();
    }
    cleanShortTitle = cleanShortTitle.replace(/[,\-–—|:;]+$/, '').trim();
    if (wasTruncated) {
      cleanShortTitle = cleanShortTitle.replace(/\s+(?:with|for|and|or|in|on|to|of|by|at|from)$/i, '').trim();
    }
    cleanShortTitle = cleanShortTitle.replace(/[,\-–—|:;]+$/, '').trim() || 'Product';

    const goal = {
      goal_id: 'g_' + Date.now().toString(36),
      category: category,
      raw_text_scrubbed: `Similar to ${cleanShortTitle} around ${price ? '₹' + price.toLocaleString('en-IN') : 'budget'}`,
      requirements: {
        reference_product: product.title,
        reference_specs: product.specs || {}
      },
      max_price_inr: maxBudget,
      sort_by: 'value',
      status: 'ACTIVE',
      source: 'FROM_PRODUCT'
    };

    return await this.saveGoal(goal);
  }

  static markPurchased(productId, store, pricePaid = 0, source = 'EXTERNAL_DETECTION', orderId = null) {
    return _atomicStorageOp(async () => {
      const purchases = await this.getPurchases();
      const normalizedOrderId = typeof orderId === 'string' && orderId.trim() ? orderId.trim() : null;
      if (normalizedOrderId) {
        const existingPurchase = purchases.find(p => p.order_id === normalizedOrderId && p.store === store);
        if (existingPurchase) return existingPurchase;
      }
      const activeGoal = await this.getActiveGoal();

      const returnDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
      const warrantyDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

      const record = {
        purchase_id: 'p_' + Date.now().toString(36),
        product_id: productId,
        store: store,
        price_paid: pricePaid,
        purchased_at: new Date().toISOString(),
        source: source,
        order_id: normalizedOrderId,
        return_until: returnDate,
        warranty_until: warrantyDate
      };

      purchases.unshift(record);
      await chrome.storage.local.set({
        [STORAGE_KEYS.PURCHASES]: purchases,
        'kestrel_live_lab_purchases': purchases
      });

      if (activeGoal) {
        activeGoal.status = source === 'AFFILIATE_CLICK' ? 'PURCHASED' : 'PURCHASED_EXTERNAL';
        activeGoal.purchased_product_id = productId;
        let goals = await this.getAllGoals();
        const idx = goals.findIndex(g => g.goal_id === activeGoal.goal_id);
        if (idx >= 0) {
          goals[idx] = activeGoal;
          await chrome.storage.local.set({ [STORAGE_KEYS.GOALS]: goals });
        }
        const updatedGoal = { ...activeGoal, status: 'NONE', purchased_product_id: productId };
        await chrome.storage.local.set({
          [STORAGE_KEYS.ACTIVE_GOAL]: updatedGoal,
          'kestrel_live_lab_active_goal': updatedGoal
        });
      }

      return record;
    });
  }

  static async dismissGoal(reason = 'DISMISSED') {
    await this.clearActiveGoal(false);
  }

  static async lockInferredGoal(inferredGoalOrRef = null) {
    let queryText = '';
    let store = '';
    if (inferredGoalOrRef) {
      queryText = inferredGoalOrRef.normalizedQuery || inferredGoalOrRef.raw_text_scrubbed || inferredGoalOrRef.rawQuery || '';
      store = inferredGoalOrRef.store || '';
    } else {
      const ref = await this.getSearchReference();
      if (ref) {
        queryText = ref.normalizedQuery || ref.rawQuery || '';
        store = ref.store || '';
      }
    }
    if (!queryText) return null;

    const providedCat = inferredGoalOrRef?.category && /^[a-z0-9_]{2,28}$/.test(String(inferredGoalOrRef.category)) && inferredGoalOrRef.category !== 'general'
      ? String(inferredGoalOrRef.category)
      : '';
    const detectedCat = providedCat || this._resolveCanonicalCategory(queryText, '');

    const parsedRule = (typeof RuleParser !== 'undefined' && typeof RuleParser.parse === 'function')
      ? RuleParser.parse(queryText)
      : null;
    const finalCat = (detectedCat && detectedCat !== 'general')
      ? detectedCat
      : (parsedRule && parsedRule.category && parsedRule.category !== 'general' ? parsedRule.category : 'general');
    const activeGoal = {
      goal_id: 'goal_' + Date.now().toString(36),
      raw_text_scrubbed: queryText,
      category: finalCat,
      max_price_inr: (parsedRule && parsedRule.max_price_inr) ? parsedRule.max_price_inr : (inferredGoalOrRef?.max_price_inr || null),
      requirements: (parsedRule && parsedRule.requirements) ? parsedRule.requirements : {},
      sort_by: (parsedRule && parsedRule.sort_by) ? parsedRule.sort_by : 'value',
      preferences: (parsedRule && parsedRule.preferences) ? parsedRule.preferences : {},
      status: 'ACTIVE',
      source: 'PINNED_SEARCH',
      store: store,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    };
    return await this.saveGoal(activeGoal);
  }

  static async getPurchases() {
    const res = await chrome.storage.local.get([STORAGE_KEYS.PURCHASES, 'kestrel_live_lab_purchases']);
    return res[STORAGE_KEYS.PURCHASES] || res['kestrel_live_lab_purchases'] || [];
  }

  static async getWatchedItems() {
    const res = await chrome.storage.local.get([STORAGE_KEYS.WATCHED_ITEMS, 'kestrel_live_lab_watched_items']);
    return res[STORAGE_KEYS.WATCHED_ITEMS] || res['kestrel_live_lab_watched_items'] || [];
  }

  static addWatchItem(product, targetPrice, opts = {}) {
    return _atomicStorageOp(async () => {
      const items = await this.getWatchedItems();
      const idx = items.findIndex(w => w.product_id === product.product_id && w.store === product.store);
      const watch = {
        watch_id: opts.backendWatchId || ('w_' + Date.now().toString(36)),
        backend_watch_id: opts.backendWatchId || null,
        product_id: product.product_id,
        title: product.title,
        store: product.store,
        url: product.url,
        last_price: product.price || 0,
        target_price: targetPrice || product.price || 0,
        restock_watch: Boolean(opts.restockWatch),
        is_recurring: Boolean(opts.isRecurring),
        alert_sent: false,
        created_at: new Date().toISOString()
      };
      if (idx >= 0) items[idx] = watch;
      else items.unshift(watch);
      await chrome.storage.local.set({
        [STORAGE_KEYS.WATCHED_ITEMS]: items,
        'kestrel_live_lab_watched_items': items
      });
      return watch;
    });
  }

  static updateWatchBackendId(localWatchId, backendWatchId) {
    if (!localWatchId || !backendWatchId) return Promise.resolve(null);
    return _atomicStorageOp(async () => {
      const items = await this.getWatchedItems();
      const idx = items.findIndex(w => w && (w.watch_id === localWatchId || w.product_id === localWatchId));
      if (idx >= 0) {
        items[idx].backend_watch_id = backendWatchId;
        items[idx].watch_id = backendWatchId;
        await chrome.storage.local.set({
          [STORAGE_KEYS.WATCHED_ITEMS]: items,
          'kestrel_live_lab_watched_items': items
        });
        return items[idx];
      }
      return null;
    });
  }

  static removeWatchItem(productId, store = null) {
    return _atomicStorageOp(async () => {
      const items = await this.getWatchedItems();
      const targetId = String(productId || '');
      const targetStore = store ? String(store).toLowerCase() : null;
      const remaining = items.filter(w => {
        if (!w) return false;
        const idMatch = String(w.product_id || '') === targetId || String(w.watch_id || '') === targetId;
        if (!idMatch) return true;
        if (targetStore && w.store && String(w.store).toLowerCase() !== targetStore) return true;
        return false;
      });
      await chrome.storage.local.set({
        [STORAGE_KEYS.WATCHED_ITEMS]: remaining,
        'kestrel_live_lab_watched_items': remaining
      });
      return remaining;
    });
  }

  static async getSettings() {
    const res = await chrome.storage.local.get([STORAGE_KEYS.SETTINGS, 'kestrel_live_lab_settings']);
    return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || res['kestrel_live_lab_settings'] || {}) };
  }

}

if (typeof globalThis !== 'undefined') {
  globalThis.KestrelStorage = KestrelStorage;
  globalThis.STORAGE_KEYS = STORAGE_KEYS;
}
if (typeof window !== 'undefined') {
  window.KestrelStorage = KestrelStorage;
  window.STORAGE_KEYS = STORAGE_KEYS;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { KestrelStorage, STORAGE_KEYS, DEFAULT_SETTINGS };
}
