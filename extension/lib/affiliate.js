/**
 * F-25: Affiliate Link System & Compliance Disclosures
 * Formats outbound store URLs with approved partner tags and provides required legal disclosures.
 */

const AFFILIATE_TAGS = {
  'amazon.in': 'tag=kestrel-21',
  'amazon.com': 'tag=kestrelus-20',
  'flipkart.com': 'affid=kestrelin',
  'myntra.com': 'utm_source=kestrel&utm_medium=affiliate',
  'croma.com': 'utm_source=kestrel_live_lab_deals',
  'mdcomputers.in': 'tracking=kestrel_live_lab_pc'
};

const STATUTORY_DISCLOSURE = "Kestrel may earn an affiliate commission when you purchase through our links, at no extra cost to you. Rankings are strictly based on goal fit and value, never commission rates.";

class AffiliateEngine {
  /**
   * Transforms an outbound raw store URL into an attributed partner link.
   */
  static transformUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '#';

    try {
      const url = new URL(rawUrl);
      const host = url.hostname.toLowerCase().replace('www.', '');

      for (const [storeDomain, paramString] of Object.entries(AFFILIATE_TAGS)) {
        if (host === storeDomain || host.endsWith('.' + storeDomain)) {
          const pairs = paramString.split('&');
          for (const pair of pairs) {
            const eqIdx = pair.indexOf('=');
            if (eqIdx > 0) {
              const key = pair.slice(0, eqIdx);
              const val = pair.slice(eqIdx + 1);
              url.searchParams.set(key, val);
            }
          }
          return url.toString();
        }
      }

      return rawUrl;
    } catch (e) {
      return rawUrl;
    }
  }

}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AffiliateEngine, STATUTORY_DISCLOSURE, AFFILIATE_TAGS };
}
if (typeof window !== 'undefined') {
  window.AffiliateEngine = AffiliateEngine;
}
