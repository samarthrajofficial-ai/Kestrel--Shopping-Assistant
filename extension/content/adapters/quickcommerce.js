/**
 * Kestrel Quick Commerce Adapter
 * Handles fast grocery & quick commerce platforms:
 * - Zepto (zeptonow.com, zepto.co.in)
 * - Blinkit (blinkit.com)
 * - Swiggy Instamart (swiggy.com/instamart)
 * - BigBasket (bigbasket.com)
 * - JioMart (jiomart.com)
 */

const QuickCommerceAdapter = {
  get store() {
    const host = (typeof window !== 'undefined' && window.location?.hostname) || '';
    if (host.includes('zepto')) return 'zepto.co.in';
    if (host.includes('blinkit')) return 'blinkit.com';
    if (host.includes('swiggy')) return 'swiggy.com';
    if (host.includes('bigbasket')) return 'bigbasket.com';
    if (host.includes('jiomart')) return 'jiomart.com';
    return 'quickcommerce';
  },

  matches(url) {
    return /zepto(?:now)?\.(?:com|co\.in)|blinkit\.com|swiggy\.com(?:\/instamart)?|bigbasket\.com|jiomart\.com/i.test(url || '');
  },

  isProductPage() {
    const url = (typeof window !== 'undefined' && window.location?.href) || '';
    const path = (typeof window !== 'undefined' && window.location?.pathname) || '';

    // URL path patterns for product detail pages
    if (/\/prn\/|\/pn\/|\/p\/|\/product\/|\/pd\//i.test(path)) return true;
    if (path.includes('/instamart/item/')) return true;

    // Check for modal PDP or active product card overlay
    if (document.querySelector('[data-testid="pdp-product-title"], [data-testid="product-name"], .product-header-name, h1.pdp-title')) {
      return true;
    }

    return false;
  },

  isThankYouPage() {
    const href = (typeof window !== 'undefined' && window.location?.href) || '';
    return (
      /\/order-success|\/order-placed|\/thank-you|\/order-summary|\/checkout\/success/i.test(href) ||
      /order placed|order confirmed|thank you for your order/i.test(document.body?.innerText?.slice(0, 1000) || '')
    );
  },

  getSearchKeywords() {
    const search = (typeof window !== 'undefined' && window.location?.search) || '';
    const params = new URLSearchParams(search);
    return params.get('q') || params.get('query') || params.get('search') || null;
  },

  getInsertionPoint() {
    return (
      document.querySelector('[data-testid="product-price"], [data-testid="pdp-product-price"]') ||
      document.querySelector('.price-box, .product-price-box') ||
      document.querySelector('h1')
    );
  },

  extractProduct() {
    // 1. Title extraction
    const GATE_MODAL_RE = /^(?:select\s+(?:your\s+)?location|detect\s+my\s+location|enter\s+(?:your\s+)?pincode|login|sign\s*in|verify\s+mobile|welcome\s+to)/i;
    const titleEl = document.querySelector(
      '[data-testid="product-name"], [data-testid="pdp-product-title"], .ProductCard__Title, .product-header-name, h1.pdp-title, h1[class*="Description___StyledH"], h1'
    );
    let title = titleEl ? titleEl.innerText.trim() : '';
    if (GATE_MODAL_RE.test(title)) title = '';

    if (!title) {
      title = (typeof document !== 'undefined' && document.title) || '';
      title = title.replace(/^Buy\s+/i, '')
                   .replace(/\s+Online\s+at\s+Best\s+Price.*$/i, '')
                   .replace(/\s*\|\s*(?:Zepto|Blinkit|JioMart|BigBasket|Swiggy).*$/i, '')
                   .trim();
    }

    // 2. Price extraction
    let price = 0;
    const priceSelectors = [
      '[data-testid="product-price"]',
      '[data-testid="pdp-product-price"]',
      '.ProductCard__Price',
      '.product-price-box',
      '.final-price',
      '[data-testid="actual-price"]',
      'span[class*="Price___StyledSpan"]',
      '.price'
    ];

    for (const sel of priceSelectors) {
      const el = document.querySelector(sel);
      if (el && el.innerText) {
        const match = el.innerText.match(/(?:₹|Rs\.?)\s*([\d,]+(?:\.\d+)?)/i) || el.innerText.match(/([\d,]+)/);
        if (match) {
          const parsed = parseFloat(match[1].replace(/,/g, ''));
          if (parsed > 0) {
            price = Math.round(parsed);
            break;
          }
        }
      }
    }

    // JSON-LD or meta fallback
    if (!price) {
      const metaPrice = document.querySelector('meta[property="product:price:amount"], meta[property="og:price:amount"]');
      if (metaPrice && metaPrice.content) {
        const cleanedMeta = String(metaPrice.content).replace(/,/g, '');
        const metaMatch = cleanedMeta.match(/\d+(?:\.\d+)?/);
        if (metaMatch) {
          const parsedMeta = parseFloat(metaMatch[0]);
          if (!isNaN(parsedMeta) && parsedMeta > 0) price = Math.round(parsedMeta);
        }
      }
    }

    // 3. Weight / Unit / Pack Specs
    let unit = '';
    const unitEl = document.querySelector(
      '[data-testid="product-unit"], [data-testid="pdp-unit"], .ProductCard__Unit, .product-weight, [class*="pack-size"]'
    );
    if (unitEl && unitEl.innerText) {
      unit = unitEl.innerText.trim();
    }

    // 4. Image
    const imgEl = document.querySelector(
      '[data-testid="product-image"] img, img.ProductCard__Image, .product-image img, meta[property="og:image"]'
    );
    const imageUrl = imgEl ? (imgEl.src || imgEl.content || '') : '';

    // 5. Brand inference
    let brand = '';
    const brandEl = document.querySelector('[data-testid="brand-name"], .product-brand, meta[property="product:brand"]');
    if (brandEl) {
      brand = brandEl.innerText ? brandEl.innerText.trim() : (brandEl.content || '');
    }
    if (!brand && title) {
      brand = title.split(' ')[0];
    }

    const host = (typeof window !== 'undefined' && window.location?.hostname) || '';
    let storeName = 'quickcommerce';
    if (host.includes('zepto')) storeName = 'zepto.co.in';
    else if (host.includes('blinkit')) storeName = 'blinkit.com';
    else if (host.includes('swiggy')) storeName = 'swiggy.com';
    else if (host.includes('bigbasket')) storeName = 'bigbasket.com';
    else if (host.includes('jiomart')) storeName = 'jiomart.com';

    return {
      product_id: `${storeName}_${title.slice(0, 30).toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
      title: title,
      price: price,
      currency: 'INR',
      store: storeName,
      url: (typeof window !== 'undefined' && window.location?.href) || '',
      brand: brand,
      category: 'grocery',
      image_url: imageUrl,
      specs: unit ? { "Unit/Weight": unit } : {},
      reviews: []
    };
  }
};

if (typeof window !== 'undefined') {
  window.QuickCommerceAdapter = QuickCommerceAdapter;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = QuickCommerceAdapter;
}
