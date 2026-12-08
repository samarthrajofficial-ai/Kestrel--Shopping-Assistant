/**
 * Kestrel Validation Engine
 * Performs schema, range, confidence, logical guardrails, and round-trip checks.
 */

const VALID_RAM_VALUES = new Set([4, 6, 8, 12, 16, 24, 32, 48, 64, 128, 256]);

/**
 * Validates a parsed goal object.
 * Returns { isValid: boolean, confidence: number, errors: string[] }
 */
function validateGoal(goal, originalText = '') {
  const errors = [];
  let score = 1.0;

  if (!goal || typeof goal !== 'object') {
    return { isValid: false, confidence: 0, errors: ['Goal must be an object'] };
  }

  // 1. Category check
  if (!goal.category || typeof goal.category !== 'string') {
    errors.push('Missing category');
    score -= 0.3;
  }

  // 2. Budget sanity
  if (goal.max_price_inr !== undefined && goal.max_price_inr !== null) {
    if (typeof goal.max_price_inr !== 'number' || goal.max_price_inr <= 0) {
      errors.push('Invalid price: must be positive number');
      score -= 0.3;
    } else {
      // Logical guardrail: e.g. PC under ₹1,000 is impossible
      if ((goal.category === 'desktop_pc' || goal.category === 'laptop') && goal.max_price_inr < 5000) {
        errors.push(`Budget ₹${goal.max_price_inr} is unrealistically low for ${goal.category}`);
        score -= 0.5;
      }
    }
  }

  // 3. Realistic hardware ranges (if PC/laptop)
  if (goal.requirements) {
    const req = goal.requirements;
    if (req.min_ram_gb !== undefined && req.min_ram_gb !== null) {
      if (typeof req.min_ram_gb === 'number') {
        if (!VALID_RAM_VALUES.has(req.min_ram_gb)) {
          errors.push(`Unrealistic RAM value: ${req.min_ram_gb} GB`);
          score -= 0.25;
        }
      } else if (req.min_ram_gb !== 'MAX') {
        errors.push('Invalid RAM specification');
        score -= 0.2;
      }
    }
  }

  // 4. Round-trip keyword preservation check
  if (originalText && typeof originalText === 'string') {
    const textLower = originalText.toLowerCase();
    const importantWords = ['gaming', 'pc', 'laptop', 'minecraft', 'roblox', 'wedding', 'gym', 'office'];
    for (const word of importantWords) {
      if (textLower.includes(word)) {
        // Reconstruct string representation from goal
        const goalStr = JSON.stringify(goal).toLowerCase();
        if (!goalStr.includes(word)) {
          // An important intent keyword was dropped!
          score -= 0.2;
          errors.push(`Critical keyword '${word}' was lost in parsing`);
        }
      }
    }
  }

  score = Math.max(0, Math.min(1.0, score));
  const isValid = errors.length === 0 && score >= 0.85;

  return {
    isValid,
    confidence: Math.round(score * 100) / 100,
    errors
  };
}

if (typeof self !== 'undefined') {
  self.validateGoal = validateGoal;
  self.VALID_RAM_VALUES = VALID_RAM_VALUES;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { validateGoal, VALID_RAM_VALUES };
}
if (typeof window !== 'undefined') {
  window.KestrelValidate = { validateGoal, VALID_RAM_VALUES };
}
