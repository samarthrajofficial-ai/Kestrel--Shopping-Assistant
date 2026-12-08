/**
 * Kestrel Vedant Computers Store Adapter
 * Handles PC builds, GPUs, and motherboards on vedantcomputers.com
 * Strictly scoped to primary PDP detail column (never related-product carousels or gallery).
 */

const VedantAdapter = {
  store: 'vedantcomputers.com',

  matches(url) {
    return /vedantcomputers\.com/i.test(url || '');
  },

  _getPrimaryScope() {
    return (
      document.querySelector('.product-info .product-right, .product-info .right, #product .product-right, .product-details, .product-info, #product, .product-detail') ||
      document
    );
  },

  _isInsideRelatedOrCarousel(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest('.related-products, .product-grid, .owl-carousel, .swiper, .module-products, [class*="related" i], .product-left, .product-image'));
  },

  isProductPage() {
    return !!document.querySelector('.product-info, .product-detail, #product');
  },

  isThankYouPage() {
    return /checkout\/success/i.test((typeof window !== 'undefined' && window.location?.href) || '');
  },

  getSearchKeywords() {
    const params = new URLSearchParams((typeof window !== 'undefined' && window.location?.search) || '');
    return params.get('search') || null;
  },

  getInsertionPoint() {
    const scope = this._getPrimaryScope();
    const selectors = ['.product-price-group', '.price-group', '.product-price-new', '.price-new', '.product-price', '.price', 'h1.product-title', 'h1'];
    for (const sel of selectors) {
      const nodes = scope.querySelectorAll ? Array.from(scope.querySelectorAll(sel)) : [];
      for (const n of nodes) {
        if (!this._isInsideRelatedOrCarousel(n)) return n;
      }
      if (nodes.length === 0 && scope.querySelector) {
        const single = scope.querySelector(sel);
        if (single && !this._isInsideRelatedOrCarousel(single)) return single;
      }
    }
    return document.querySelector('h1.product-title, h1');
  },

  extractProduct() {
    const scope = this._getPrimaryScope();
    const titleEl = (scope.querySelector && scope.querySelector('h1.product-title, h1.page-title, h1')) || document.querySelector('h1.product-title, h1.page-title, h1');
    const title = titleEl ? titleEl.innerText.trim() : (document.title || '');

    const parsePrice = (raw) => {
      if (raw == null || raw === '') return 0;
      if (typeof KestrelNormalize !== 'undefined' && typeof KestrelNormalize.normalizePrice === 'function') {
        return KestrelNormalize.normalizePrice(raw) || 0;
      }
      const cleaned = String(raw).replace(/,/g, '');
      const m = cleaned.match(/\d+(?:\.\d+)?/);
      const num = m ? parseFloat(m[0]) : NaN;
      return !isNaN(num) && num > 0 ? Math.round(num) : 0;
    };

    let price = 0;
    const priceSelectors = ['.product-price-new', '.price-new', '.product-price', '.price-group .price', '.price'];
    for (const sel of priceSelectors) {
      const nodes = scope.querySelectorAll ? Array.from(scope.querySelectorAll(sel)) : [];
      for (const n of nodes) {
        if (this._isInsideRelatedOrCarousel(n)) continue;
        if (n.closest && n.closest('.product-price-old, .price-old, del, s, strike')) continue;
        const p = parsePrice(n.innerText || n.textContent);
        if (p > 0) { price = p; break; }
      }
      if (price > 0) break;
    }

    let mrp = price;
    const mrpSelectors = ['.product-price-old', '.price-old', 'del', 's', 'strike'];
    for (const sel of mrpSelectors) {
      const nodes = scope.querySelectorAll ? Array.from(scope.querySelectorAll(sel)) : [];
      for (const n of nodes) {
        if (this._isInsideRelatedOrCarousel(n)) continue;
        const m = parsePrice(n.innerText || n.textContent);
        if (m > 0) { mrp = m; break; }
      }
      if (mrp > price) break;
    }

    const sellerEl = (scope.querySelector && scope.querySelector('.manufacturer, .seller-info, .product-manufacturer a')) || document.querySelector('.manufacturer, .seller-info');
    const seller = sellerEl && sellerEl.innerText.trim() ? sellerEl.innerText.trim() : null;

    let inStock = null;
    const stockEl = (scope.querySelector && scope.querySelector('.stock, .in-stock, .out-of-stock, .product-stock')) || document.querySelector('.stock, .in-stock, .out-of-stock');
    if (stockEl) {
      inStock = !stockEl.innerText.toLowerCase().includes('out of stock');
    } else if (price > 0) {
      inStock = true;
    }

    return {
      product_id: 'ved_' + Math.abs(title.split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0)),
      store: 'vedantcomputers.com',
      url: (typeof window !== 'undefined' && window.location?.href) || '',
      title,
      price,
      mrp: mrp || price,
      currency: 'INR',
      specs: {},
      description_bullets: [],
      reviews: [],
      seller,
      in_stock: inStock,
      captured_at: new Date().toISOString()
    };
  }
};

if (typeof window !== 'undefined') {
  window.VedantAdapter = VedantAdapter;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = VedantAdapter;
}
