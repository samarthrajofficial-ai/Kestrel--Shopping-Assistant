/**
 * Kestrel PII Scrubber
 * Removes personal details (emails, phone numbers, credit card numbers, personal addresses, session tokens)
 * while preserving vital intent context (e.g. "Punjabi wedding", "Ranchi delivery", "Minecraft 1080p").
 */

const PII_PATTERNS = {
  // Email addresses
  email: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,7}\b/gi,

  // Credit card numbers (standard 13-19 digits with spaces or hyphens)
  creditCard: /\b(?:\d{4}[ -]?){3}\d{1,4}\b|\b\d{13,19}\b/g,

  // Phone numbers (Indian 10-digit mobile, international prefixes +91, 0-prefix, dashes)
  phone: /(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)?\d{3}[-.\s]?\d{4}\b/g,
  indianPhone: /(?:\+91[\-\s]?)?[6-9]\d{9}\b/g,

  // Social Security / Aadhaar numbers (12-digit Indian Aadhaar or 9-digit SSN)
  aadhaar: /\b\d{4}\s\d{4}\s\d{4}\b/g,

  // Potential API keys, Bearer tokens, or passwords
  tokens: /(?:bearer\s+[a-zA-Z0-9_\-\.]{20,}|password\s*[:=]\s*\S+|api[_-]?key\s*[:=]\s*\S+)/gi,

  // Specific street address numbers (e.g., "Flat 402", "Flat no. 12", "Building 3, MG Road")
  streetAddress: /\b(?:flat|house|apt|plot|building)\s+(?:no\.?\s*)?\d+[a-z\d\-\/]*\b/gi,
  roadAddress: /\b\d{1,4}[,\s]+(?:mg\s+road|park\s+street|main\s+road|cross\s+road|avenue|street)\b/gi
};

/**
 * Scrubs personal identifiable information from text.
 * @param {string} text - Raw input text from user or page.
 * @returns {string} Cleaned text safe for backend transmission.
 */
function scrubPII(text) {
  if (!text || typeof text !== 'string') return '';

  let scrubbed = text;

  // 1. Remove tokens and credentials
  scrubbed = scrubbed.replace(PII_PATTERNS.tokens, '[REDACTED_CREDENTIAL]');

  // 2. Remove emails
  scrubbed = scrubbed.replace(PII_PATTERNS.email, '[REDACTED_EMAIL]');

  // 3. Remove credit cards (ensure we don't accidentally match 4-digit years or prices)
  scrubbed = scrubbed.replace(PII_PATTERNS.creditCard, (match) => {
    const digitsOnly = match.replace(/\D/g, '');
    if (digitsOnly.length >= 13 && digitsOnly.length <= 19) {
      return '[REDACTED_CARD]';
    }
    return match;
  });

  // 4. Remove Aadhaar / SSN
  scrubbed = scrubbed.replace(PII_PATTERNS.aadhaar, '[REDACTED_ID]');

  // 5. Remove Indian and international phone numbers
  scrubbed = scrubbed.replace(PII_PATTERNS.indianPhone, '[REDACTED_PHONE]');

  // 6. Remove specific street address patterns
  scrubbed = scrubbed.replace(PII_PATTERNS.streetAddress, '[REDACTED_ADDRESS]');
  scrubbed = scrubbed.replace(PII_PATTERNS.roadAddress, '[REDACTED_ADDRESS]');

  // 7. Remove script tags or HTML injection attempts
  scrubbed = scrubbed.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');

  return scrubbed.trim();
}

/**
 * Validates whether an outbound payload is clean from dangerous scripts or PII.
 */

if (typeof self !== 'undefined') {
  self.scrubPII = scrubPII;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { scrubPII };
}
if (typeof window !== 'undefined') {
  window.KestrelScrub = { scrubPII };
}
