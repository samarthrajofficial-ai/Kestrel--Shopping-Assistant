/**
 * Kestrel Rule-based Intent Parser & Complexity Gate
 * Performs instant local slot extraction for simple queries or falls back to backend LLM.
 */

class RuleParser {
  /**
   * Complexity Gate: determines if query can be accurately parsed locally
   * or if it requires the LLM pipeline.
   */
  static isComplex(text) {
    if (!text || typeof text !== 'string') return true;
    const words = text.trim().split(/\s+/);
    
    // More than 8 words usually has storytelling/complex condition
    if (words.length > 8) return true;

    // Conversational or conditional markers
    const storyMarkers = [
      'my', 'i', 'dad', 'mom', 'broke', 'because', 'instead', 
      'stretch', 'can', 'maybe', 'suggest', 'looking for', 'help me',
      'thinking', 'wondering', 'which is better', 'vs', 'or'
    ];
    const lower = text.toLowerCase();
    for (const marker of storyMarkers) {
      if (new RegExp(`\\b${marker}\\b`, 'i').test(lower)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Fast rule-based slot extraction
   */
  static parse(text) {
    const raw = text.trim();
    const lower = raw.toLowerCase();
    
    // Detect Superlatives / Relative requests
    let sortBy = 'value';
    let filterStrategy = null;
    if (/\b(maximum|max|highest|most)\b/i.test(lower)) {
      sortBy = 'spec_desc';
      filterStrategy = 'highest_spec_available';
    } else if (/\b(cheapest|lowest price|budget)\b/i.test(lower)) {
      sortBy = 'price_asc';
      filterStrategy = 'lowest_price';
    }

    // Category detection (unified 26-category taxonomy)
    let category = 'general';
    if (/\b(step\s*up|boost\s*converter|buck\s*converter|step\s*down|raspberry\s*pi|arduino|esp32|esp8266|sensors?|motors?|servos?|microcontrollers?|breadboards?|electronic\s*modules?|dc-dc|sbc)\b/i.test(lower)) {
      category = 'robotics_components';
    } else if (/\b(laptops?|notebooks?|macbooks?|chromebooks?)\b/i.test(lower) && !/\b(laptop\s+ram|laptop\s+ssd|laptop\s+bag)\b/i.test(lower)) {
      category = 'laptop';
    } else if (/\b(pc|desktop|computer|rig|desktop_pc)\b/i.test(lower) || /desktop\s*pc/i.test(lower)) {
      category = 'desktop_pc';
    } else if (/\b(phones?|smartphones?|mobiles?|iphones?)\b/i.test(lower)) {
      category = 'smartphone';
    } else if (/\b(smartwatches?|fitness\s*bands?|trackers?|apple\s*watch|galaxy\s*watch)\b/i.test(lower)) {
      category = 'smartwatch';
    } else if (/\b(ipads?|tablets?|tabs?)\b/i.test(lower)) {
      category = 'tablet';
    } else if (/\b(consoles?|ps5|ps4|playstation|xbox|nintendo|vr\s*headsets?|gamepads?|controllers?)\b/i.test(lower)) {
      category = 'gaming';
    } else if (/\b(gpus?|rtx|gtx|graphics\s*cards?|cpus?|processors?|motherboards?|rams?|memory|ddr4|ddr5|power\s*supply|psu|cabinets?|cpu\s*coolers?)\b/i.test(lower)) {
      category = 'pc_components';
    } else if (/\b(cameras?|dslrs?|mirrorless|action\s*cam|gopro|lenses?|drones?)\b/i.test(lower)) {
      category = 'camera';
    } else if (/\b(headphones?|earbuds?|earphones?|headsets?|airpods?|audio|tws|speakers?|soundbars?)\b/i.test(lower)) {
      category = 'audio';
    } else if (/\b(ssds?|hdds?|hard\s*disks?|pendrives?|pen\s*drives?|sd\s*cards?|nvme|flash\s*drives?)\b/i.test(lower)) {
      category = 'storage';
    } else if (/\b(keyboards?|mice|mouse|mousepads?|monitors?|webcams?|microphones?|mics?)\b/i.test(lower)) {
      category = 'peripherals';
    } else if (/\b(routers?|wi-?fi\s*adapters?|network\s*switches?|mesh\s*wi-?fi|modems?)\b/i.test(lower)) {
      category = 'networking';
    } else if (/\b(chargers?|gan\s*adapters?|power\s*banks?|ups\b|surge\s*protectors?)\b/i.test(lower)) {
      category = 'power_accessories';
    } else if (/\b(cctv|security\s*cameras?|smart\s*plugs?|smart\s*lights?|smart\s*bulbs?)\b/i.test(lower)) {
      category = 'smart_home';
    } else if (/\b(mixers?|blenders?|air\s*fryers?|microwaves?|ovens?|vacuums?|purifiers?|cookwares?|kettles?|coffee\s*makers?)\b/i.test(lower)) {
      category = 'home_kitchen';
    } else if (/\b(fridges?|refrigerators?|washing\s*machines?|ac|air\s*conditioners?|appliances?)\b/i.test(lower)) {
      category = 'appliance';
    } else if (/\b(trimmers?|shavers?|hair\s*dryers?|epilators?|electric\s*toothbrushes?|skincare|serums?)\b/i.test(lower)) {
      category = 'personal_care';
    } else if (/\b(cricket\s*bats?|bats?|rackets?|footballs?|treadmills?|dumbbells?|yoga\s*mats?|smart\s*scales?|bicycles?)\b/i.test(lower)) {
      category = 'fitness_sports';
    } else if (/\b(chairs?|desks?|mattresses?|sofas?|bookshelves?|wardrobes?)\b/i.test(lower)) {
      category = 'furniture';
    } else if (/\b(backpacks?|suitcases?|luggage|trolley\s*bags?|duffel\s*bags?|travel\s*bags?)\b/i.test(lower)) {
      category = 'luggage_bags';
    } else if (/\b(dashcams?|helmets?|tyre\s*inflators?|car\s*chargers?|automotive)\b/i.test(lower)) {
      category = 'automotive';
    } else if (/\b(dresses?|shirts?|t-?shirts?|kurtas?|sarees?|ethnic|shoes?|sneakers?|wear|jeans)\b/i.test(lower)) {
      category = 'fashion';
    } else if (/\b(tvs?|televisions?|oled|qled|smart\s*tvs?|projectors?)\b/i.test(lower)) {
      category = 'tv';
    } else if (/\b(books?|novels?|textbooks?|stationery)\b/i.test(lower)) {
      category = 'books_stationery';
    }

    // Budget extraction (under / below / <=)
    let maxPrice = null;
    const priceMatch = lower.match(/(?:under|below|budget|within|around|upto|up to|less than)\s*((?:₹|\$|rs\.?|inr)?\s*[\d.,]+\s*(?:k|lakh|lac|l|cr|crore)?)/i)
      || lower.match(/((?:₹|\$|rs\.?|inr)?\s*[\d.,]+\s*(?:k|lakh|lac|l|cr|crore)?)\s*(?:budget|max)/i);

    if (priceMatch) {
      if (typeof KestrelNormalize !== 'undefined') {
        maxPrice = KestrelNormalize.normalizePrice(priceMatch[1]);
      } else {
        const num = priceMatch[1].replace(/[₹$,]/g, '').trim();
        if (num.endsWith('k')) maxPrice = parseFloat(num) * 1000;
        else maxPrice = parseFloat(num);
      }
    }

    // Brand preference
    let brand = null;
    const brands = ['intel', 'amd', 'apple', 'asus', 'acer', 'hp', 'dell', 'lenovo', 'samsung', 'lg', 'sony', 'boat', 'noise'];
    for (const b of brands) {
      if (new RegExp(`\\b${b}\\b`, 'i').test(lower)) {
        brand = b;
        break;
      }
    }

    // Use cases / Context preservation
    const useCases = [];
    const knownCases = ['minecraft', 'roblox', 'gta', 'valorant', 'coding', 'video editing', 'wedding', 'gym', 'college', 'office'];
    for (const uc of knownCases) {
      if (lower.includes(uc)) {
        useCases.push(uc);
      }
    }

    // Specific specs: RAM
    let ramGb = null;
    const ramMatch = lower.match(/(\d+)\s*(?:gb|g)\s*ram/i) || lower.match(/ram\s*(\d+)\s*(?:gb|g)?/i);
    if (ramMatch) {
      ramGb = parseInt(ramMatch[1], 10);
    } else if (filterStrategy === 'highest_spec_available' && (category === 'pc_components' || /\bram\b/i.test(lower))) {
      ramGb = 'MAX';
    }

    const goal = {
      goal_id: 'g_' + Date.now().toString(36),
      category,
      raw_text_scrubbed: raw,
      requirements: {
        use_cases: useCases,
        min_ram_gb: ramGb,
        gpu_required: Boolean(
          useCases.includes('roblox') || useCases.includes('minecraft') || useCases.includes('gta') || useCases.includes('valorant') ||
          /\b(?:rtx\s*\d{3,4}|gtx\s*\d{3,4}|radeon\s*rx\s*\d{3,4}|dedicated\s*gpu|dedicated\s*graphics)\b/i.test(lower)
        )
      },
      max_price_inr: maxPrice,
      sort_by: sortBy,
      preferences: brand ? { brand_preference: brand } : {},
      status: 'ACTIVE',
      source: 'USER_TEXT',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    if (filterStrategy) {
      goal.filter_strategy = filterStrategy;
    }

    return goal;
  }
}

if (typeof self !== 'undefined') {
  self.RuleParser = RuleParser;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RuleParser };
}
if (typeof window !== 'undefined') {
  window.KestrelRuleParser = RuleParser;
}
