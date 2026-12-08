/**
 * F-18 & F-19: Smart Coupon & Deal Stacking Engine
 * Computes a simulated estimate across all saving layers:
 * Base Price - Store Promo - Bank/Card Offer - Exchange - Cashback = True Out-of-Pocket Cost
 */

const KNOWN_STORE_COUPONS = {
  'amazon': [
    { code: 'AMZWELCOME10', discountPct: 10, maxDiscount: 1000, minCart: 2000, description: 'Community Tips (Unverified): 10% off up to ₹1,000 on electronics' },
    { code: 'AMZNEW10', discountPct: 10, maxDiscount: 1000, minCart: 2000, description: 'Community Tips (Unverified): 10% off on first order' },
    { code: 'PRIME15', discountPct: 15, maxDiscount: 1500, minCart: 3500, description: 'Community Tips (Unverified): Prime 15% discount' },
    { code: 'FESTIVE500', flatDiscount: 500, minCart: 5000, description: 'Community Tips (Unverified): Flat ₹500 off during festive shopping' },
    { code: 'FLAT500', flatDiscount: 500, minCart: 5000, description: 'Community Tips (Unverified): Flat ₹500 off on ₹5,000+' },
    { code: 'SAVE100', flatDiscount: 100, minCart: 1000, description: 'Community Tips (Unverified): Instant ₹100 cart discount on prepaid orders' }
  ],
  'flipkart': [
    { code: 'FLIPKART500', flatDiscount: 500, minCart: 4999, description: 'Community Tips (Unverified): Flat ₹500 instant discount on electronics and laptops' },
    { code: 'SUPERCOIN100', flatDiscount: 100, minCart: 1500, description: 'Community Tips (Unverified): Instant ₹100 discount using SuperCoins' },
    { code: 'BIGSAVING10', discountPct: 10, maxDiscount: 1500, minCart: 3000, description: 'Community Tips (Unverified): 10% instant bank/store discount' },
    { code: 'FKDEAL10', discountPct: 10, maxDiscount: 750, minCart: 1500, description: 'Community Tips (Unverified): 10% instant discount' },
    { code: 'BIGSAVING', flatDiscount: 1000, minCart: 10000, description: 'Community Tips (Unverified): Flat ₹1,000 discount on cart value' }
  ],
  'croma': [
    { code: 'CRNEWELEC', flatDiscount: 750, minCart: 7000, description: 'Community Tips (Unverified): Flat ₹750 off on appliances and gadgets' },
    { code: 'CROMA500', flatDiscount: 500, minCart: 5000, description: 'Community Tips (Unverified): Instant ₹500 store coupon' }
  ],
  'mdcomputers': [
    { code: 'BUILDPC500', flatDiscount: 500, minCart: 10000, description: 'Community Tips (Unverified): Flat ₹500 off on PC components and rigs' },
    { code: 'MDFREESHIP', flatDiscount: 250, minCart: 5000, description: 'Community Tips (Unverified): Free insured component shipping' }
  ],
  'myntra': [
    { code: 'MYNTRA200', flatDiscount: 200, minCart: 1999, description: 'Community Tips (Unverified): Flat ₹200 off on fashion and lifestyle' },
    { code: 'INSIDER15', discountPct: 15, maxDiscount: 1000, minCart: 2500, description: 'Community Tips (Unverified): 15% off for Myntra Insider members' }
  ],
  'general': [
    { code: 'WELCOME10', discountPct: 10, maxDiscount: 500, minCart: 1000, description: 'Community Tips (Unverified): 10% off on your first order' },
    { code: 'SAVE50', flatDiscount: 50, minCart: 500, description: 'Community Tips (Unverified): Instant ₹50 checkout coupon' },
    { code: 'KESTREL5', discountPct: 5, maxDiscount: 500, minCart: 1000, description: 'Community Tips (Unverified): 5% off' }
  ]
};

