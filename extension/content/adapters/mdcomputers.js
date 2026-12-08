/**
 * Kestrel MDComputers Store Adapter
 * Handles PC components and custom gaming rigs from mdcomputers.in
 */

const MDComputersAdapter = {
  store: 'mdcomputers.in',

  matches(url) {
    return /mdcomputers\.in/i.test(url);
  },

  isProductPage() {
    return !!document.querySelector('.product-info, #product-product');
  },

  isThankYouPage() {
    return /checkout\/success/i.test(window.location.href);
  },

  getSearchKeywords() {
    const params = new URLSearchParams(window.location.search);
    return params.get('search') || null;
  },

  getInsertionPoint() {
    return document.querySelector('.price, .price-new, h1.product-title');
  },

  extractProduct() {
    const titleEl = document.querySelector('h1.product-title, h1');
    const title = titleEl ? titleEl.innerText.trim() : document.title;

    let price = 0;
    const priceEl = document.querySelector('.price-new, .price');
    if (priceEl && typeof KestrelNormalize !== 'undefined') {
      price = KestrelNormalize.normalizePrice(priceEl.innerText) || 0;
    }

    const specs = {};
    document.querySelectorAll('#tab-specification tr').forEach(row => {
      const td1 = row.querySelector('td:first-child');
      const td2 = row.querySelector('td:last-child');
      if (td1 && td2 && td1 !== td2) {
        specs[td1.innerText.trim().toLowerCase().replace(/[^a-z0-9]/g, '_')] = td2.innerText.trim();
      }
    });

    const sellerEl = document.querySelector('.manufacturer, [class*="seller" i]');
    const seller = sellerEl && sellerEl.innerText.trim() ? sellerEl.innerText.trim() : null;

    let inStock = null;
    const stockEl = document.querySelector('.out-of-stock, .stock, [class*="stock" i]');
    if (stockEl) {
      inStock = !stockEl.innerText.toLowerCase().includes('out of stock');
    } else if (price > 0) {
      inStock = true;
    }

    return {
      product_id: 'md_' + Math.abs(title.split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0)),
      store: 'mdcomputers.in',
      url: window.location.href,
      title,
      price,
      mrp: price,
      currency: 'INR',
      specs,
      description_bullets: [],
      reviews: [],
      seller,
      in_stock: inStock,
      captured_at: new Date().toISOString()
    };
  }
};

if (typeof window !== 'undefined') {
  window.MDComputersAdapter = MDComputersAdapter;
}
