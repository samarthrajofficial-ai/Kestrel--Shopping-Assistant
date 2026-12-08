/**
 * Kestrel Myntra Store Adapter
 * Handles fashion and clothing products on myntra.com
 */

const MyntraAdapter = {
  store: 'myntra.com',

  matches(url) {
    return /myntra\.com/i.test(url);
  },

  isProductPage() {
    return !!document.querySelector('.pdp-title, .pdp-price, .pdp-name');
  },

  isThankYouPage() {
    return /checkout\/orderConfirmation/i.test(window.location.href);
  },

  getSearchKeywords() {
    const params = new URLSearchParams(window.location.search);
    return params.get('q') || params.get('f') || null;
  },

  getInsertionPoint() {
    return document.querySelector('.pdp-price, .pdp-price-info, .pdp-title');
  },

  extractProduct() {
    const nameEl = document.querySelector('.pdp-name, h1.pdp-name, .pdp-product-description-content');
    const brandEl = document.querySelector('.pdp-title, h1.pdp-title, h1.pdp-brand');
    const brandText = brandEl ? (brandEl.innerText || brandEl.textContent || '').trim() : '';
    let nameText = nameEl ? (nameEl.innerText || nameEl.textContent || '').trim() : '';

    // Fallbacks if .pdp-name is absent or collapsed to brand only
    if (!nameText || nameText.toLowerCase() === brandText.toLowerCase()) {
      const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute?.('content') || '';
      const cleanFallback = (ogTitle || document.title || '')
        .replace(/^Buy\s+/i, '')
        .replace(/\s*[-|]\s*Myntra.*$/i, '')
        .replace(/\s+Online\s+at\s+Best\s+Price.*$/i, '')
        .trim();
      if (cleanFallback && cleanFallback.length > brandText.length + 2) {
        nameText = cleanFallback;
      } else {
        // URL slug fallback: /shoes/nike/nike-downshifter-14-mens-road-running-shoe/312345/buy
        const pathParts = (window.location?.pathname || '').split('/').filter(Boolean);
        const slugPart = pathParts.find(p => p.includes('-') && p.length > 8 && !/^\d+$/.test(p));
        if (slugPart) {
          nameText = slugPart.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        }
      }
    }
    const titleText = nameText || brandText || document.title;
    const title = (brandText && titleText && !titleText.toLowerCase().startsWith(brandText.toLowerCase()))
      ? `${brandText} ${titleText}`.trim()
      : titleText;

    let price = 0;
    const priceEl = document.querySelector('.pdp-price strong, .pdp-price');
    if (priceEl && typeof KestrelNormalize !== 'undefined') {
      price = KestrelNormalize.normalizePrice(priceEl.innerText) || 0;
    }

    const mrpEl = document.querySelector('.pdp-mrp');
    const mrp = mrpEl && typeof KestrelNormalize !== 'undefined' ? KestrelNormalize.normalizePrice(mrpEl.innerText) : price;

    const sellerEl = document.querySelector('.supplier-productSupplierName, .pdp-seller, [class*="sellerName" i]');
    const seller = sellerEl && sellerEl.innerText.trim() ? sellerEl.innerText.trim() : null;

    let inStock = null;
    const outOfStockEl = document.querySelector('.pdp-out-of-stock, .size-buttons-out-of-stock, [class*="outOfStock" i]');
    if (outOfStockEl) {
      inStock = false;
    } else if (price > 0) {
      inStock = true;
    }

    return {
      product_id: 'myntra_' + Math.abs(title.split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0)),
      store: 'myntra.com',
      url: window.location.href,
      title,
      category: 'fashion',
      price,
      mrp: mrp || price,
      currency: 'INR',
      specs: { category: 'fashion' },
      description_bullets: [],
      reviews: [],
      seller,
      in_stock: inStock,
      captured_at: new Date().toISOString()
    };
  }
};

if (typeof window !== 'undefined') {
  window.MyntraAdapter = MyntraAdapter;
}