const BANK_OFFERS = [
  { bank: 'HDFC', cardType: 'credit', discountPct: 10, flatDiscount: 1500, minCart: 10000 },
  { bank: 'ICICI', cardType: 'credit', discountPct: 10, flatDiscount: 1250, minCart: 7500 },
  { bank: 'SBI', cardType: 'credit', discountPct: 10, flatDiscount: 1000, minCart: 5000 },
  { bank: 'Axis', cardType: 'credit', discountPct: 5, flatDiscount: 750, minCart: 5000 }
];

class DealStackingEngine {
  /**
   * Calculates the stacked true final price.
   */
  static _normalizeCouponMeta(c) {
    if (!c || typeof c !== 'object') return null;
    let discountPct = Number(c.discountPct ?? c.discount_pct ?? c.discount_percentage ?? 0) || 0;
    let flatDiscount = Number(c.flatDiscount ?? c.discount_flat ?? c.flat_discount ?? 0) || 0;
    let maxDiscount = Number(c.maxDiscount ?? c.max_discount ?? 0) || 0;
    let minCart = Number(c.minCart ?? c.min_cart ?? c.min_spend ?? c.minSpend ?? 0) || 0;

    // Parse percentage or flat ₹ amount from live description if structured numeric fields are absent
    if (!discountPct && !flatDiscount && typeof c.description === 'string') {
      const pctMatch = c.description.match(/(\d{1,2})\s*%\s*off/i);
      const flatMatch = c.description.match(/(?:flat|save|rs\.?|₹)\s*₹?\s*([\d,]+)/i);
      const capMatch = c.description.match(/up\s*to\s*(?:rs\.?|₹)\s*([\d,]+)/i);
      if (pctMatch) {
        discountPct = parseInt(pctMatch[1], 10) || 0;
        if (capMatch) maxDiscount = parseInt(capMatch[1].replace(/,/g, ''), 10) || maxDiscount;
      } else if (flatMatch) {
        flatDiscount = parseInt(flatMatch[1].replace(/,/g, ''), 10) || 0;
      }
    }

    return {
      code: String(c.code || '').trim().toUpperCase(),
      discountPct,
      flatDiscount,
      maxDiscount,
      minCart,
      description: c.description || ''
    };
  }

