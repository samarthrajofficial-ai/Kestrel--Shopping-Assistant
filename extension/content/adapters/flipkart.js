/**
 * Kestrel Flipkart Store Adapter
 * Extracts product details, comprehensive specifications (camera, battery, processor, display, RAM/ROM),
 * highlights, and customer reviews from modern Flipkart India SPA pages.
 */

const FlipkartAdapter = {
  store: 'flipkart.com',

  matches(url) {
    return /flipkart\.com/i.test(url);
  },

  isProductPage() {
    const path = (typeof window !== 'undefined' && window.location?.pathname) || '';
    const search = (typeof window !== 'undefined' && window.location?.search) || '';
    if (path === '/search' || path.startsWith('/search/') || path.startsWith('/search?')) return false;
    if (/\/p\/(?:itm|[a-zA-Z0-9]+)/i.test(path) || search.includes('pid=')) return true;
    return !!(
      document.querySelector('h1 span.VU-ZEz, h1.VU-ZEz, h1.cPHDOP, h1._6EBuvT, h1._2N6nkn, .B_NuCI') &&
      document.querySelector('.Nx9bqj, div[class*="Nx9bqj"], ._30jeq3, div._25b18c')
    );
  },

  isThankYouPage() {
    const href = (typeof window !== 'undefined' && window.location?.href) || '';
    return (
      /\/checkout/i.test(href) &&
      (/order placed/i.test(document.body?.innerText?.slice(0, 1000) || '') ||
       document.querySelector('._1eI9d0') !== null)
    );
  },

  getSearchKeywords() {
    const search = (typeof window !== 'undefined' && window.location?.search) || '';
    const params = new URLSearchParams(search);
    return params.get('q') || null;
  },

  _isVisibleNode(el) {
    if (!el) return false;
    if (el.offsetParent === null && typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) return false;
    }
    return true;
  },

  _isInsideRecommendationCard(el) {
    if (!el || typeof el.closest !== 'function') return false;
    if (el.closest('[data-id], [class*="similar" i], [class*="recommend" i], [class*="boughtTogether" i], [class*="carousel" i], [data-tracking-id*="similar" i]')) {
      return true;
    }
    const anchor = el.closest('a[href*="/p/itm"]');
    if (anchor) {
      const href = (anchor.getAttribute && anchor.getAttribute('href')) || anchor.href || '';
      const anchorItm = (href.match(/\/p\/(itm[a-z0-9]+)/i) || [])[1]?.toLowerCase() || '';
      const curPath = (typeof window !== 'undefined' && window.location?.pathname) || '';
      const currentItm = (curPath.match(/\/p\/(itm[a-z0-9]+)/i) || [])[1]?.toLowerCase() || '';
      if (!currentItm || !anchorItm || anchorItm !== currentItm) {
        return true;
      }
    }
    return false;
  },

  isReactNativeWebPdp() {
    if (!this.isProductPage() || typeof document === 'undefined') return false;
    const hasLegacyPdpClasses = Boolean(
      document.querySelector('.VU-ZEz, .B_NuCI, .hl05eU, ._30jeq3, .Nx9bqj')
    );
    if (hasLegacyPdpClasses) return false;
    const h1 = document.querySelector('h1');
    const h1Cls = (h1 && typeof h1.className === 'string') ? h1.className : '';
    return /v1zwn|_1psv1ze/i.test(h1Cls) || Boolean(document.querySelector('[class*="v1zwn"], [class*="_1psv1ze"]'));
  },

  getInsertionPoint() {
    const selectors = [
      '.hl05eU',
      '.Nx9bqj.CxhGGd',
      '.Nx9bqj',
      'div[class*="Nx9bqj"]',
      '._30jeq3',
      'div._25b18c',
      'h1 span.VU-ZEz',
      'h1.VU-ZEz',
      '.VU-ZEz',
      '.B_NuCI',
      '._2c2244',
      'h1._6EBuvT',
      'h1.cPHDOP',
      'div[class*="CxhGGd"]',
      'h1',
      '#container main',
      '#container > div'
    ];
    let firstMatch = null;
    for (const sel of selectors) {
      const nodes = document.querySelectorAll ? Array.from(document.querySelectorAll(sel)) : [];
      for (const n of nodes) {
        if (!firstMatch) firstMatch = n;
        if (this._isVisibleNode(n)) return n;
      }
      if (nodes.length === 0) {
        const single = document.querySelector(sel);
        if (single) {
          if (!firstMatch) firstMatch = single;
          if (this._isVisibleNode(single)) return single;
        }
      }
    }
    return firstMatch;
  },

  extractProduct() {
    let title = '';
    let price = null;
    let mrp = null;
    let jsonLdDescription = '';
    let jsonLdRating = null;
    let jsonLdReviewCount = null;
    let jsonLdBrand = '';

    // 1. Check Schema.org JSON-LD (most reliable on modern Flipkart SPA)
    const isProductJsonLd = (node) => {
      if (!node || typeof node !== 'object') return false;
      const t = node['@type'];
      const types = (Array.isArray(t) ? t : (t ? [t] : [])).map(v => String(v).toLowerCase());
      if (types.some(v => ['breadcrumblist', 'website', 'organization', 'itemlist', 'searchaction', 'webpage'].includes(v))) {
        return false;
      }
      return types.includes('product') || Boolean(node.offers);
    };
    const isBreadcrumbString = (str) => {
      const s = (str || '').trim();
      return !s || /^home\s*>/i.test(s) || (s.includes('>') && s.split('>').length >= 2);
    };
    const scripts = document.querySelectorAll ? document.querySelectorAll('script[type="application/ld+json"]') : [];
    for (const s of scripts) {
      try {
        const raw = s.innerText || s.textContent || '';
        if (raw.includes('"price"') || raw.includes('"offers"') || raw.includes('Rs.') || raw.includes('"Product"')) {
          const data = JSON.parse(raw);
          const item = Array.isArray(data)
            ? data.find(isProductJsonLd)
            : (Array.isArray(data['@graph']) ? data['@graph'].find(isProductJsonLd) : (isProductJsonLd(data) ? data : null));
          if (item) {
            if (item.name && !title && !isBreadcrumbString(item.name)) title = item.name;
            if (item.description && !jsonLdDescription) jsonLdDescription = item.description;
            if (item.brand) {
              jsonLdBrand = typeof item.brand === 'string' ? item.brand : (item.brand.name || '');
            }
            if (item.aggregateRating) {
              jsonLdRating = parseFloat(item.aggregateRating.ratingValue) || null;
              jsonLdReviewCount = parseInt(item.aggregateRating.reviewCount || item.aggregateRating.ratingCount, 10) || null;
            }
            if (item.offers) {
              const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
              if (offer && offer.price) {
                const parsed = parseInt(String(offer.price).replace(/[^\d]/g, ''), 10);
                if (parsed > 0) price = parsed;
              }
            }
            if (!price && item.description) {
              const rsMatch = item.description.match(/Rs\.?\s*([\d,]+)/i);
              if (rsMatch) price = parseInt(rsMatch[1].replace(/[^\d]/g, ''), 10);
            }
          }
          if (price && title) break;
        }
      } catch (e) {}
    }

    // 2. DOM Title Fallback
    if (!title) {
      const titleEl = document.querySelector('h1 span.VU-ZEz, h1.VU-ZEz, h1.cPHDOP, h1._6EBuvT, h1._2N6nkn, .B_NuCI, h1');
      title = titleEl ? titleEl.innerText.trim() : (document.title || '');
    }
    title = title.replace(/\s*online\s+at\s+best\s+price\s+.*$/i, '')
                 .replace(/\s*\|\s*flipkart(?:\.com)?\s*$/i, '')
                 .replace(/\s*Price\s+in\s+India.*$/i, '')
                 .replace(/^Buy\s+/i, '')
                 .trim();
    if (!title || /^flipkart(?:\.com)?$/i.test(title)) {
      const pathStr = (typeof window !== 'undefined' && window.location?.pathname) || '';
      const slugM = pathStr.match(/^\/([^/]+)\/p\//i);
      if (slugM && slugM[1]) {
        title = slugM[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();
      }
    }

    // 3. DOM Price Fallback
    let matchedPriceEl = null;
    if (!price) {
      const priceEl = document.querySelector('.Nx9bqj.CxhGGd, .Nx9bqj, div[class*="Nx9bqj"], .CxhGGd, [data-testid*="price" i], ._30jeq3, .hl05eU div:first-child, ._16Jk6d, div._25b18c div');
      if (priceEl) {
        matchedPriceEl = priceEl;
        const rawText = priceEl.innerText || priceEl.textContent || '';
        const rupeeMatch = rawText.match(/₹\s*([\d,]+)/);
        if (rupeeMatch) {
          price = typeof KestrelNormalize !== 'undefined'
            ? KestrelNormalize.normalizePrice(rupeeMatch[1])
            : parseInt(rupeeMatch[1].replace(/[^\d]/g, ''), 10);
        } else {
          price = typeof KestrelNormalize !== 'undefined'
            ? KestrelNormalize.normalizePrice(rawText)
            : parseInt(rawText.replace(/[^\d]/g, ''), 10);
        }
      }
    }

    // 4. Universal text scan fallback for modern Flipkart randomized CSS classes
    if (!price) {
      const rupeeEls = Array.from(document.querySelectorAll('div, span, p')).filter(el => {
        if (this._isInsideRecommendationCard(el)) return false;
        const t = (el.innerText || el.textContent || '').trim();
        return t.startsWith('₹') && t.length <= 18 && /\d/.test(t) && (!el.children || el.children.length <= 2);
      });
      for (const el of rupeeEls) {
        const m = (el.innerText || el.textContent || '').match(/₹\s*([\d,]+)/);
        if (m) {
          const val = parseInt(m[1].replace(/[^\d]/g, ''), 10);
          if (val > 10) { price = val; matchedPriceEl = el; break; }
        }
      }
    }

    const parseFkRupee = (raw) => {
      if (!raw) return 0;
      const m = String(raw).match(/₹\s*([\d,]+)/);
      const target = m ? m[1] : String(raw);
      return typeof KestrelNormalize !== 'undefined'
        ? (KestrelNormalize.normalizePrice(target) || 0)
        : (parseInt(target.replace(/[^\d]/g, ''), 10) || 0);
    };

    const hasLineThroughStyle = (node) => {
      if (!node) return false;
      const tag = (node.tagName || '').toUpperCase();
      if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') return true;
      const inlineStyle = (node.getAttribute && node.getAttribute('style')) || '';
      if (/line-through/i.test(inlineStyle)) return true;
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          let cur = node;
          for (let depth = 0; depth < 3 && cur; depth++) {
            const cs = window.getComputedStyle(cur);
            if (cs && /line-through/i.test(cs.textDecoration || cs.textDecorationLine || '')) return true;
            cur = cur.parentElement;
          }
        } catch (e) {}
      }
      return false;
    };

    const isValidMrpCandidate = (val) => val > 0 && (!price || (val > price && val <= price * 5));
    const mrpTextRe = /(?:₹\s*)?[\d,]{3,9}(?:\.\d{1,2})?/;

    const mrpEl = document.querySelector('div[class*="yRaY8j"], ._3I9_wc, ._2p6HMp');
    if (mrpEl && !this._isInsideRecommendationCard(mrpEl)) {
      const parsed = parseFkRupee(mrpEl.innerText || mrpEl.textContent);
      if (isValidMrpCandidate(parsed)) mrp = parsed;
    }

    // 4b. Uncapped semantic strikethrough scan (handles RNW bare "15,990" without ₹ as well as "₹74,900")
    if ((!mrp || (price && mrp <= price)) && document.querySelectorAll) {
      const semanticStrikes = Array.from(document.querySelectorAll('s, del, strike, [style*="line-through" i]'));
      for (const el of semanticStrikes) {
        if (this._isInsideRecommendationCard(el)) continue;
        const t = (el.innerText || el.textContent || '').trim();
        if (!t || t.length > 28 || !mrpTextRe.test(t)) continue;
        const val = parseFkRupee(t);
        if (isValidMrpCandidate(val)) { mrp = val; break; }
      }
    }

    // 4c. Inspect price-area container & ancestor wrappers for RNW CSS line-through spans/divs
    if ((!mrp || (price && mrp <= price)) && document.querySelectorAll) {
      // If JSON-LD gave us `price` earlier, still locate the visible selling price node for scoped MRP lookup
      if (!matchedPriceEl && price) {
        const priceStr = price.toLocaleString('en-IN');
        const plainStr = String(price);
        matchedPriceEl = Array.from(document.querySelectorAll('div, span, p')).find(el => {
          if (this._isInsideRecommendationCard(el)) return false;
          if (el.children && el.children.length > 2) return false;
          const t = (el.innerText || el.textContent || '').trim();
          return (t.includes(priceStr) || t.includes(plainStr)) && t.length <= 24;
        }) || null;
      }
      const priceScope =
        (matchedPriceEl && (matchedPriceEl.parentElement?.parentElement?.parentElement || matchedPriceEl.parentElement)) ||
        document.querySelector('#container main, #container, main');
      if (priceScope && typeof priceScope.querySelectorAll === 'function') {
        const scopedNodes = Array.from(priceScope.querySelectorAll('s, del, strike, span, div')).filter(el => {
          if (this._isInsideRecommendationCard(el)) return false;
          if (el.children && el.children.length > 3) return false;
          const t = (el.innerText || el.textContent || '').trim();
          return Boolean(t && t.length <= 28 && mrpTextRe.test(t));
        }).slice(0, 150);
        for (const el of scopedNodes) {
          if (!hasLineThroughStyle(el)) continue;
          const val = parseFkRupee(el.innerText || el.textContent);
          if (isValidMrpCandidate(val)) { mrp = val; break; }
        }
      }
    }

    // 4d. Leaf rupee/number text fallback across main page body (handles mocked DOMs and RNW class wrappers)
    if ((!mrp || (price && mrp <= price)) && document.querySelectorAll) {
      const fallbackNodes = Array.from(document.querySelectorAll('s, del, strike, span, div')).filter(el => {
        if (this._isInsideRecommendationCard(el)) return false;
        if (el.children && el.children.length > 3) return false;
        const t = (el.innerText || el.textContent || '').trim();
        return Boolean(t && t.length <= 24 && mrpTextRe.test(t));
      }).slice(0, 200);
      for (const el of fallbackNodes) {
        if (!hasLineThroughStyle(el)) continue;
        const val = parseFkRupee(el.innerText || el.textContent);
        if (isValidMrpCandidate(val)) {
          mrp = val;
          break;
        }
      }
    }

    // 4e. Exact Discount-% Math Fallback around the selling price (catches RNW strikethrough rendered via pseudo-elements/custom borders, e.g. "₹69,999 ₹74,900 ↓7%" or "₹7,589 15,990 ↓53%")
    if ((!mrp || (price && mrp <= price)) && price > 0 && typeof document !== 'undefined' && document.body?.innerText) {
      const mainRawText = document.body.innerText.split(/\b(?:Similar Products|You might be interested in|Frequently Bought Together|Recently Viewed)\b/i)[0] || '';
      const compactText = mainRawText.slice(0, 2500).replace(/\s+/g, ' ');
      const pctPairRe = /(?:₹\s*)?([\d,]{3,9})\s*(?:₹\s*)?(?:↓\s*)?(\d{1,2})\s*%(?:\s*off)?|(?:↓\s*)?(\d{1,2})\s*%(?:\s*off)?\s*(?:₹\s*)?([\d,]{3,9})/gi;
      let pm;
      while ((pm = pctPairRe.exec(compactText)) !== null) {
        const rawNum = pm[1] || pm[4];
        const rawPct = parseInt(pm[2] || pm[3], 10);
        const cand = parseFkRupee(rawNum);
        if (isValidMrpCandidate(cand) && rawPct > 0 && rawPct < 95) {
          const calcPct = ((cand - price) / cand) * 100;
          if (Math.abs(calcPct - rawPct) <= 3.0) {
            mrp = cand;
            break;
          }
        }
      }
    }

    // Product ID (e.g. itmXXXXXXXX)
    const currentPath = (typeof window !== 'undefined' && window.location?.pathname) || '';
    const itmMatch = currentPath.match(/(itm[a-zA-Z0-9]+)/i);
    const productId = itmMatch ? itmMatch[1] : ('fk_' + Math.abs(title.split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0)));

    // 5. Comprehensive Specs Extraction (DOM tables, rows, title parsing, and page text scan)
    const specs = {};

    // 5a. Parse title attributes (e.g. "vivo X300 (256 GB Storage, 12 GB RAM)")
    const ramMatch = title.match(/\b(\d+\s*GB)\s*RAM\b/i);
    if (ramMatch) specs.ram = ramMatch[1];
    const storageMatch = title.match(/\b(\d+\s*(?:GB|TB))\s*(?:Storage|ROM|SSD)?\b/i);
    if (storageMatch) specs.storage = storageMatch[1];
    if (typeof KestrelNormalize !== 'undefined' && typeof KestrelNormalize.parsePackQuantity === 'function') {
      const packQty = KestrelNormalize.parsePackQuantity(title);
      if (packQty && packQty.totalUnits > 1) {
        specs.total_units = `${packQty.totalUnits} units`;
        if (packQty.packs > 1) {
          specs.pack_breakdown = `${packQty.packs} packs (${packQty.totalUnits} total units)`;
        }
      }
    }

    // 5b. Extract from all specification tables and key-value rows on modern Flipkart
    document.querySelectorAll('table tr, ._1sKcOP, ._14cfVK tr, .WJdYP6, .row').forEach(row => {
      if (this._isInsideRecommendationCard(row)) return;
      const keyEl = row.querySelector('td:first-child, ._1hKmbr, .col-3-12, .+fFi1w');
      const valEl = row.querySelector('td:last-child, ._21lJbe, .col-9-12, .Izz52n, ul li');
      if (keyEl && valEl && keyEl !== valEl) {
        const rawKey = (keyEl.innerText || '').trim();
        const rawVal = (valEl.innerText || '').trim().replace(/\s+/g, ' ');
        if (rawKey.length > 1 && rawKey.length < 45 && rawVal.length > 0 && rawVal.length < 250) {
          const key = rawKey.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
          if (key && !specs[key]) {
            specs[key] = rawVal;
          }
        }
      }
    });

    // 5c. Comprehensive Highlights & Feature Bullets Extraction
    const bullets = [];
    const seenBullets = new Set();
    const addBullet = (txt) => {
      const clean = (txt || '').trim().replace(/\s+/g, ' ');
      if (clean.length >= 6 && clean.length <= 260 && !seenBullets.has(clean.toLowerCase())) {
        if (!/^(?:home|electronics|mobiles|cart|login|become a seller|more|view all|read more|report|helpful)/i.test(clean)) {
          seenBullets.add(clean.toLowerCase());
          bullets.push(clean);
        }
      }
    };

    document.querySelectorAll(
      '._21Ahn-, ._3_iOa7 li, .xFVion li, ._2418kt li, .U\\+9u4y li, ._7eSDEz li, div[class*="highlight" i] li, .cPHDOP ul li'
    ).forEach(el => { if (!this._isInsideRecommendationCard(el)) addBullet(el.innerText); });

    // Also scan for Flipkart "Highlights" or "Easy Payment" or "Specifications" list items by heading text
    try {
      const allDivs = document.querySelectorAll('div, span');
      for (const d of allDivs) {
        const t = (d.innerText || '').trim();
        if ((t === 'Highlights' || t === 'Key Features' || t === 'General') && d.parentElement) {
          const listItems = d.parentElement.querySelectorAll('li');
          listItems.forEach(li => addBullet(li.innerText));
        }
      }
    } catch (e) {}

    // 5d. Scan visible page text for key hardware attributes (Camera, Battery, Display, Processor, Warranty)
    try {
      let bodyText = (document.body?.innerText || '').slice(0, 25000);
      const recCutoff = bodyText.search(/\b(?:Similar\s+Products|You\s+might\s+be\s+interested\s+in|Frequently\s+Bought\s+Together|Bought\s+Together|Recently\s+Viewed)\b/i);
      if (recCutoff > 0) {
        bodyText = bodyText.slice(0, recCutoff);
      }
      const lines = bodyText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // Capture standalone highlight lines like "12 GB RAM | 256 GB ROM", "50MP + 50MP + 50MP | 32MP Front Camera", "5400 mAh Battery", "Dimensity 9400 Processor"
        if (/\b(?:\d+\s*GB\s*RAM|\d+\s*MP\b.*Camera|\d{4,5}\s*mAh\b.*Battery|Processor|Display|AMOLED|Snapdragon|Dimensity|Bionic|Exynos|Tensor|Hz|Warranty)\b/i.test(line)) {
          if (line.length >= 8 && line.length <= 160) {
            addBullet(line);
            if (/camera/i.test(line) && !specs.camera) specs.camera = line;
            if (/battery|mah\b/i.test(line) && !specs.battery) specs.battery = line;
            if (/processor|snapdragon|dimensity|bionic|exynos|tensor|intel|ryzen/i.test(line) && !specs.processor) specs.processor = line;
            if (/display|inch|amoled|oled|lcd/i.test(line) && !specs.display) specs.display = line;
            if (/ram\b|rom\b/i.test(line) && !specs.memory) specs.memory = line;
          }
        }
      }
    } catch (e) {}

    if (jsonLdDescription) {
      addBullet(jsonLdDescription.slice(0, 240));
    }

    // 6. Comprehensive Reviews & Rating Summary Extraction
    const reviews = [];
    document.querySelectorAll('._2wzgFH, .EPCmJX, .RcXBOT, div.col._2wzgFH').forEach(r => {
      const text = r.querySelector('.t-ZTKy, .ZmyHeo, .qwjRop, div[class*="review-text" i]');
      const star = r.querySelector('._3LWZlK, .XQDdHH');
      const titleNode = r.querySelector('._2-N8zT, .z9E0IG');
      if (text && text.innerText && text.innerText.trim().length > 5) {
        const head = titleNode ? `${titleNode.innerText.trim()}: ` : '';
        reviews.push({
          rating: star ? parseFloat(star.innerText) || 5 : 5,
          text: `${head}${text.innerText.trim().replace(/READ MORE$/i, '').trim()}`
        });
      }
    });

    // Fallback: if individual review cards aren't in DOM yet, capture aggregate rating & review count from page header or JSON-LD
    if (reviews.length === 0) {
      const ratingEl = document.querySelector('div.XQDdHH, div._3LWZlK, span.Y1HWO0');
      const countEl = document.querySelector('span.Wphh3N, span._2_R_DZ');
      const rVal = ratingEl ? parseFloat(ratingEl.innerText) : jsonLdRating;
      const cText = countEl ? countEl.innerText.trim().replace(/\s+/g, ' ') : (jsonLdReviewCount ? `${jsonLdReviewCount} ratings` : '');
      if (rVal && !isNaN(rVal)) {
        reviews.push({
          rating: rVal,
          text: `[Verified Rating Summary] Rated ${rVal} out of 5 stars on Flipkart ${cText ? `(${cText})` : ''}. Key highlights: ${bullets.slice(0, 4).join('; ')}`
        });
      }
    }

    // Extract page-level search keyword if user clicked from Flipkart search results (?q=...)
    const pageSearchQuery = this.getSearchKeywords();

    // Stock availability & Out of Stock detection
    const isOutOfStock = /out of stock|currently unavailable|sold out|coming soon/i.test(
      document.querySelector('.a-alert-error, ._16vGfQ, #availability, .Nx9bqj, .Z8JjpR')?.innerText || ''
    ) || Boolean(document.querySelector('._16FRp0, ._2M5yK8'));

    const fkRatingEl = document.querySelector('div.XQDdHH, div._3LWZlK, span.Y1HWO0');
    const fkCountEl = document.querySelector('span.Wphh3N, span._2_R_DZ');
    const fkRatingVal = (fkRatingEl && !isNaN(parseFloat(fkRatingEl.innerText))) ? parseFloat(fkRatingEl.innerText) : jsonLdRating;
    let fkReviewCountVal = jsonLdReviewCount;
    if (!fkReviewCountVal && fkCountEl) {
      const mCnt = (fkCountEl.innerText || '').match(/([\d,]+)/);
      if (mCnt) fkReviewCountVal = parseInt(mCnt[1].replace(/,/g, ''), 10) || null;
    }

    return {
      product_id: productId,
      store: 'flipkart.com',
      url: (typeof window !== 'undefined' && window.location?.href) || '',
      title,
      brand: jsonLdBrand || (title ? title.split(/\s+/)[0] : ''),
      price: price || 0,
      mrp: mrp || price || 0,
      currency: 'INR',
      rating: fkRatingVal || null,
      review_count: fkReviewCountVal || null,
      specs,
      description_bullets: bullets.slice(0, 15),
      reviews: reviews.slice(0, 20),
      page_search_query: pageSearchQuery,
      seller: 'Flipkart Verified Seller',
      in_stock: !isOutOfStock,
      is_out_of_stock: isOutOfStock,
      captured_at: new Date().toISOString()
    };
  },

  extractOrderInfo() {
    let orderId = null;
    let pricePaid = null;
    let productTitle = null;

    const orderIdMatch = document.body.innerText.match(/\b(OD\d{16,22})\b/i);
    if (orderIdMatch) {
      orderId = orderIdMatch[1];
    }

    const totalEl = document.querySelector('._1Y97gu, ._2twT5z, ._30jeq3, .total-price');
    if (totalEl) {
      pricePaid = typeof KestrelNormalize !== 'undefined' ? KestrelNormalize.normalizePrice(totalEl.innerText) : parseInt(totalEl.innerText.replace(/[^\d]/g, ''), 10);
    }

    const titleEl = document.querySelector('._2Kn22P, ._2-uGCO, .B_NuCI');
    if (titleEl) {
      productTitle = titleEl.innerText.trim();
    }

    return {
      orderId: orderId || ('fk_ord_' + Date.now()),
      pricePaid: pricePaid || 0,
      productTitle: productTitle || document.title
    };
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = FlipkartAdapter;
}
if (typeof window !== 'undefined') {
  window.FlipkartAdapter = FlipkartAdapter;
}
