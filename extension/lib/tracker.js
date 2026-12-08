/**
 * F-20: Warranty & Return Tracker
 * F-22: Local Spend Tracker
 * Manages post-purchase records, return expiration countdowns, and cross-store spend analytics.
 */

class PurchaseTracker {
  /**
   * Adds or registers a purchase record.
   */
  static createRecord({
    productId,
    title,
    store,
    pricePaid,
    returnDays = 7,
    warrantyDays = 365,
    source = 'EXTERNAL_DETECTION'
  }) {
    const now = new Date();
    const returnUntil = new Date(now.getTime() + returnDays * 24 * 60 * 60 * 1000);
    const warrantyUntil = new Date(now.getTime() + warrantyDays * 24 * 60 * 60 * 1000);

    return {
      purchase_id: 'p_' + Date.now().toString(36),
      product_id: productId,
      title: title || 'Purchased Product',
      store: store,
      price_paid: parseInt(pricePaid, 10) || 0,
      purchased_at: now.toISOString(),
      return_until: returnUntil.toISOString().split('T')[0],
      warranty_until: warrantyUntil.toISOString().split('T')[0],
      source: source
    };
  }

  /**
   * Computes days left for returns and warranties.
   */
  static getStatus(record) {
    const today = new Date().toISOString().split('T')[0];
    const returnDeadline = record.return_until || record.return_deadline;
    const warrantyDeadline = record.warranty_until || record.warranty_expiry;

    const returnDaysLeft = returnDeadline ? Math.ceil((new Date(returnDeadline) - new Date(today)) / (1000 * 60 * 60 * 24)) : -1;
    const warrantyDaysLeft = warrantyDeadline ? Math.ceil((new Date(warrantyDeadline) - new Date(today)) / (1000 * 60 * 60 * 24)) : -1;

    return {
      returnActive: returnDaysLeft >= 0,
      returnDaysLeft: Math.max(0, returnDaysLeft),
      warrantyActive: warrantyDaysLeft >= 0,
      warrantyDaysLeft: Math.max(0, warrantyDaysLeft),
      isUrgentReturn: returnDaysLeft <= 2 && returnDaysLeft >= 0
    };
  }

  /**
   * F-22 Spend Tracker: aggregates expenditure metrics across stores and dates.
   */
  static computeSpendAnalytics(purchases = []) {
    let totalSpend = 0;
    const byStore = {};
    const byMonth = {};

    for (const p of purchases) {
      const price = p.price_paid || 0;
      totalSpend += price;

      const store = p.store || 'Other';
      byStore[store] = (byStore[store] || 0) + price;

      const dateStr = p.purchased_at ? p.purchased_at.slice(0, 7) : 'Unknown';
      byMonth[dateStr] = (byMonth[dateStr] || 0) + price;
    }

    return {
      totalSpend,
      purchaseCount: purchases.length,
      byStore,
      byMonth
    };
  }
}

if (typeof self !== 'undefined') {
  self.PurchaseTracker = PurchaseTracker;
}
if (typeof window !== 'undefined') {
  window.PurchaseTracker = PurchaseTracker;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PurchaseTracker };
}
