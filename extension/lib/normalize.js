/**
 * Kestrel Normalization Engine
 * Normalizes prices, specs (RAM, storage, weight, screen), and synonyms.
 */

const SYNONYMS = {
  category: {
    'desktop': 'desktop_pc',
    'pc': 'desktop_pc',
    'computer': 'desktop_pc',
    'rig': 'desktop_pc',
    'gaming pc': 'desktop_pc',
    'workstation': 'desktop_pc',
    'laptop': 'laptop',
    'notebook': 'laptop',
    'macbook': 'laptop',
    'chromebook': 'laptop',
    'phone': 'smartphone',
    'mobile': 'smartphone',
    'cellphone': 'smartphone',
    'fridge': 'appliance',
    'refrigerator': 'appliance',
    'earphones': 'audio',
    'earbuds': 'audio',
    'airpods': 'audio',
    'tws': 'audio',
    'headphones': 'audio',
    'step up': 'robotics_components',
    'step down': 'robotics_components',
    'boost converter': 'robotics_components',
    'buck converter': 'robotics_components',
    'raspberry pi': 'robotics_components',
    'arduino': 'robotics_components',
    'esp32': 'robotics_components',
    'sensor': 'robotics_components',
    'motor': 'robotics_components',
    'servo': 'robotics_components',
    'microcontroller': 'robotics_components',
    'breadboard': 'robotics_components',
    'electronic module': 'robotics_components',
    'gpu': 'pc_components',
    'graphics card': 'pc_components',
    'cpu': 'pc_components',
    'processor': 'pc_components',
    'motherboard': 'pc_components',
    'ram': 'pc_components',
    'memory': 'pc_components',
    'power supply': 'pc_components',
    'psu': 'pc_components',
    'cabinet': 'pc_components',
    'cooling': 'pc_components',
    'ps5': 'gaming',
    'playstation': 'gaming',
    'xbox': 'gaming',
    'nintendo': 'gaming',
    'console': 'gaming',
    'vr_headset': 'gaming',
    'smartwatch': 'smartwatch',
    'fitness band': 'smartwatch',
    'apple watch': 'smartwatch',
    'galaxy watch': 'smartwatch',
    'tablet': 'tablet',
    'ipad': 'tablet',
    'camera': 'camera',
    'dslr': 'camera',
    'mirrorless': 'camera',
    'gopro': 'camera',
    'ssd': 'storage',
    'hdd': 'storage',
    'pendrive': 'storage',
    'sd card': 'storage',
    'nvme': 'storage',
    'keyboard': 'peripherals',
    'mouse': 'peripherals',
    'mousepad': 'peripherals',
    'monitor': 'peripherals',
    'webcam': 'peripherals',
    'microphone': 'peripherals',
    'single board computer': 'robotics_components',
    'single_board_computer': 'robotics_components',
    'sbc': 'robotics_components',
    'router': 'networking',
    'wifi adapter': 'networking',
    'switch': 'networking',
    'charger': 'power_accessories',
    'power bank': 'power_accessories',
    'ups': 'power_accessories',
    'cctv': 'smart_home',
    'smart plug': 'smart_home',
    'smart light': 'smart_home',
    'washing machine': 'appliance',
    'washer': 'appliance',
    'ac': 'appliance',
    'air conditioner': 'appliance',
    'microwave': 'home_kitchen',
    'vacuum cleaner': 'home_kitchen',
    'air purifier': 'home_kitchen',
    'water purifier': 'home_kitchen',
    'trimmer': 'personal_care',
    'hair dryer': 'personal_care',
    'skincare': 'personal_care',
    'cricket_bat': 'fitness_sports',
    'cricket bat': 'fitness_sports',
    'treadmill': 'fitness_sports',
    'dumbbell': 'fitness_sports',
    'smart_scale': 'fitness_sports',
    'chair': 'furniture',
    'desk': 'furniture',
    'mattress': 'furniture',
    'backpack': 'luggage_bags',
    'suitcase': 'luggage_bags',
    'luggage': 'luggage_bags',
    'dashcam': 'automotive',
    'helmet': 'automotive',
    'soundbar': 'audio',
    'speaker': 'audio',
    'gamepad': 'gaming',
    'controller': 'gaming',
    'shoes': 'fashion',
    'sneakers': 'fashion',
    'tshirt': 'fashion',
    't-shirt': 'fashion',
    'shirt': 'fashion',
    'book': 'books_stationery',
    'stationery': 'books_stationery'
  },
};

