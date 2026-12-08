/**
 * Kestrel Amazon Store Adapter
 * Extracts product details, specs, reviews, page search context, and purchase confirmation.
 */

const AmazonAdapter = {
  get store() {
    return (typeof window !== 'undefined' && window.location?.hostname.replace(/^www\./i, '')) || 'amazon.com';
  },

  matches(url) {
    return /amazon\.(?:[a-z]{2,3}(?:\.[a-z]{2})?)|test_store_page\.html/i.test(url);
  },

  isProductPage() {
    return !!(
      document.querySelector('#productTitle') ||
      document.querySelector('#titleSection #title, h1#title') ||
      document.querySelector('#dp') ||
      document.querySelector('#add-to-cart-button, #buy-now-button') ||
      /\/dp\/[A-Z0-9]{10}/i.test(window.location.pathname)
    );
  },

  isThankYouPage() {
    return (
      /\/gp\/buy\/thankyou/i.test(window.location.href) ||
      document.querySelector('.thank-you-message') !== null ||
      document.querySelector('#order-summary-box') !== null ||
      /order placed/i.test(document.body.innerText.slice(0, 1000))
    );
  },

  getSearchKeywords() {
    const params = new URLSearchParams(window.location.search);
    return params.get('k') || params.get('keywords') || params.get('field-keywords') || null;
  },

  getInsertionPoint() {
    return (
      document.querySelector('#corePriceDisplay_desktop_feature_div') ||
      document.querySelector('#apex_desktop') ||
      document.querySelector('#price') ||
      document.querySelector('#titleSection') ||
      document.querySelector('#productTitle')
    );
  },

  extractProduct() {
    const titleEl = document.querySelector('#productTitle') || document.querySelector('#titleSection #title, h1#title');
    const title = titleEl
      ? ((titleEl.innerText || '').trim() || (titleEl.textContent || '').trim())
      : (document.title || '').trim();

    // Price extraction
    let price = null;
    let mrp = null;

    const isVisibleNode = (el) => {
      if (!el) return false;
      if (el.classList && (el.classList.contains('aok-hidden') || el.classList.contains('a-hidden'))) return false;
      if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && el.nodeType === 1) {
        try {
          const cs = window.getComputedStyle(el);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
        } catch (e) {}
      }
      return true;
    };

    // Filter out per-unit prices (e.g. "₹12,99,900.00 /100 g", "/kg", "/ml", "/count")
    const UNIT_PRICE_RE = /\/(?:\s*\d+\s*)?(?:g|gm|gms|grams?|kg|ml|l|ltr|litre|liter|count|unit|pc|pcs|piece|each|pack|tablet|capsule|oz|lb)\b|\bper\s+(?:100\s*g|kg|g|ml|l|unit|count)\b/i;
    const isUnitPriceNode = (el) => {
      if (!el) return true;
      const ownText = (el.innerText || el.textContent || '').trim();
      const parentText = (el.parentElement && (el.parentElement.innerText || el.parentElement.textContent) || '').trim();
      const grandText = (el.parentElement && el.parentElement.parentElement && (el.parentElement.parentElement.innerText || el.parentElement.parentElement.textContent) || '').trim();
      if (UNIT_PRICE_RE.test(ownText) || UNIT_PRICE_RE.test(parentText)) return true;
      if (el.closest && el.closest('.pricePerUnit, [class*="pricePerUnit" i], [class*="unitPrice" i], .a-size-mini')) {
        if (UNIT_PRICE_RE.test(grandText) || UNIT_PRICE_RE.test(parentText)) return true;
      }
      return false;
    };

    const EXCLUDED_PRICE_CONTAINERS = '.promoPriceBlockMessage, #couponText, [id*="coupon" i], [class*="coupon" i], [id*="exchange" i], [id*="subscribe" i], .a-carousel-card, [id*="sims-"], [id*="carousel"], [data-component-type="s-search-result"], #sp_detail, #similarities_feature_div';
    const isExcludedPriceNode = (el) => Boolean(el && typeof el.closest === 'function' && el.closest(EXCLUDED_PRICE_CONTAINERS));
    const isMrpOrUnitPriceNode = (el) => {
      if (!el) return true;
      if (typeof el.closest === 'function' && el.closest('.basisPrice, .a-text-price, .pricePerUnit, [class*="pricePerUnit" i], [class*="unitPrice" i]')) {
        return true;
      }
      const parentText = (el.parentElement && (el.parentElement.innerText || el.parentElement.textContent) || '').trim();
      if (/\bm\.?\s*r\.?\s*p\.?\s*[:₹]/i.test(parentText)) return true;
      return isUnitPriceNode(el);
    };

    const noBuyBoxEl = document.querySelector('#buybox-see-all-buying-choices, #buybox-see-all-buying-choices-announce, #outOfStock');
    const activeBuyBoxPriceSelector =
      '#corePriceDisplay_desktop_feature_div .a-price-whole, ' +
      '#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price) .a-offscreen, ' +
      '#corePrice_feature_div .a-price-whole, ' +
      '#corePrice_feature_div .a-price:not(.a-text-price) .a-offscreen, ' +
      '#apex_desktop .priceToPay .a-price-whole, ' +
      '#apex_desktop .priceToPay .a-offscreen, ' +
      '#apex_desktop .a-price:not(.a-text-price) .a-offscreen, ' +
      '#apex_offerDisplay_desktop .a-price:not(.a-text-price) .a-offscreen, ' +
      '#newAccordionRow_0 .a-price-whole, ' +
      '#newAccordionRow_0 .a-price:not(.a-text-price) .a-offscreen, ' +
      '#buyBoxAccordion .a-price-whole, ' +
      '#buyBoxAccordion .a-price:not(.a-text-price) .a-offscreen, ' +
      '#priceblock_ourprice, #priceblock_dealprice';
    const activeBuyBoxCta = document.querySelector('#add-to-cart-button, #buy-now-button');
    const hasActiveBuyBox = Boolean(
      document.querySelector(activeBuyBoxPriceSelector) ||
      (activeBuyBoxCta && isVisibleNode(activeBuyBoxCta))
    );
    const hasNoBuyBoxOffer = Boolean(noBuyBoxEl && isVisibleNode(noBuyBoxEl) && !hasActiveBuyBox);

    if (!hasNoBuyBoxOffer) {
      const primaryWholeSelector =
        '#corePriceDisplay_desktop_feature_div .priceToPay .a-price-whole, ' +
        '#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price) .a-price-whole, ' +
        '#corePrice_feature_div .a-price:not(.a-text-price) .a-price-whole, ' +
        '#apex_desktop .priceToPay .a-price-whole, ' +
        '#apex_desktop .a-price:not(.a-text-price) .a-price-whole, ' +
        '#apex_offerDisplay_desktop .a-price:not(.a-text-price) .a-price-whole, ' +
        '#newAccordionRow_0 .a-price:not(.a-text-price) .a-price-whole, ' +
        '#buyBoxAccordion .a-price:not(.a-text-price) .a-price-whole, ' +
        '#buybox .a-price:not(.a-text-price) .a-price-whole, ' +
        '#priceblock_ourprice, #priceblock_dealprice, .priceToPay, #corePrice_desktop';
      const primaryOffscreenSelector =
        '#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen, ' +
        '#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price) .a-offscreen, ' +
        '#corePrice_feature_div .a-price:not(.a-text-price) .a-offscreen, ' +
        '#apex_desktop .priceToPay .a-offscreen, ' +
        '#apex_desktop .a-price:not(.a-text-price) .a-offscreen, ' +
        '#apex_offerDisplay_desktop .a-price:not(.a-text-price) .a-offscreen, ' +
        '#newAccordionRow_0 .a-price:not(.a-text-price) .a-offscreen, ' +
        '#buyBoxAccordion .a-price:not(.a-text-price) .a-offscreen, ' +
        '#buybox .a-price:not(.a-text-price) .a-offscreen';

      const queryNodes = (sel) => {
        const all = document.querySelectorAll ? Array.from(document.querySelectorAll(sel)) : [];
        return all.length > 0 ? all : (document.querySelector(sel) ? [document.querySelector(sel)] : []);
      };

      const scanPriceNodes = (nodes) => {
        let best = null;
        let low = null;
        for (const el of nodes) {
          if (!el || isExcludedPriceNode(el) || isMrpOrUnitPriceNode(el)) continue;
          const rawTxt = (el.innerText || '').trim() || (el.textContent || '').trim();
          const p = KestrelNormalize.normalizePrice(rawTxt);
          if (p && p >= 50) {
            best = p;
            break;
          } else if (p && p > 0 && !low) {
            low = p;
          }
        }
        return { best, low };
      };

      let lowFallback = null;
      const wholeHit = scanPriceNodes(queryNodes(primaryWholeSelector));
      if (wholeHit.best) {
        price = wholeHit.best;
      } else {
        if (wholeHit.low) lowFallback = wholeHit.low;
        const offscreenHit = scanPriceNodes(queryNodes(primaryOffscreenSelector));
        if (offscreenHit.best) {
          price = offscreenHit.best;
        } else {
          if (offscreenHit.low && !lowFallback) lowFallback = offscreenHit.low;
          const genericWholeHit = scanPriceNodes(queryNodes('.a-price .a-price-whole'));
          if (genericWholeHit.best) {
            price = genericWholeHit.best;
          } else {
            if (genericWholeHit.low && !lowFallback) lowFallback = genericWholeHit.low;
            const genericOffscreenHit = scanPriceNodes(queryNodes('.a-price:not(.a-text-price) .a-offscreen'));
            if (genericOffscreenHit.best) {
              price = genericOffscreenHit.best;
            } else if (genericOffscreenHit.low && !lowFallback) {
              lowFallback = genericOffscreenHit.low;
            }
          }
          if (!price && lowFallback) {
            price = lowFallback;
          }
        }
      }
    }

    let mrpCandidates = Array.from(document.querySelectorAll(
      '#corePriceDisplay_desktop_feature_div .basisPrice .a-text-price .a-offscreen, ' +
      '#apex_desktop .basisPrice .a-text-price .a-offscreen, ' +
      '.basisPrice .a-text-price .a-offscreen, ' +
      '.basisPrice .a-offscreen, ' +
      '#corePriceDisplay_desktop_feature_div .a-text-price .a-offscreen, ' +
      '.a-text-price .a-offscreen'
    ));
    if (mrpCandidates.length === 0) {
      const singleMrp = document.querySelector('.a-text-price .a-offscreen, .basisPrice .a-offscreen');
      if (singleMrp) mrpCandidates = [singleMrp];
    }
    for (const cand of mrpCandidates) {
      if (isUnitPriceNode(cand)) continue;
      const parsedMrp = KestrelNormalize.normalizePrice(cand.innerText || cand.textContent);
      if (parsedMrp && parsedMrp > 0) {
        // Sanity check: ignore absurd >20x unit-price artifacts if current price is known
        if (price && price > 0 && parsedMrp > price * 20) continue;
        mrp = parsedMrp;
        break;
      }
    }

    // Product ID (ASIN)
    let asin = null;
    const asinMatch = window.location.pathname.match(/\/dp\/([A-Z0-9]{10})/i) ||
                      window.location.pathname.match(/\/product\/([A-Z0-9]{10})/i);
    if (asinMatch) {
      asin = asinMatch[1];
    } else {
      const asinInput = document.querySelector('#ASIN') || document.querySelector('input[name="ASIN"]');
      if (asinInput) asin = asinInput.value;
    }

    // Specifications (Tech spec table + Product Overview table)
    const specs = {};
    const techSpecRows = document.querySelectorAll(
      '#productDetails_techSpec_section_1 tr, #productDetails_detailBullets_sections1 tr, #prodDetails tr, .techSpecRow, #productOverview_feature_div tr'
    );
    techSpecRows.forEach(row => {
      const th = row.querySelector('th, td.label, td:first-child');
      const td = row.querySelector('td.value, td:last-child');
      if (th && td && th !== td) {
        const key = th.innerText.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
        const val = td.innerText.trim().replace(/\s+/g, ' ');
        if (key && val && key.length < 40 && val.length < 250) {
          specs[key] = val;
        }
      }
    });

    // Description bullets
    const bullets = [];
    document.querySelectorAll('#feature-bullets li span.a-list-item, #productFactsDesktopExpander li').forEach(el => {
      const t = el.innerText.trim().replace(/\s+/g, ' ');
      if (t && t.length > 4) bullets.push(t);
    });

    // Reviews & Customer Insights
    const reviews = [];
    const insightSelectors = [
      '#cr-product-insights',
      '.cr-insights-widget',
      '[data-hook="cr-insights-widget"]',
      '#product-summary',
      '[data-hook="product-summary"]',
      '.cr-summarization-attributes',
      '#cm-cr-dp-review-list .cr-insights'
    ];
    for (const sel of insightSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        const text = el.innerText.trim();
        if (text && text.length > 20) {
          reviews.push({
            rating: 4.5,
            text: `[Customer Insight Summary] ${text.replace(/\s+/g, ' ').slice(0, 500)}`
          });
          break;
        }
      }
    }

    const seenReviewTexts = new Set(reviews.map(item => (item.text || '').toLowerCase().slice(0, 120)));
    const pushUniqueReview = (ratingVal, rawText) => {
      const cleanText = String(rawText || '').replace(/\s+/g, ' ').trim();
      if (!cleanText || cleanText.length < 12) return;
      const key = cleanText.toLowerCase().slice(0, 120);
      if (seenReviewTexts.has(key)) return;
      seenReviewTexts.add(key);
      reviews.push({
        rating: (typeof ratingVal === 'number' && !isNaN(ratingVal) && ratingVal > 0 && ratingVal <= 5) ? ratingVal : 4.5,
        text: cleanText.slice(0, 600)
      });
    };

    const reviewCardNodes = document.querySelectorAll(
      '[data-hook="review"], li[data-hook="review"], #cm-cr-dp-review-list .review, #customerReviews .review'
    );
    const bodySelectors = [
      '[data-hook="review-body"] span',
      '[data-hook="review-body"]',
      '[data-hook="review-collapsed"] span',
      '[data-hook="review-collapsed"]',
      '.review-text-content span',
      '.review-text-content',
      '.cr-original-review-content',
      '.a-expander-partial-collapse-content',
      '.a-expander-content',
      '.review-text',
      '.reviewText',
      '.review-data .a-row:not([class*="helpful"])'
    ];
    const cleanReviewBoilerplate = (raw) => {
      return String(raw || '')
        .replace(/\b[0-5](?:\.\d)?\s*out\s+of\s+5\s*stars?\b/gi, ' ')
        .replace(/\b(?:Verified\s+Purchase|Reviewed\s+in\s+[A-Za-z\s]+\s+on\s+\d{1,2}\s+[A-Za-z]+\s+\d{4}|\d+\s+people?\s+found\s+this\s+helpful|One\s+person\s+found\s+this\s+helpful|Helpful|Report|Read\s+more|Read\s+less)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    };
    reviewCardNodes.forEach(r => {
      let bodyText = '';
      for (const bSel of bodySelectors) {
        const bEl = r.querySelector(bSel);
        if (bEl) {
          const rawB = (bEl.innerText || '').trim() || (bEl.textContent || '').trim();
          const candidate = cleanReviewBoilerplate(rawB);
          if (candidate && candidate.length >= 15) {
            bodyText = candidate;
            break;
          }
        }
      }
      if (!bodyText) {
        const rawR = (r.innerText || '').trim() || (r.textContent || '').trim();
        const wholeCard = cleanReviewBoilerplate(rawR);
        if (wholeCard && wholeCard.length >= 15) {
          bodyText = wholeCard;
        }
      }
      if (!bodyText) return;
      const starEl = r.querySelector('[data-hook="review-star-rating"], [data-hook="cmps-review-star-rating"], .review-rating, .a-icon-alt');
      const starRaw = starEl ? (starEl.innerText || starEl.textContent || '') : '';
      const starMatch = starRaw.match(/([0-5](?:\.\d)?)/);
      const parsedStar = starMatch ? parseFloat(starMatch[1]) : 5;
      pushUniqueReview(parsedStar, bodyText);
    });

    // Fallback direct reviewText nodes if card wrapper differed
    if (reviews.length < 2) {
      document.querySelectorAll('#cm-cr-dp-review-list .reviewText, #customerReviews .reviewText').forEach(el => {
        pushUniqueReview(4.5, el.innerText || el.textContent || '');
      });
    }

    // Distinct customer summarization attributes / insights bullets
    document.querySelectorAll('#cr-dp-summarization-attributes [data-hook="cr-summarization-attribute"], #cr-dp-summarization-attributes .a-size-base').forEach(el => {
      const attrText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (attrText && attrText.length >= 12) {
        pushUniqueReview(4.5, `[Customer Highlight] ${attrText}`);
      }
    });

    if (reviews.length === 0) {
      const reviewSummaryEl = document.querySelector('#acrCustomerReviewText, [data-hook="total-review-count"]');
      const starEl = document.querySelector('#acrPopover, [data-hook="rating-out-of-text"]');
      if (reviewSummaryEl && starEl) {
        reviews.push({
          rating: parseFloat(starEl.innerText) || 4.0,
          text: `Community Rating: ${starEl.innerText.trim()} based on ${reviewSummaryEl.innerText.trim()}`
        });
      }
    }

    const oosNodes = document.querySelectorAll
      ? Array.from(document.querySelectorAll('#outOfStock, #availability_feature_div, #availability, .a-alert-error, ._16vGfQ, .Nx9bqj'))
      : [document.querySelector('.a-alert-error, ._16vGfQ, #availability, .Nx9bqj')].filter(Boolean);
    const isOutOfStock = oosNodes.some(el => isVisibleNode(el) && /out of stock|currently unavailable|sold out/i.test((el.innerText || el.textContent || '')));
    const inStock = !isOutOfStock;

    // Structured Rating & Review Count extraction
    let rating = null;
    let reviewCount = null;
    const ratingSourceEl = document.querySelector(
      '#acrPopover span.a-size-base.a-color-base, #acrPopover .a-icon-alt, [data-hook="rating-out-of-text"], #averageCustomerReviews .a-icon-alt, #acrPopover'
    );
    if (ratingSourceEl) {
      const rRaw = (ratingSourceEl.getAttribute?.('title') || ratingSourceEl.innerText || ratingSourceEl.textContent || '').trim();
      const rMatch = rRaw.match(/([0-5](?:\.\d{1,2})?)\s*(?:out\s+of\s+5)?/i);
      if (rMatch) {
        const parsedR = parseFloat(rMatch[1]);
        if (!isNaN(parsedR) && parsedR > 0 && parsedR <= 5) rating = parsedR;
      }
    }
    const countSourceEl = document.querySelector('#acrCustomerReviewText, [data-hook="total-review-count"], #averageCustomerReviews #acrCustomerReviewLink');
    if (countSourceEl) {
      const cRaw = (countSourceEl.innerText || countSourceEl.textContent || '').trim();
      const cMatch = cRaw.match(/([\d,]+)/);
      if (cMatch) {
        const parsedC = parseInt(cMatch[1].replace(/,/g, ''), 10);
        if (!isNaN(parsedC) && parsedC > 0) reviewCount = parsedC;
      }
    }

    const sellerEl = document.querySelector('#merchant-info');
    const seller = sellerEl ? sellerEl.innerText.trim() : 'Amazon Seller';

    const pageSearchQuery = this.getSearchKeywords();

    return {
      product_id: asin || ('amz_' + Math.abs(title.split('').reduce((a,b)=>{a=((a<<5)-a)+b.charCodeAt(0);return a&a},0))),
      store: window.location.hostname.includes('.com') ? 'amazon.com' : 'amazon.in',
      url: window.location.href,
      title,
      price: price || 0,
      mrp: mrp || price || 0,
      currency: window.location.hostname.includes('.com') ? 'USD' : 'INR',
      rating,
      review_count: reviewCount,
      specs,
      description_bullets: bullets.slice(0, 12),
      reviews: reviews.slice(0, 20),
      page_search_query: pageSearchQuery,
      seller,
      in_stock: inStock,
      is_out_of_stock: isOutOfStock,
      captured_at: new Date().toISOString()
    };
  },

  extractOrderInfo() {
    let orderId = null;
    let pricePaid = null;
    let productTitle = null;

    const orderIdEl = document.querySelector('.order-date-invoice-item bdi, [data-component="order-id"], .order-id');
    if (orderIdEl) {
      orderId = orderIdEl.innerText.trim();
    } else {
      const match = document.body.innerText.match(/\b\d{3}-\d{7}-\d{7}\b/);
      if (match) orderId = match[0];
    }

    const totalEl = document.querySelector('#subtotals-marketplace-table .grand-total-price, .order-summary-box .grand-total, #order-summary-box .a-color-price, .total-price');
    if (totalEl) {
      pricePaid = typeof KestrelNormalize !== 'undefined' ? KestrelNormalize.normalizePrice(totalEl.innerText) : parseInt(totalEl.innerText.replace(/[^\d]/g, ''), 10);
    }

    const titleEl = document.querySelector('.shipment-item-title, .order-summary-box .product-title, .a-link-normal[href*="/dp/"]');
    if (titleEl) {
      productTitle = titleEl.innerText.trim();
    }

    return {
      orderId: orderId || ('amz_ord_' + Date.now()),
      pricePaid: pricePaid || 0,
      productTitle: productTitle || document.title
    };
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AmazonAdapter;
}
if (typeof window !== 'undefined') {
  window.AmazonAdapter = AmazonAdapter;
}