  static calculateStackedPrice({
    basePrice,
    couponCode = null,
    couponMeta = null,
    availableCoupons = null,
    userBank = null,
    exchangeValue = 0,
    cashbackCoins = 0
  }) {
    const cleanBasePrice = Math.max(0, Number(basePrice) || 0);
    let currentTotal = cleanBasePrice;
    let couponDiscount = 0;
    let bankDiscount = 0;

    // Layer 1: Promo Coupon Discount (checks live coupon metadata first, then known store coupons)
    if (couponCode && cleanBasePrice > 0) {
      const codeUpper = couponCode.trim().toUpperCase();
      let matchedCoupon = null;

      if (couponMeta && String(couponMeta.code || '').trim().toUpperCase() === codeUpper) {
        matchedCoupon = DealStackingEngine._normalizeCouponMeta(couponMeta);
      }
      if (!matchedCoupon && Array.isArray(availableCoupons)) {
        const liveFound = availableCoupons.find(c => c && String(c.code || '').trim().toUpperCase() === codeUpper);
        if (liveFound) {
          matchedCoupon = DealStackingEngine._normalizeCouponMeta(liveFound);
        }
      }
      if (!matchedCoupon) {
        for (const storeKey of Object.keys(KNOWN_STORE_COUPONS)) {
          const found = KNOWN_STORE_COUPONS[storeKey].find(c => c.code.toUpperCase() === codeUpper);
          if (found) {
            matchedCoupon = DealStackingEngine._normalizeCouponMeta(found);
            break;
          }
        }
      }

      if (matchedCoupon) {
        if (!matchedCoupon.minCart || cleanBasePrice >= matchedCoupon.minCart) {
          if (matchedCoupon.flatDiscount) {
            couponDiscount = matchedCoupon.flatDiscount;
          } else if (matchedCoupon.discountPct) {
            const rawDisc = Math.round(cleanBasePrice * (matchedCoupon.discountPct / 100));
            couponDiscount = matchedCoupon.maxDiscount ? Math.min(rawDisc, matchedCoupon.maxDiscount) : rawDisc;
          }
        }
      } else {
        // Unknown or fake coupon code: do not invent a discount
        couponDiscount = 0;
      }
      couponDiscount = Math.min(couponDiscount, Math.round(cleanBasePrice * 0.25)); // Cap max coupon to 25%
    }
    currentTotal = Math.max(0, currentTotal - couponDiscount);

    // Layer 2: Bank / Card Instant Discount
    if (userBank && cleanBasePrice > 0) {
      const offer = BANK_OFFERS.find(b => b.bank.toLowerCase() === userBank.toLowerCase());
      if (offer && cleanBasePrice >= offer.minCart) {
        bankDiscount = Math.min(offer.flatDiscount, Math.round(cleanBasePrice * 0.10));
      }
    }
    currentTotal = Math.max(0, currentTotal - bankDiscount);

    // Layer 3: Exchange Value (sanitized against negative or non-numeric values)
    const cleanExchange = Math.max(0, Number(exchangeValue) || 0);
    const exchangeDeduction = Math.min(cleanExchange, currentTotal);
    currentTotal = Math.max(0, currentTotal - exchangeDeduction);

    // Layer 4: Store Coins / Cashback (sanitized against non-numeric values)
    const cleanCashback = Math.max(0, Number(cashbackCoins) || 0);
    const cashbackDeduction = Math.min(cleanCashback, currentTotal);
    currentTotal = Math.max(0, currentTotal - cashbackDeduction);

    const totalSavings = couponDiscount + bankDiscount + exchangeDeduction + cashbackDeduction;

    return {
      basePrice: cleanBasePrice,
      couponDiscount,
      bankDiscount,
      exchangeDeduction,
      cashbackDeduction,
      totalSavings,
      finalPrice: Math.max(0, currentTotal),
      savingsPercentage: cleanBasePrice > 0 ? Math.round((totalSavings / cleanBasePrice) * 100) : 0
    };
  }

  /**
   * F-19 Auto-apply engine: tests locally configured simulated coupons only.
   * Live coupon data must come from the backend provider endpoint.
   */

  static testAvailableCoupons(storeName, cartValue, liveCoupons = null) {
    const clean = (storeName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const key = clean.includes('amazon') ? 'amazon'
      : clean.includes('flipkart') ? 'flipkart'
      : clean.includes('croma') ? 'croma'
      : clean.includes('mdcomputers') ? 'mdcomputers' : clean;

    const pool = (liveCoupons && liveCoupons.length > 0)
      ? liveCoupons
      : (KNOWN_STORE_COUPONS[key] || []);
    let bestCoupon = null;
    let maxSaving = 0;

    for (const c of pool) {
      const minCart = c.min_spend || c.min_cart || c.minCart || 0;
      if (cartValue >= minCart) {
        let saving = 0;
        const discountPct = c.discount_pct || c.discount_percentage || c.discountPct;
        const maxDiscount = c.max_discount || c.maxDiscount || 99999;
        const flatDiscount = c.discount_flat || c.flatDiscount;

        if (discountPct) {
          saving = Math.min(maxDiscount, Math.round(cartValue * (discountPct / 100)));
        } else if (flatDiscount) {
          saving = flatDiscount;
        }
        if (saving > maxSaving) {
          maxSaving = saving;
          bestCoupon = c;
        }
      }
    }

    return {
      testedCount: pool.length,
      bestCoupon: bestCoupon ? (bestCoupon.code || bestCoupon) : null,
      maxSaving: maxSaving,
      appliedFinalPrice: Math.max(0, cartValue - maxSaving),
      data_status: liveCoupons && liveCoupons.length > 0 ? 'live' : 'simulated'
    };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { DealStackingEngine, BANK_OFFERS, KNOWN_STORE_COUPONS };
}
if (typeof window !== 'undefined') {
  window.DealStackingEngine = DealStackingEngine;
}