/**
 * Normalizes price strings like '₹35,000', '35k', '35 K', '35000', '35.5k', '$199.99', '49,99 €' to integer
 */
function normalizePrice(rawPrice) {
  if (typeof rawPrice === 'number') {
    return isNaN(rawPrice) || rawPrice < 0 ? null : Math.round(rawPrice);
  }
  if (!rawPrice || typeof rawPrice !== 'string') return null;
  let cleaned = rawPrice.trim().toLowerCase();
  // Strip currency prefixes and suffixes
  cleaned = cleaned.replace(/^(?:rs\.?|inr|usd|eur|gbp|aed|cad|aud|₹|\$|€|£|¥)\s*/i, '');
  cleaned = cleaned.replace(/\s*(?:rs\.?|inr|usd|eur|gbp|aed|cad|aud|₹|\$|€|£|¥)$/i, '');
  // Handle Indian crore / lakh notations
  const crMatch = cleaned.match(/^([\d.]+)\s*(?:cr|crore)s?$/i);
  if (crMatch) {
    const val = parseFloat(crMatch[1]);
    return isNaN(val) ? null : Math.round(val * 10000000);
  }
  const lakhMatch = cleaned.match(/^([\d.]+)\s*(?:lakh|lac|l)s?$/i);
  if (lakhMatch) {
    const val = parseFloat(lakhMatch[1]);
    return isNaN(val) ? null : Math.round(val * 100000);
  }
  const kMatch = cleaned.match(/^([\d.]+)\s*k$/i);
  if (kMatch) {
    const val = parseFloat(kMatch[1]);
    return isNaN(val) ? null : Math.round(val * 1000);
  }
  // European decimal format (e.g. 1.299,00 or 49,99 or 49,9)
  if (/,\d{1,2}$/.test(cleaned) && cleaned.includes('.')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (/,\d{1,2}$/.test(cleaned)) {
    cleaned = cleaned.replace(',', '.');
  } else {
    cleaned = cleaned.replace(/,/g, '');
  }
  const numMatch = cleaned.match(/[\d.]+/);
  if (numMatch) {
    const val = parseFloat(numMatch[0]);
    return isNaN(val) ? null : Math.round(val);
  }
  return null;
}

/**
 * Normalizes storage strings (e.g. 512GB, 1TB, 256 gb, 2 TB) into GB
 */
function normalizeStorageGB(raw) {
  if (typeof raw === 'number') return raw;
  if (!raw || typeof raw !== 'string') return null;

  const tbMatch = raw.match(/([\d.]+)\s*tb/i);
  if (tbMatch) return Math.round(parseFloat(tbMatch[1]) * 1024);

  const gbMatch = raw.match(/([\d.]+)\s*gb/i);
  if (gbMatch) return Math.round(parseFloat(gbMatch[1]));

  const mbMatch = raw.match(/([\d.]+)\s*mb/i);
  if (mbMatch) return Math.round(parseFloat(mbMatch[1]) / 1024);

  const num = parseInt(raw, 10);
  return isNaN(num) ? null : num;
}

/**
 * Normalizes RAM (e.g. "16 GB DDR4", "8GB", "32g") into GB integer
 */
function normalizeRamGB(raw) {
  if (typeof raw === 'number') return raw;
  if (!raw || typeof raw !== 'string') return null;
  // Strip GPU VRAM tokens (e.g. "6GB RTX 4050", "8GB GDDR6", "RTX 4050 6GB") so VRAM is never mistaken for system RAM
  const cleaned = raw
    .replace(/\b\d+\s*gb\s*(?:gddr\d+x?|vram|rtx\s*\d{3,4}|gtx\s*\d{3,4}|radeon\s*rx\s*\d{3,4}|graphics)\b/gi, ' ')
    .replace(/\b(?:rtx|gtx|radeon\s*rx)\s*\d{3,4}(?:\s*ti|\s*super)?\s*(?:\(?\d+\s*gb\)?)?/gi, ' ');
  const explicitRam = cleaned.match(/\b(\d+)\s*(?:gb|g)\s*(?:ddr[345]|lpddr[345]x?|ram|unified\s*memory|memory)\b/i)
    || cleaned.match(/\b(?:ram|memory)\s*[:\-]?\s*(\d+)\s*(?:gb|g)\b/i);
  if (explicitRam) return parseInt(explicitRam[1], 10);
  const match = cleaned.match(/(\d+)\s*(?:gb|g\b)/i);
  if (match) return parseInt(match[1], 10);
  const num = parseInt(cleaned, 10);
  return isNaN(num) ? null : num;
}

/**
 * Normalizes category synonyms
 */
function normalizeCategory(rawCategory) {
  if (!rawCategory) return 'general';
  const clean = rawCategory.trim().toLowerCase();
  return SYNONYMS.category[clean] || clean;
}

/**
 * Normalizes resolution
 */

// Export for Service Workers, Node.js and browser scripts
/**
 * Parses nested pack/set quantities (e.g., "Set of 5 (50)" -> { packs: 5, totalUnits: 50, unitsPerPack: 10 }).
 */
function parsePackQuantity(title) {
  if (!title || typeof title !== 'string') return null;
  const t = title.toLowerCase();

  // Pattern 1: "set/pack/box of N (M ...)" where M > N
  const nested = t.match(/\b(?:set|pack|box|combo|bundle)\s+of\s+(\d+)\s*\(\s*(\d+)\s*(?:pcs?|pieces?|pencils?|pens?|units?|nos?|count|sticks?|sheets?|books?)?\s*\)/i);
  if (nested) {
    const packs = parseInt(nested[1], 10);
    const totalUnits = parseInt(nested[2], 10);
    if (packs > 0 && totalUnits > packs) {
      return { packs, totalUnits, unitsPerPack: Math.round((totalUnits / packs) * 100) / 100 };
    }
  }

  // Pattern 2: "set/pack of N, M pcs/pencils"
  const comma = t.match(/\b(?:set|pack|box)\s+of\s+(\d+)\s*[,\-/]\s*(\d+)\s*(?:pcs?|pieces?|pencils?|pens?|units?|nos?|count)\b/i);
  if (comma) {
    const packs = parseInt(comma[1], 10);
    const totalUnits = parseInt(comma[2], 10);
    if (packs > 0 && totalUnits > packs) {
      return { packs, totalUnits, unitsPerPack: Math.round((totalUnits / packs) * 100) / 100 };
    }
  }

  // Pattern 3: "5 packs of 10"
  const packsOf = t.match(/\b(\d+)\s*(?:packs?|sets?|boxes?)\s+of\s+(\d+)\b/i);
  if (packsOf) {
    const packs = parseInt(packsOf[1], 10);
    const unitsPerPack = parseInt(packsOf[2], 10);
    if (packs > 0 && unitsPerPack > 0) {
      return { packs, totalUnits: packs * unitsPerPack, unitsPerPack };
    }
  }

  // Pattern 4: "5 x 10 pencils"
  const mult = t.match(/\b(\d+)\s*[x×]\s*(\d+)\s*(?:pcs?|pieces?|pencils?|pens?|units?|nos?|count|packs?|boxes?)\b/i);
  if (mult) {
    const packs = parseInt(mult[1], 10);
    const unitsPerPack = parseInt(mult[2], 10);
    if (packs > 0 && unitsPerPack > 0) {
      return { packs, totalUnits: packs * unitsPerPack, unitsPerPack };
    }
  }

  // Pattern 5: Simple "pack of N" / "set of N"
  const simple = t.match(/\b(?:pack|set|box)\s+of\s+(\d+)\b/i);
  if (simple) {
    const totalUnits = parseInt(simple[1], 10);
    if (totalUnits > 0) return { packs: 1, totalUnits, unitsPerPack: totalUnits };
  }

  return null;
}

const KestrelNormalizeObj = { normalizePrice, normalizeStorageGB, normalizeRamGB, normalizeCategory, parsePackQuantity };

if (typeof globalThis !== 'undefined') {
  globalThis.KestrelNormalize = KestrelNormalizeObj;
}
if (typeof self !== 'undefined') {
  self.KestrelNormalize = KestrelNormalizeObj;
  self.normalizePrice = normalizePrice;
  self.normalizeStorageGB = normalizeStorageGB;
  self.normalizeRamGB = normalizeRamGB;
  self.normalizeCategory = normalizeCategory;
}
if (typeof window !== 'undefined') {
  window.KestrelNormalize = KestrelNormalizeObj;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = KestrelNormalizeObj;
}
