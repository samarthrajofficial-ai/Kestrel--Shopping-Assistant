/**
 * Kestrel Default Universal Adapter
 * Handles generic stores (Croma, MDComputers, VedantComputers, or any e-commerce site)
 * using schema.org Microdata, JSON-LD, OpenGraph, and standard HTML structures.
 */

const DefaultAdapter = {
  get store() {
    return (typeof window !== 'undefined' && window.location?.hostname?.replace(/^www\./i, '')) || 'demo.store';
  },

  matches(url) {
    // Exclude search engines, social media, video platforms, dev/saas tools, and local hosts to prevent false triggers
    const nonShopping = /google\.|bing\.|duckduckgo\.|yahoo\.|youtube\.|reddit\.|facebook\.|instagram\.|twitter\.|x\.com|github\.|github\.io|wikipedia\.|linkedin\.|notion\.so|chatgpt\.com|claude\.ai|medium\.com|stackoverflow\.com|vercel\.app|figma\.com|canva\.com|localhost|127\.0\.0\.1/i;
    if (nonShopping.test(url)) return false;
    return true; // Universal fallback for any e-commerce merchant
  },

  isProductPage() {
    const url = (typeof window !== 'undefined' && window.location?.href) || '';
    const pathname = (typeof window !== 'undefined' && window.location?.pathname) || '';
    // 1. Exclude Non-Commerce URL Paths
    const nonCommercePaths = /\/(pricing|plans|subscription|billing|membership|rates|fare|quote|calculator|stocks|crypto|market|news|blog|article|post|dashboard|admin|login|signup)\b/i;
    if (nonCommercePaths.test(pathname) || nonCommercePaths.test(url)) return false;

    // Non-store exclusion guards (blogs, reviews, articles, news, comparison guides)
    const ogType = document.querySelector('meta[property="og:type"]')?.content?.toLowerCase() || '';
    if (ogType === 'article' || ogType === 'news') return false;
    if (/\/(?:blog|news|article|reviews|best-|top-\d+|comparisons|guides|wiki)\b/i.test(pathname)) return false;

    // 2. Verified E-Commerce Action Button (broadened for hashed CSS-module SPAs like Croma)
    const buyButtonSelectors = [
      'button', '[role="button"]', 'input[type="submit"]', 'a[role="button"]',
      'a[class*="buy" i]', 'a[id*="buy" i]',
      '[data-action*="add-to-cart"]', '.add-to-cart', '.add-to-bag',
      '.prod-add-to-cart', '.buy-now-btn', '.pdp-add-to-bag'
    ];
    const hasRealBuyButton = Array.from(document.querySelectorAll(buyButtonSelectors.join(','))).some(btn => {
      const btnText = (btn.innerText || btn.textContent || btn.value || '').trim();
      return /\b(?:add to (?:cart|bag|basket)|buy now|order now|pre-order)\b/i.test(btnText);
    });
    // 3. Schema.org JSON-LD Product with Valid Offers (per-tag try/catch so one invalid script never skips valid Product JSON-LD)
    let hasStructuredProduct = false;
    const scripts = document.querySelectorAll ? document.querySelectorAll('script[type="application/ld+json"]') : [];
    for (const s of scripts) {
      try {
        const text = s.innerText || s.textContent || '';
        if (text.includes('"Product"')) {
          const json = JSON.parse(text);
          const data = Array.isArray(json)
            ? json.find(x => x && (x['@type'] === 'Product' || (Array.isArray(x['@type']) && x['@type'].includes('Product'))))
            : (json['@graph'] ? json['@graph'].find(x => x && x['@type'] === 'Product') : json);
          if (data && (data['@type'] === 'Product' || (Array.isArray(data['@type']) && data['@type'].includes('Product')))) {
            if (data.offers || (data.name && hasRealBuyButton)) {
              hasStructuredProduct = true;
              break;
            }
          }
        }
      } catch (e) {}
    }
    // 4. OpenGraph Product Meta Tag
    const isOgProduct = ogType && /product/i.test(ogType);
    // 5. Explicit Product Heading (NEVER fall back to document.title length)
    const productHeading = document.querySelector(
      'h1.product-title, h1[class*="title" i], [data-testid*="title" i], [itemprop="name"], .pdp-title, .product-name, .prod-title, ' +
      'span[class*="Heading" i], p[class*="Heading" i], h1[class*="Heading" i], h1'
    );
    const hasExplicitTitle = Boolean(productHeading && (productHeading.innerText || productHeading.textContent || '').trim().length > 3);
    // 6. Strict Verification: Must have structured product metadata OR OpenGraph product OR (explicit product title + real Add to Cart/Buy button)
    if (hasStructuredProduct || isOgProduct) return true;
    if (hasExplicitTitle && hasRealBuyButton) return true;

    // 7. Verified retailer PDP URL hydration check (e.g. croma.com /p/317417 once title/h1 + price OR CTA hydrates)
    const host = (typeof window !== 'undefined' && window.location?.hostname) || '';
    const isVerifiedCromaPdp = /croma\.com/i.test(host) && /\/p\/\d+/i.test(pathname);
    if (isVerifiedCromaPdp) {
      const bodySample = (document.body?.innerText || '').slice(0, 1500);
      if (!/\b(?:product\s+(?:is\s+)?discontinued|page\s+not\s+found)\b/i.test(bodySample)) {
        const hasPriceNode = Boolean(
          document.querySelector('#pdp-product-price, [data-testid="new-price"], .new-price .amount, .pdp-price-info .amount, .cp-price .amount, span.amount, [data-testid*="price" i], [class*="price" i]')
        );
        if ((hasExplicitTitle && (hasPriceNode || hasRealBuyButton)) || (hasPriceNode && hasRealBuyButton)) return true;
      }
    }
    return false;
  },

  isThankYouPage() {
    const url = window.location.href.toLowerCase();
    return (
      url.includes('thank-you') ||
      url.includes('order-confirmed') ||
      url.includes('checkout/success') ||
      /order confirmation|thank you for your purchase/i.test(document.body.innerText.slice(0, 1000))
    );
  },

  getSearchKeywords() {
    const params = new URLSearchParams(window.location.search);
    return params.get('q') || params.get('query') || params.get('search') || null;
  },

  getInsertionPoint() {
    return (
      document.querySelector('#pdp-product-price, [data-testid="new-price"], .pdp-price-info, .cp-price, .price, .product-price, [itemprop="price"]') ||
      document.querySelector('h1')
    );
  },

  extractProduct() {
    let title = document.title;
    let price = 0;
    let mrp = 0;
    let mrpFromStructured = false;
    let mrpFromMainPriceBox = false;
    let description = '';
    const specs = {};

    const parseRawPrice = (val) => {
      if (val == null || val === '') return 0;
      if (typeof KestrelNormalize !== 'undefined' && typeof KestrelNormalize.normalizePrice === 'function') {
        return KestrelNormalize.normalizePrice(String(val)) || 0;
      }
      const cleaned = String(val).replace(/,/g, '');
      const m = cleaned.match(/\d+(?:\.\d+)?/);
      if (!m) return 0;
      const num = parseFloat(m[0]);
      return !isNaN(num) && num > 0 ? Math.round(num) : 0;
    };

    // 1. Try parsing JSON-LD first (per-tag try/catch so one malformed block never skips later Product JSON-LD)
    const ldScripts = document.querySelectorAll ? document.querySelectorAll('script[type="application/ld+json"]') : [];
    for (const s of ldScripts) {
      try {
        const json = JSON.parse(s.innerText || s.textContent || '{}');
        const isProdNode = (node) => {
          if (!node || typeof node !== 'object') return false;
          const t = node['@type'];
          const types = (Array.isArray(t) ? t : (t ? [t] : [])).map(v => String(v).toLowerCase());
          if (types.some(v => ['breadcrumblist', 'website', 'organization', 'itemlist', 'searchaction', 'webpage'].includes(v))) {
            return false;
          }
          return types.includes('product') || Boolean(node.offers);
        };
        const data = Array.isArray(json)
          ? json.find(isProdNode)
          : (Array.isArray(json['@graph']) ? json['@graph'].find(isProdNode) : (isProdNode(json) ? json : null));
        if (data) {
          title = data.name || title;
          if (data.offers) {
            const offerList = Array.isArray(data.offers) ? data.offers : [data.offers];
            let bestOfferPrice = 0;
            for (const offer of offerList) {
              if (!offer || typeof offer !== 'object') continue;
              const rawOfferPrice = offer.lowPrice != null ? offer.lowPrice : offer.price;
              if (rawOfferPrice != null && String(rawOfferPrice).trim() !== '') {
                const parsed = parseRawPrice(rawOfferPrice);
                if (parsed > 0 && (!bestOfferPrice || parsed < bestOfferPrice)) {
                  bestOfferPrice = parsed;
                }
              }
              if (offer.highPrice != null && String(offer.highPrice).trim() !== '') {
                const parsedHigh = parseRawPrice(offer.highPrice);
                if (parsedHigh > mrp) {
                  mrp = parsedHigh;
                  mrpFromStructured = true;
                }
              }
            }
            if (bestOfferPrice > 0) price = bestOfferPrice;
          }
          if (data.description) description = data.description;
          break;
        }
      } catch (e) {
        // Skip malformed JSON-LD tag and continue checking subsequent script tags
      }
    }

    // 2. OpenGraph / Microdata / DOM title if not from JSON-LD
    if (!title || title === document.title) {
      const ogTitle = document.querySelector('meta[property="og:title"]');
      if (ogTitle && ogTitle.content && ogTitle.content.trim()) {
        title = ogTitle.content.trim();
      } else {
        const titleSelectors = [
          '.prod-title', 'h1.prod-title', '.prod-name', // Ajio
          'span[class*="Heading" i]', 'h1[class*="Heading" i]', 'p[class*="Heading" i]', // Meesho
          'h1.product-title', 'h1[class*="title" i]', '[itemprop="name"]', '.pdp-title', '#product-info', 'h1'
        ];
        for (const sel of titleSelectors) {
          const el = document.querySelector(sel);
          if (el && el.innerText && el.innerText.trim()) {
            const raw = el.innerText.trim();
            const cleanCheck = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (cleanCheck !== 'reliancedigital' && cleanCheck !== 'croma' && cleanCheck !== 'flipkart' && cleanCheck !== 'amazon') {
              title = raw;
              break;
            }
          }
        }
      }
    }

    // Safety check against generic store brand titles (Bug #05)
    const cleanT = (title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleanT === 'reliancedigital' || cleanT === 'reliance' || cleanT === 'croma' || cleanT === 'flipkart' || cleanT === 'amazon') {
      let cleaned = (typeof document !== 'undefined' ? (document.title || '') : '')
        .replace(/^Buy\s+/i, '')
        .replace(/\s+Online\s+at\s+Best\s+Price.*$/i, '')
        .replace(/\s*[-|]\s*(?:Reliance\s*Digital|Croma|Flipkart|Amazon).*$/i, '')
        .trim();
      if (cleaned.length > 3) {
        title = cleaned;
      } else {
        const path = (typeof window !== 'undefined' && window.location?.pathname) || '';
        const match = path.match(/\/([^\/]+)\/(?:p|dp|itm)/);
        if (match && match[1]) {
          title = match[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        }
      }
    }

    // 3. OpenGraph / Microdata / DOM price if not from JSON-LD
    if (!price) {
      const ogPrice = document.querySelector('meta[property="og:price:amount"], meta[property="product:price:amount"]');
      if (ogPrice && ogPrice.content) {
        const p = parseRawPrice(ogPrice.content);
        if (p > 0) price = p;
      }
    }
    const isStrikeOrMrpNode = (el) => {
      if (!el) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') return true;
      if (el.closest && el.closest('s, strike, del, [class*="old-price" i], [class*="oldPrice" i], [class*="mrp" i], [class*="strike" i], [class*="cut-price" i], #old-price')) {
        return true;
      }
      const cls = String(el.className || '');
      if (/(?:old-?price|mrp|strike|cut-?price|was-?price)/i.test(cls)) return true;
      const txtVal = (el.innerText || el.textContent || '').trim();
      if (/^(?:m\.?r\.?p\.?|was)\s*[:\-]?/i.test(txtVal)) return true;
      return false;
    };

    const OFFER_CASHBACK_REGEX = /\b(?:cashback|instant\s*discount|instant\s*savings|bank\s*offer|emi|no\s*cost|save\s*extra|extra\s*off|save\s*₹|save\s*rs|off\b|discount|instant|voucher|coupon|coin|coins|points|exchange\s*bonus|exchange|up\s*to.*off|per\s*month|\/?mo\b)\b/i;
    const STRICT_ANCESTOR_OFFER_REGEX = /\b(?:cashback|instant\s*discount|instant\s*savings|bank\s*offer|no\s*cost\s*emi|save\s*extra|extra\s*off|voucher|coupon|exchange\s*bonus|per\s*month|\/?mo\b)\b/i;
    const HERO_PRICE_NODE_SEL = '#pdp-product-price, [data-testid="new-price"], [data-testid="price"], .new-price .amount, .pdp-price-info .amount, .cp-price .amount, .cp-price, .new-price, .pdp-price-info, [class*="pdp-price" i], [class*="selling-price" i]';
    const STRICT_OFFER_CLASS_RE = /(?:offer|emi|bank|cashback|coupon|voucher|promo|reward|banner|sticky)/i;
    const isOfferOrCashbackNode = (el) => {
      if (!el) return false;
      // Never let outer page/sticky/offer container classes reject explicit hero selling-price IDs
      const isExplicitHeroId = Boolean(
        el.id === 'pdp-product-price' ||
        (typeof el.matches === 'function' && el.matches('#pdp-product-price, [data-testid="new-price"]')) ||
        (typeof el.closest === 'function' && el.closest('#pdp-product-price, [data-testid="new-price"]'))
      );
      if (isExplicitHeroId) return false;
      const cls = String(el.className || '');
      const isHeroPrice = Boolean(
        (typeof el.matches === 'function' && el.matches(HERO_PRICE_NODE_SEL)) ||
        (typeof el.closest === 'function' && el.closest(HERO_PRICE_NODE_SEL)) ||
        /(?:^|\s)(?:new-price|pdp-price-info|cp-price)(?:\s|$)/i.test(String(el.parentElement?.className || ''))
      );
      if (STRICT_OFFER_CLASS_RE.test(cls)) return true;
      if (!isHeroPrice && /(?:save|savings|discount)/i.test(cls)) return true;
      if (el.closest && el.closest('[class*="offer" i], [class*="cashback" i], [class*="emi" i], [class*="bank" i], [class*="coupon" i], [class*="voucher" i], [class*="reward" i], [class*="banner" i], [class*="sticky" i], [class*="promo" i]')) {
        return true;
      }
      if (!isHeroPrice && el.closest && el.closest('[class*="savings" i]')) {
        return true;
      }
      const ownText = (el.innerText || el.textContent || '').trim();
      if (OFFER_CASHBACK_REGEX.test(ownText)) return true;
      // Check up to 2 ancestor levels for explicit offer/cashback/EMI wrappers without false-rejecting hero buybox prices next to MRP % off
      let anc = el.parentElement;
      for (let depth = 0; depth < 2 && anc; depth++) {
        const ancCls = String(anc.className || '');
        if (STRICT_OFFER_CLASS_RE.test(ancCls)) return true;
        if (!isHeroPrice && /(?:savings)/i.test(ancCls)) return true;
        if (!isHeroPrice) {
          const ancText = (anc.innerText || anc.textContent || '').trim();
          const looksLikeMainBuybox = /\b(?:m\.?r\.?p\.?|incl\.?\s*of\s*all\s*taxes|inclusive\s*of\s*all\s*taxes)\b/i.test(ancText);
          if (!looksLikeMainBuybox && ancText && ancText.length <= 240 && STRICT_ANCESTOR_OFFER_REGEX.test(ancText)) return true;
        }
        anc = anc.parentElement;
      }
      return false;
    };

    const isOffCardContainer = (el) => {
      if (!el || typeof el.closest !== 'function') return false;
      return Boolean(el.closest(
        'header, footer, nav, aside, ' +
        '[class*="related" i], [id*="related" i], ' +
        '[class*="upsell" i], [id*="upsell" i], ' +
        '[class*="cross-sell" i], [class*="crosssell" i], ' +
        '[class*="recommend" i], [id*="recommend" i], ' +
        '[class*="carousel" i], .owl-carousel, .swiper, .slick-slider, .splide, ' +
        '[class*="similar" i], [class*="you-may-like" i], [class*="also-bought" i], [class*="recently-viewed" i], ' +
        '[class*="mini-cart" i], [class*="cart-drawer" i], [id*="cart-drawer" i], .cart-items, ' +
        '.product-grid, .collection-grid, .products-grid'
      ));
    };

    const MAIN_PRICE_CONTAINER_SEL = '#pdp-product-price, .pdp-price-info, .cp-price, .product-price, .price-group, .product-price-group, .price__container, .price--on-sale, [class*="pdp-price" i], [class*="price-box" i], [class*="price-wrapper" i]';
    const isPairedInMainPriceContainer = (el) => {
      if (!el || typeof el.closest !== 'function') return false;
      return Boolean(el.closest(MAIN_PRICE_CONTAINER_SEL));
    };

    // 3a-ii. Next.js __NEXT_DATA__ hydration fallback (used on modern Croma / retail SPAs)
    if (!price || !mrp) {
      try {
        const nextScript = document.querySelector('script#__NEXT_DATA__');
        if (nextScript && (nextScript.textContent || nextScript.innerText)) {
          const rawNext = nextScript.textContent || nextScript.innerText;
          if (!price) {
            const pm = rawNext.match(/"(?:sellingPrice|offerPrice|price|formattedValue)"\s*:\s*(?:\{[^}]*"value"\s*:\s*)?(\d{3,7})(?:\.\d+)?/);
            if (pm) {
              const np = parseInt(pm[1], 10);
              if (np > 0) price = np;
            }
          }
          if (!mrp) {
            const mm = rawNext.match(/"mrp"\s*:\s*(?:\{[^}]*"value"\s*:\s*)?(\d{3,7})(?:\.\d+)?/);
            if (mm) {
              const nm = parseInt(mm[1], 10);
              if (nm > 0 && (!price || nm >= price)) {
                mrp = nm;
                mrpFromStructured = true;
              }
            }
          }
        }
      } catch (e) {}
    }

    // Extract explicit MRP first (including Croma old-price & computed line-through) so we can sanity-check selling-price candidates
    if (!mrp) {
      const mrpSelectors = ['#old-price', '.old-price .amount', '.old-price', '[class*="old-price" i]', '[class*="oldPrice" i]', '[class*="mrp" i]', 'del', 's', 'strike'];
      for (const sel of mrpSelectors) {
        const nodes = document.querySelectorAll ? Array.from(document.querySelectorAll(sel)) : [];
        const list = nodes.length > 0 ? nodes : (document.querySelector(sel) ? [document.querySelector(sel)] : []);
        for (const el of list) {
          if (!el || isOfferOrCashbackNode(el) || isOffCardContainer(el)) continue;
          const m = parseRawPrice(el.innerText || el.textContent || '');
          const pairedInMain = isPairedInMainPriceContainer(el);
          if (m > 0 && (!price || m >= price)) {
            if (price > 0 && m > price * 3.5 && !pairedInMain) continue;
            mrp = m;
            mrpFromMainPriceBox = pairedInMain;
            break;
          }
        }
        if (mrp > 0) break;
      }
    }
    if (!mrp && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && document.querySelectorAll) {
      try {
        const strikeNodes = document.querySelectorAll('span, div, p');
        for (const el of strikeNodes) {
          if (isOfferOrCashbackNode(el) || isOffCardContainer(el)) continue;
          const style = window.getComputedStyle(el);
          if (style && String(style.textDecorationLine || style.textDecoration || '').includes('line-through')) {
            const m = parseRawPrice(el.innerText || el.textContent || '');
            const pairedInMain = isPairedInMainPriceContainer(el);
            if (m > 0 && (!price || m >= price)) {
              if (price > 0 && m > price * 3.5 && !pairedInMain) continue;
              mrp = m;
              mrpFromMainPriceBox = pairedInMain;
              break;
            }
          }
        }
      } catch (e) {}
    }

    const isHighValueElectronics = /\b(?:iphone|macbook|ipad|laptop|notebook|gaming\s*pc|television|smart\s*tv|oled|qled|refrigerator|washing\s*machine|air\s*conditioner|galaxy\s*s\d+|pixel\s*\d+|oneplus\s*\d+|dslr|mirrorless|playstation|ps5|xbox)\b/i.test(title || '');

    // 3b. Dedicated retailer hero buybox selectors FIRST (Croma, Ajio, Meesho, Nykaa), then generic fallbacks
    if (!price || (mrp > 0 && price < mrp * 0.12) || (isHighValueElectronics && price < 5000)) {
      const fallbackLowPrice = price;
      let resolvedPrice = 0;

      // Priority 1: Explicit Croma / retailer hero buybox selling-price selectors
      const heroPriceSelectors = [
        '#pdp-product-price', '[data-testid="new-price"]', '[data-testid="price"]',
        '.pdp-price-info .amount', '.cp-price .new-price .amount', '.new-price .amount', '.cp-price .amount',
        '.prod-sp', 'span.prod-sp', '.prod-price-section span', '.price-value',
        'span.css-111z9ua', '.post-card__content-price-offer',
        '[itemprop="price"]', '.final-price', '#priceblock_dealprice'
      ];
      for (const sel of heroPriceSelectors) {
        const nodes = document.querySelectorAll ? Array.from(document.querySelectorAll(sel)) : [];
        const list = nodes.length > 0 ? nodes : (document.querySelector(sel) ? [document.querySelector(sel)] : []);
        for (const el of list) {
          if (isStrikeOrMrpNode(el) || isOfferOrCashbackNode(el)) continue;
          const val = (el.getAttribute && el.getAttribute('content')) || el.innerText || el.textContent || '';
          const p = parseRawPrice(val);
          if (p > 0) {
            if (mrp > 0 && p < mrp * 0.12) continue;
            if (isHighValueElectronics && p < 5000) continue;
            resolvedPrice = p;
            break;
          }
        }
        if (resolvedPrice > 0) break;
      }

      // Priority 2: Generic selectors — collect ALL non-offer candidates rather than blindly grabbing first ₹1,000 banner
      if (!resolvedPrice) {
        const genericPriceSelectors = [
          'span.amount', '[data-testid*="price" i]',
          'h4[class*="Price" i]', 'span[class*="Price" i]', 'div[class*="Price" i]',
          '.pdp-price', '.product-price', 'span[class*="price" i]', '.price'
        ];
        const validCandidates = [];
        for (const sel of genericPriceSelectors) {
          const nodes = document.querySelectorAll ? Array.from(document.querySelectorAll(sel)) : [];
          const list = nodes.length > 0 ? nodes : (document.querySelector(sel) ? [document.querySelector(sel)] : []);
          for (const el of list) {
            if (isStrikeOrMrpNode(el) || isOfferOrCashbackNode(el)) continue;
            const val = (el.getAttribute && el.getAttribute('content')) || el.innerText || el.textContent || '';
            const p = parseRawPrice(val);
            if (p <= 0) continue;
            if (mrp > 0 && p < mrp * 0.12) continue;
            if (isHighValueElectronics && p < 5000) continue;
            validCandidates.push(p);
          }
        }
        if (validCandidates.length > 0) {
          // On high-value electronics with multiple non-offer numbers (e.g. accessory/EMI + device price), prefer the plausible device price (<= mrp)
          resolvedPrice = isHighValueElectronics ? Math.max(...validCandidates) : validCandidates[0];
        }
      }

      price = resolvedPrice || fallbackLowPrice;
    }

    // 3c. Universal Currency Regex Fallback (supports ₹, $, €, £, ¥, C$, A$, AED, Rs)
    if (!price) {
      const candidates = document.querySelectorAll('h1, h2, h3, h4, span, div, p');
      const currencyRegex = /(?:₹|rs\.?|inr|\$|£|€|¥|c\$|a\$|aed)\s*[\d.,]+|[\d.,]+\s*(?:€|\$|£|₹|usd|eur|gbp)/i;
      const fallbackNums = [];
      for (const el of candidates) {
        if (isStrikeOrMrpNode(el) || isOfferOrCashbackNode(el)) continue;
        const txt = (el.innerText || el.textContent || '').trim();
        if ((!el.children || el.children.length <= 3) && txt.length <= 32 && currencyRegex.test(txt)) {
          const p = parseRawPrice(txt);
          if (p <= 0) continue;
          if (mrp > 0 && p < mrp * 0.12) continue;
          if (isHighValueElectronics && p < 5000) continue;
          fallbackNums.push(p);
          if (!isHighValueElectronics) break;
        }
      }
      if (fallbackNums.length > 0) {
        price = isHighValueElectronics ? Math.max(...fallbackNums) : fallbackNums[0];
      }
    }

    // Reject stray bloated DOM MRP (> 3.5x selling price) unless from structured data or explicitly paired in main price container
    if (!mrpFromStructured && !mrpFromMainPriceBox && mrp > 0 && price > 0 && mrp > price * 3.5) {
      mrp = 0;
    }

    // 4. Try extracting table specs
    document.querySelectorAll('table tr').forEach(row => {
      const th = row.querySelector('th, td:first-child');
      const td = row.querySelector('td:last-child');
      if (th && td && th !== td) {
        const k = th.innerText.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
        if (k.length > 2 && k.length < 30) {
          specs[k] = td.innerText.trim();
        }
      }
    });

    const storeName = (typeof window !== 'undefined' && window.location?.hostname?.replace(/^www\./i, '')) || 'demo.store';
    const cleanId = Math.abs(title.split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0));

    let seller = null;
    const sellerEl = document.querySelector('[itemprop="seller"], .seller-name, [class*="seller-name" i], [class*="sellerName" i]');
    if (sellerEl && sellerEl.innerText.trim()) {
      seller = sellerEl.innerText.trim();
    }

    let inStock = null;
    const stockEl = document.querySelector('[itemprop="availability"], .in-stock, .out-of-stock, [class*="availability" i], [class*="outOfStock" i]');
    if (stockEl) {
      const stockText = (stockEl.getAttribute('content') || stockEl.innerText || '').toLowerCase();
      if (stockText.includes('outofstock') || stockText.includes('out of stock')) {
        inStock = false;
      } else if (stockText.includes('instock') || stockText.includes('in stock')) {
        inStock = true;
      }
    } else if (price > 0) {
      inStock = true;
    }

    return {
      product_id: `${storeName}_${cleanId}`,
      store: storeName,
      url: window.location.href,
      title: title.slice(0, 150),
      price: price || 0,
      mrp: mrp || price || 0,
      currency: 'INR',
      specs,
      description_bullets: description ? [description.slice(0, 200)] : [],
      reviews: [],
      seller,
      in_stock: inStock,
      captured_at: new Date().toISOString()
    };
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = DefaultAdapter;
}
if (typeof window !== 'undefined') {
  window.DefaultAdapter = DefaultAdapter;
}
