/**
 * Kestrel Reliance Digital Store Adapter
 * Handles electronics, smartphones, laptops, and appliances on reliancedigital.in
 * Supports both modern /product/<slug> and legacy /<slug>/p/<id> PDPs.
 */

const RelianceDigitalAdapter = {
  store: 'reliancedigital.in',

  matches(url) {
    return /reliancedigital\.in/i.test(url || '');
  },

  isProductPage() {
    const path = (typeof window !== 'undefined' && window.location?.pathname) || '';
    if (path.includes('/search') || path.startsWith('/search') || path.startsWith('/collection')) return false;
    if (/\/product\/[a-zA-Z0-9_-]+/i.test(path) || /\/p\/(?:[a-zA-Z0-9]+)/i.test(path)) return true;
    return !!(
      document.querySelector('.pdp__title, h1.pdp__title, [data-testid="pdp-title"], h1[class*="product" i], .product-title') ||
      (document.querySelector('.pdp__offerPrice, .pdp__price, [data-testid="pdp-offer-price"], [class*="offerPrice" i], [class*="sellingPrice" i]') && !path.includes('/search'))
    );
  },

  isThankYouPage() {
    const href = (typeof window !== 'undefined' && window.location?.href) || '';
    return (
      /\/checkout\/confirmation|\/order-placed|\/thank-you/i.test(href) ||
      /order placed|order confirmed|thank you for shopping/i.test(document.body?.innerText?.slice(0, 1000) || '')
    );
  },

  getSearchKeywords() {
    const search = (typeof window !== 'undefined' && window.location?.search) || '';
    const params = new URLSearchParams(search);
    return params.get('q') || params.get('search') || null;
  },

  getInsertionPoint() {
    const candidates = [
      '.pdp__offerPrice',
      '.pdp__price',
      '[data-testid="pdp-offer-price"]',
      '[class*="offerPrice" i]',
      '[class*="sellingPrice" i]',
      '[class*="price-container" i]',
      '.pdp__title',
      'h1.pdp__title',
      '[data-testid="pdp-title"]',
      '.pdp__details',
      'h1'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  },

  extractProduct() {
    // 0. Optional JSON-LD product hint
    let jsonLdTitle = '';
    let jsonLdPrice = 0;
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        const raw = s.innerText || s.textContent || '';
        if (!raw.includes('"Product"')) continue;
        const data = JSON.parse(raw);
        const node = Array.isArray(data) ? data.find(x => x && x['@type'] === 'Product') : (data['@type'] === 'Product' ? data : null);
        if (node) {
          if (node.name) jsonLdTitle = String(node.name).trim();
          const offer = Array.isArray(node.offers) ? node.offers[0] : node.offers;
          if (offer && (offer.lowPrice || offer.price)) {
            const rawVal = String(offer.lowPrice || offer.price).replace(/,/g, '');
            const m = rawVal.match(/\d+(?:\.\d+)?/);
            const p = m ? Math.round(parseFloat(m[0])) : 0;
            if (p > 0) jsonLdPrice = p;
          }
          break;
        }
      }
    } catch (e) {}

    // 1. Title extraction with brand & store name cleanup
    const titleEl = document.querySelector('.pdp__title, h1.pdp__title, [data-testid="pdp-title"], h1[class*="product" i], .product-title, h1');
    let title = (titleEl && titleEl.innerText ? titleEl.innerText.trim() : '') || jsonLdTitle;

    const isStoreNameOnly = (t) => {
      const clean = (t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      return !clean || clean === 'reliancedigital' || clean === 'reliance' || clean === 'home';
    };

    if (!title || isStoreNameOnly(title)) {
      title = (typeof document !== 'undefined' && document.title) || '';
      title = title.replace(/^Buy\s+/i, '')
                   .replace(/\s+Online\s+at\s+Best\s+Price\s+in\s+India.*$/i, '')
                   .replace(/\s*-\s*Reliance\s*Digital\s*$/i, '')
                   .replace(/\s*\|\s*Reliance\s*Digital\s*$/i, '')
                   .trim();
    }

    if (!title || isStoreNameOnly(title)) {
      // Fallback: extract title from /product/<slug> OR /<slug>/p/<id>
      const path = (typeof window !== 'undefined' && window.location?.pathname) || '';
      const slugMatch = path.match(/\/product\/([^/?#]+)/i) || path.match(/\/([^/]+)\/p\//i);
      if (slugMatch && slugMatch[1]) {
        title = slugMatch[1]
          .replace(/-[a-z0-9]{6,}$/i, '')
          .replace(/-/g, ' ')
          .replace(/\b\w/g, c => c.toUpperCase())
          .trim();
      }
    }

    const parsePrice = (raw) => {
      if (!raw) return 0;
      const m = String(raw).match(/(?:₹|Rs\.?)\s*([\d,]+)/i);
      const target = m ? m[1] : String(raw);
      return typeof KestrelNormalize !== 'undefined'
        ? (KestrelNormalize.normalizePrice(target) || 0)
        : (parseInt(target.replace(/[^\d]/g, ''), 10) || 0);
    };

    // 2. Selling Price extraction (avoid strike-through MRP)
    let price = jsonLdPrice || 0;
    if (!price) {
      const priceSelectors = [
        '.pdp__offerPrice',
        '.pdp__price',
        '[data-testid="pdp-offer-price"]',
        '[class*="offerPrice" i]',
        '[class*="sellingPrice" i]',
        '[class*="dealPrice" i]',
        '[class*="finalPrice" i]',
        '.TextWeb__Text-sc-1cyx778-0'
      ];
      for (const sel of priceSelectors) {
        const el = document.querySelector(sel);
        if (!el || (el.closest && el.closest('s, del, strike, [class*="mrp" i]'))) continue;
        const parsed = parsePrice(el.innerText || el.textContent);
        if (parsed > 0) { price = parsed; break; }
      }
    }

    // 3. MRP extraction (class-based + text-pattern fallback for "MRP ₹49,990.00")
    let mrp = price;
    const mrpEl = document.querySelector('.pdp__mrp, [data-testid="pdp-mrp"], [class*="mrp" i], del, s, strike');
    if (mrpEl) {
      const parsedMrp = parsePrice(mrpEl.innerText || mrpEl.textContent);
      if (parsedMrp > 0) mrp = parsedMrp;
    }
    if ((!mrp || mrp <= price) && typeof document !== 'undefined' && document.querySelectorAll) {
      const textNodes = Array.from(document.querySelectorAll('span, div, p')).slice(0, 250);
      for (const el of textNodes) {
        const t = (el.innerText || el.textContent || '').trim();
        if (t.length > 80) continue;
        const m = t.match(/\bM\.?R\.?P\.?\s*[:\-]?\s*(?:₹|Rs\.?)\s*([\d,]+(?:\.\d+)?)/i);
        if (m) {
          const parsedTextMrp = parsePrice(m[1]);
          if (parsedTextMrp > 0 && (!price || parsedTextMrp >= price)) {
            mrp = parsedTextMrp;
            break;
          }
        }
      }
    }

    // 4. Product ID (supports /product/<slug>-<id> and /p/<id>)
    const path = (typeof window !== 'undefined' && window.location?.pathname) || '';
    const idMatch = path.match(/\/p\/([a-zA-Z0-9]+)/i) || path.match(/\/product\/[^/?#]*-([a-zA-Z0-9]{5,})(?:\/|$)/i) || path.match(/\/product\/([^/?#]+)/i);
    const productId = idMatch ? ('rd_' + idMatch[1]) : ('rd_' + Math.abs((title || 'prod').split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0)));

    // 5. In-Stock detection
    const isOutOfStock = /out of stock|currently unavailable|sold out/i.test(
      document.querySelector('.pdp__out-of-stock, [class*="outOfStock" i], .button-disabled')?.innerText || ''
    );

    return {
      product_id: productId,
      store: 'reliancedigital.in',
      url: (typeof window !== 'undefined' && window.location?.href) || '',
      title: title || 'Reliance Digital Product',
      category: 'electronics',
      price: price || 0,
      mrp: mrp || price || 0,
      currency: 'INR',
      specs: {},
      description_bullets: [],
      reviews: [],
      seller: 'Reliance Retail Ltd.',
      in_stock: !isOutOfStock,
      is_out_of_stock: isOutOfStock,
      captured_at: new Date().toISOString()
    };
  }
};

if (typeof window !== 'undefined') {
  window.RelianceDigitalAdapter = RelianceDigitalAdapter;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RelianceDigitalAdapter;
}
