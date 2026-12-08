import json
import logging
import urllib.parse
import re
import asyncio
import time
from typing import List, Optional, Dict, Any
import httpx
from bs4 import BeautifulSoup
from config import settings
from schemas import CrossStoreMatch, CompareResponse

logger = logging.getLogger("kestrel.pricing")

COMPARE_CACHE: Dict[str, Dict[str, Any]] = {}
IN_FLIGHT_COMPARES: Dict[str, asyncio.Task] = {}
CACHE_TTL_SECONDS = 3600  # 60-minute in-memory cache to conserve Serper.dev API credits

STARTER_KIT_OR_BUNDLE_REGEX = re.compile(
    r'\b(?:starter\s*kit|developer\s*kit|robot\s*kit|basic\s*kit|ultimate\s*kit|ai\s*kit|'
    r'advanced\s*kit|combo\s*pack|robotics\s*kit)\b',
    re.IGNORECASE,
)

MATCH_COLOR_AND_NOISE_WORDS = {
    'the', 'and', 'for', 'with', 'buy', 'online', 'india', 'price', 'best', 'storage', 'ram', 'rom',
    'black', 'white', 'blue', 'red', 'green', 'pink', 'silver', 'gold', 'grey', 'gray',
    'titanium', 'natural', 'ultramarine', 'teal', 'midnight', 'starlight', 'purple', 'orange',
    'cosmic', 'coral', 'yellow', 'beige', 'brown', 'navy', 'violet',
    'wifi', 'bluetooth', 'single', 'board', 'computer', 'pc', 'quad', 'core', 'chip',
    'mobile', 'smartphone', 'unlocked', 'official', 'warranty', 'global', 'new', 'edition', 'series',
}

ACCESSORY_WORDS = {
    'case', 'cover', 'cooler', 'cooling fan', 'heatsink', 'cable', 'adapter',
    'charger', 'screen protector', 'tempered glass', 'skin', 'pouch', 'housing',
    'acrylic box', 'mount', 'stand', 'strap', 'battery pack', 'back cover',
    'flip cover', 'camera lens protector', 'hydrogel film', 'bumper',
    'applecare', 'apple care', 'protection plan', 'extended warranty',
    'warranty plan', 'damage protection', 'accidental damage', 'screen guard',
    'magsafe case', 'silicone case', 'clear case', 'back case', 'phone case',
    'usb cable', 'charging cable', 'power adapter', 'ear tips'
}

PROTECTION_PLAN_REGEX = re.compile(
    r'\b(?:applecare\+?|apple\s+care\+?|protection\s+plan|extended\s+warranty|'
    r'warranty\s+plan|damage\s+protection|accidental\s+damage|total\s+protection|'
    r'screen\s+protection\s+plan|device\s+care\+?|samsung\s+care\+?)\b',
    re.IGNORECASE,
)

FOREIGN_US_MERCHANTS = {
    'walmart', 'target', 'ebay', 'bestbuy', 'kroger', 'costco', 'aldi',
    'walgreens', 'cvs', "trader joe's", 'samsclub', 'bed bath', 'homedepot', 'lowes',
    'whole foods', 'safeway', 'heb', 'publix', 'instacart', 'wegmans', 'newegg',
    'aliexpress', 'temu', 'shein', 'etsy', 'amazon.com', 'b&h', 'adorama', 'micro center'
}

KNOWN_MODEL_BRANDS = {
    'vivo', 'oppo', 'iqoo', 'realme', 'redmi', 'xiaomi', 'poco', 'oneplus',
    'samsung', 'apple', 'iphone', 'motorola', 'moto', 'nothing', 'pixel', 'google',
    'infinix', 'tecno', 'lava', 'asus', 'rog', 'lenovo', 'hp', 'dell', 'acer',
    'msi', 'macbook', 'sony', 'lg', 'panasonic', 'whirlpool', 'haier', 'godrej',
    'voltas', 'daikin', 'bluestar', 'philips', 'bose', 'jbl', 'boat', 'noise',
    'boult', 'sennheiser', 'marshall', 'fastrack', 'titan', 'amazfit', 'garmin',
    'canon', 'nikon', 'fujifilm', 'gopro', 'dji', 'insta360', 'ausha', 'durlabh'
}

# High-risk scam / counterfeit storefront TLDs (blocked unless domain is explicitly trusted)
HIGH_RISK_SCAM_TLDS = (
    '.xyz', '.top', '.buzz', '.icu', '.club', '.click', '.loan', '.work',
    '.gq', '.tk', '.ml', '.cf', '.ga', '.pw', '.cc', '.ws', '.fun', '.cfd',
    '.sbs', '.cyou', '.monster', '.rest', '.bar', '.cam', '.vip', '.site',
    '.online', '.space', '.website', '.live', '.info', '.biz', '.shop', '.store'
)

# Scam / phishing / unbelievable-deal storefront naming patterns
SCAM_MERCHANT_REGEX = re.compile(
    r'(?:cheap|sasta|loot|dealz|freebie|megaoffer|flashsale|superdiscount|'
    r'discountkart|kart99|bazaar99|99store|wholesale99|offerzone|codstore|'
    r'cashondelivery|bestdealz|grabdeal|myshopify\.com|shoppyindia|megamart\d+|'
    r'supermart\d+|gadgetbazar\d+|deal\d{2,}|offer\d{2,})',
    re.IGNORECASE,
)

# Refurbished / used / rental keywords & marketplaces (blocked when comparing a brand-new product)
REFURBISHED_OR_RENTAL_REGEX = re.compile(
    r'\b(?:refurbished|renewed|pre-?owned|second\s*hand|secondhand|used|'
    r'open[\s-]*box|unboxed|demo\s*unit|display\s*unit|'
    r'on\s*rent|for\s*rent|rental|rent\s*per\s*month|per\s*month|/month|/mo|'
    r'cashify|sahivalue|controlz|budli|2gud|olx|quikr|furlenco|rentomojo|cityfurnish)\b',
    re.IGNORECASE,
)

TRUSTED_RETAILER_DOMAINS = {
    'amazon.in', 'flipkart.com', 'croma.com', 'reliancedigital.in', 'vijaysales.com',
    'tatacliq.com', 'jiomart.com', 'myntra.com', 'ajio.com', 'nykaa.com',
    'tirabeauty.com', 'purplle.com', 'meesho.com', 'snapdeal.com', 'firstcry.com',
    'decathlon.in', 'mdcomputers.in', 'vedantcomputers.com', 'primeabgb.com',
    'elitehubs.com', 'pcstudio.in', 'theitdepot.com', 'clarioncomputers.in',
    'robu.in', 'robocraze.com', 'robokits.co.in', 'roboticsdna.in', 'kitsguru.com', 'thingbits.in', 'silverlineelectronics.in',
    'electronicscomp.com', 'digikey.in', 'mouser.in', 'element14.com',
    'bigbasket.com', 'blinkit.com', 'zeptonow.com', 'swiggy.com', 'lenskart.com',
    'pepperfry.com', 'urbanladder.com', 'ikea.com', 'bookswagon.com', 'crossword.in',
    'samsung.com', 'apple.com', 'vivo.com', 'oppo.com', 'oneplus.in', 'mi.com',
    'realme.com', 'iqoo.com', 'asus.com', 'lenovo.com', 'hp.com', 'dell.com',
    'acer.com', 'msi.com', 'sony.co.in', 'sony.com', 'lg.com', 'motorola.in',
    'nothing.tech', 'store.google.com', 'boat-lifestyle.com', 'gonoise.com',
    'puma.com', 'nike.com', 'adidas.co.in', 'hm.com', 'zara.com', 'uniqlo.com',
    'shoppersstop.com', 'lifestylestores.com', 'westside.com', 'pantaloons.com',
    'sephora.in', 'titan.co.in', 'fastrack.in', 'casioindiashop.com', 'dyson.in',
    'philips.co.in', 'havells.com', 'canon.co.in', 'nikon.co.in', 'jbl.com',
    'boseindia.com', 'logitech.com', 'corsair.com', 'portronics.com', 'zebronics.com',
    'blingqueen.in', 'jewelpanda.com', 'shopclues.com',
    'aptronixindia.com', 'sangeetha.com', 'sangeethamobiles.com', 'unicorncare.in', 'imagineonline.store',
}

# Price-tracker/coupon aggregators, gray-market refurb resellers & 2x cross-border import middlemen
BLOCKED_AGGREGATOR_AND_RESELLER_DOMAINS = (
    'flipshope.com', 'pricehistory.app', 'pricehistoryapp.com', 'buyhatke.com',
    'smartprix.com', '91mobiles.com', 'mysmartprice.com', 'gadgets360.com',
    'pricebaba.com', 'pricedekho.com', 'compareraja.in', 'junglee.com',
    'grabon.in', 'coupondunia.in', 'cashkaro.com', 'desidime.com',
    'fonezone.com', 'fonezone.ae', 'ubuy.co.in', 'ubuy.com',
    'desertcart.in', 'desertcart.com', 'vlebazaar.in', 'vlebazaar.com',
    'dailydeals365.in', 'rahinama24.com',
)

VARIANT_TIER_TOKENS = ('pro', 'max', 'plus', 'ultra', 'mini', 'se', 'fe', 'lite', 'fold', 'flip')


def is_same_store(store1: str, store2: str) -> bool:
    """Robustly checks whether two store identifiers reference the same retailer."""
    def _clean(s: str) -> str:
        s = (s or "").lower().strip()
        s = re.sub(r'https?://', '', s)
        s = re.sub(r'^(www|m|dl)\.', '', s)
        s = re.sub(r'\.(com|in|co\.in|org|net|store|tech|co\.uk|co|io|shop)$', '', s)
        s = re.sub(r'\b(india|online|official|store|retail|mart)\b', '', s)
        return re.sub(r'[^a-z0-9]', '', s)
    c1, c2 = _clean(store1), _clean(store2)
    if not c1 or not c2:
        return False
    return c1 in c2 or c2 in c1


def _extract_brand_and_model_tokens(title: str) -> Dict[str, Any]:
    """Extracts primary brand and alphanumeric model identifiers (e.g., 'vivo', 'x300', 's24')."""
    lower = (title or "").lower()
    core_text = re.sub(r'\([^\)]*\)', ' ', lower)
    words = re.findall(r'\b[a-z0-9]+\b', core_text)

    brand = None
    for w in words[:5]:
        if w in KNOWN_MODEL_BRANDS:
            brand = 'apple' if w in ('iphone', 'macbook') else ('xiaomi' if w in ('redmi', 'poco') else w)
            break

    spec_units = {
        'gb', 'tb', 'mb', 'ram', 'rom', 'ssd', 'hdd', 'mah', 'hz', 'mp', 'inch', 'cm',
        'mm', 'kg', 'watts', 'watt', 'year', 'years', 'hrs', 'hours', 'pack', 'pcs',
        '5g', '4g', 'wifi', 'lte', '4k', '2k', '8k', '1080p', '1440p', '720p', '3d', '2d',
        'ddr4', 'ddr5', 'lpddr4', 'lpddr5', 'gen1', 'gen2', 'gen3', 'gen4'
    }
    numeric_spec_followers = {
        'gb', 'tb', 'mb', 'hz', 'mhz', 'ghz', 'mah', 'mp', 'w', 'watt', 'watts',
        'v', 'volt', 'ml', 'gm', 'g', 'kg', 'mm', 'cm', 'inch', 'inches', 'px',
        'nits', 'rpm', 'pcs', 'pieces', 'pack', 'packs', 'hrs', 'hours', 'year', 'years', 'gen'
    }
    common_capacities = {'64', '128', '256', '512', '1024', '2048'}
    model_codes = []
    for idx, w in enumerate(words[:14]):
        if w in spec_units or w in KNOWN_MODEL_BRANDS:
            continue
        if re.match(r'^[a-z]+\d+[a-z0-9]*$', w) or re.match(r'^\d+[a-z]+$', w):
            model_codes.append(w)
        elif idx <= 12 and re.match(r'^\d{3,4}$', w):
            num_val = int(w)
            next_w = words[idx + 1] if idx + 1 < len(words) else ''
            # Capture laptop/hardware model numbers (e.g. HP 240, HP 250, Dell 3400) while skipping years & spec units
            if not (2015 <= num_val <= 2029) and w not in common_capacities and next_w not in numeric_spec_followers:
                model_codes.append(w)

    return {"brand": brand, "model_codes": model_codes}


def _normalize_match_text(text: str) -> str:
    """Normalizes URL-encoded and hyphenated search queries (e.g. 'raspberry-pi-5-8gb' or 'raspberry+pi+5+8gb' -> 'raspberry pi 5 8gb')."""
    if not text:
        return ""
    s = urllib.parse.unquote_plus(text)
    s = re.sub(r'[+_\-/]+', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def _has_compute_module_token(text: str) -> bool:
    """Returns True when text refers to a Raspberry Pi Compute Module (CM3/CM4/CM5), distinct from standard Pi boards."""
    t = (text or "").lower()
    if re.search(r'\b(?:compute[\s\-_]*module|pi[\s\-_]*compute)\b', t):
        return True
    return bool(re.search(r'\b(?:raspberry|pi)\b', t) and re.search(r'\bcm[\s\-_]?[345]\b', t))


def is_valid_match(query_title: str, item_title: str, current_price: int, item_price: int) -> bool:
    query_title = _normalize_match_text(query_title)
    item_title = _normalize_match_text(item_title)
    q_lower = query_title.lower()
    it_lower = item_title.lower()
    if not q_lower or not it_lower:
        return False

    # 1. Reject accessories & warranty/protection plans (e.g. AppleCare+) if main product is not one
    q_is_protection = bool(PROTECTION_PLAN_REGEX.search(q_lower))
    if not q_is_protection and PROTECTION_PLAN_REGEX.search(it_lower):
        return False

    q_is_accessory = any(acc in q_lower for acc in ACCESSORY_WORDS)
    if not q_is_accessory:
        for acc in ACCESSORY_WORDS:
            if re.search(r'\b' + re.escape(acc) + r'\b', it_lower):
                return False

    # Reject multi-item starter/developer kits when querying a standalone board/device (unless query asks for a kit)
    q_wants_kit = bool(re.search(r'\b(?:kit|starter|combo|bundle)\b', q_lower))
    if not q_wants_kit:
        if STARTER_KIT_OR_BUNDLE_REGEX.search(it_lower):
            return False
        if re.search(r'\b(?:raspberry\s*pi|pi\s*\d+|arduino|esp32|esp8266|jetson)\b', q_lower) and re.search(r'\bkit\b', it_lower):
            return False
    # Reject multi-capacity range catalog pages like "1GB/2GB/4GB/8GB" unless query also uses slash ranges
    if re.search(r'\b(?:1|2|4|8|16)\s*gb\b', q_lower) and re.search(r'\b(?:1|2|4|8|16)\s*gb\s*/\s*(?:2|4|8|16)\s*gb\b', item_title.lower()):
        return False

    # Reject Compute Module (CM3/CM4/CM5) vs standard Raspberry Pi SBC form-factor mismatches
    if _has_compute_module_token(q_lower) != _has_compute_module_token(it_lower):
        return False

    # 1b. Strict Brand & Alphanumeric Model Code Verification (e.g., vivo X300 must NEVER match OPPO Find X10 or vivo X200)
    q_meta = _extract_brand_and_model_tokens(query_title)
    it_meta = _extract_brand_and_model_tokens(item_title)
    if q_meta["model_codes"]:
        if q_meta["brand"] and it_meta["brand"] and q_meta["brand"] != it_meta["brand"]:
            return False
        for code in q_meta["model_codes"][:2]:
            if not re.search(r'\b' + re.escape(code) + r'\b', it_lower):
                return False
    elif q_meta["brand"] and it_meta["brand"] and q_meta["brand"] != it_meta["brand"]:
        # If no alphanumeric model code, only allow cross-brand match when generic spec overlap is very high (>= 75%)
        stop_words = {'the', 'and', 'for', 'with', 'buy', 'online', 'india', 'price', 'best', q_meta["brand"]}
        non_brand_tokens = [w for w in re.findall(r'\b[a-z0-9]{2,}\b', q_lower) if w not in stop_words]
        if non_brand_tokens:
            overlap = sum(1 for tok in non_brand_tokens if tok in it_lower) / len(non_brand_tokens)
            if overlap < 0.75:
                return False

    # 2. Prevent generational mismatches (e.g. Raspberry Pi 5 vs 4, iPhone 15 vs 14, hyphen/plus tolerant)
    gen_pattern = r'\b(?:pi[\s\-_+]*\d+|iphone[\s\-_+]*\d+|s[\s\-_+]*\d{2}|x[\s\-_+]*\d{2,3}|rtx[\s\-_+]*\d{4}|gtx[\s\-_+]*\d{4})\b'
    gen_q = re.findall(gen_pattern, q_lower)
    gen_it = re.findall(gen_pattern, it_lower)
    if gen_q and gen_it and re.sub(r'[\s\-_+]+', '', gen_q[0]) != re.sub(r'[\s\-_+]+', '', gen_it[0]):
        return False

    # 2a. Variant-tier mismatch guard (e.g. iPhone 15 must NEVER match iPhone 15 Pro / iPhone 15 Plus / Pro Max)
    q_tiers = {t for t in VARIANT_TIER_TOKENS if re.search(r'\b' + t + r'\b', q_lower)}
    it_tiers = {t for t in VARIANT_TIER_TOKENS if re.search(r'\b' + t + r'\b', it_lower)}
    if q_tiers != it_tiers:
        return False

    # 2a-ii. 2-digit / single-digit letter-suffixed model variant guard (e.g. OnePlus 12 vs 12R, Pixel 8 vs 8a, iPhone 16 vs 16e)
    suffix_model_pat = r'\b(?:oneplus|pixel|iphone|xiaomi|redmi|poco|realme|iqoo|vivo|oppo|nothing|moto|motorola|galaxy\s*[aszm])\s+(\d{1,2}[a-z]?)\b'
    sm_q = re.findall(suffix_model_pat, q_lower)
    sm_it = re.findall(suffix_model_pat, it_lower)
    if sm_q and sm_it and sm_q[0] != sm_it[0]:
        return False

    # 2b. RAM specs mismatch guard
    ram_q = re.findall(r'\b(\d+)\s*(?:gb|g)\s*(?:ram|memory)\b', q_lower)
    ram_it = re.findall(r'\b(\d+)\s*(?:gb|g)\s*(?:ram|memory)\b', it_lower)
    if ram_q and ram_it and ram_q[0] != ram_it[0]:
        return False

    # 2c. Standalone Raspberry Pi / SBC RAM check
    pi_ram_q = re.findall(r'\b(?:pi\s*\d+|raspberry).*?\b(\d+)\s*gb\b', q_lower)
    pi_ram_it = re.findall(r'\b(?:pi\s*\d+|raspberry).*?\b(\d+)\s*gb\b', it_lower)
    if pi_ram_q and pi_ram_it and pi_ram_q[0] != pi_ram_it[0]:
        return False

    # 2d. Storage specs (ROM / SSD / Storage / phone capacity) mismatch guard
    stor_q = re.findall(r'\b(64|128|256|512|1024)\s*gb\b|\b([124])\s*tb\b', q_lower)
    stor_it = re.findall(r'\b(64|128|256|512|1024)\s*gb\b|\b([124])\s*tb\b', it_lower)
    if stor_q and stor_it:
        q_s = stor_q[0][0] or stor_q[0][1]
        it_s = stor_it[0][0] or stor_it[0][1]
        if q_s and it_s and q_s != it_s:
            return False

    # 2e. Electronics product type collision guard (Monitor vs Laptop/Phone, Laptop vs Desktop)
    ELECTRONICS_CATEGORIES = [
        ('monitor', ['monitor', 'gaming monitor', 'pc display', 'curved monitor', 'uhd monitor', '4k monitor']),
        ('laptop', ['laptop', 'notebook', 'macbook', 'chromebook', 'thinkpad', 'ideapad', 'vivobook', 'zenbook', 'pavilion']),
        ('phone', ['phone', 'smartphone', 'mobile phone', 'iphone', 'galaxy s', 'galaxy a', 'redmi', 'realme', 'oneplus', 'pixel', 'vivo', 'oppo', 'iqoo']),
        ('tablet', ['tablet', 'ipad', 'galaxy tab']),
        ('television', ['tv', 'television', 'smart tv', 'led tv', 'oled tv', 'qled tv']),
        ('desktop', ['desktop pc', 'gaming pc', 'prebuilt pc', 'workstation', 'tower pc', 'all-in-one pc']),
        ('smartwatch', ['smartwatch', 'smart watch', 'fitness band', 'galaxy watch', 'apple watch']),
        ('headphone', ['headphones', 'headset', 'earphones', 'earbuds', 'airpods', 'tws']),
        ('vr_headset', ['vr headset', 'vr glasses', 'virtual reality']),
        ('single_board_computer', [
            'raspberry pi', 'pi zero', 'pi 5', 'pi 4', 'pi 3', 'pi pico',
            'arduino', 'esp32', 'esp8266', 'nodemcu', 'jetson nano', 'jetson orin',
            'beaglebone', 'stm32', 'microcontroller', 'development board', 'single board computer',
            'orange pi', 'banana pi', 'robotics kit'
        ]),
    ]
    for cat_name, keywords in ELECTRONICS_CATEGORIES:
        if any(re.search(r'\b' + re.escape(kw) + r'\b', q_lower) for kw in keywords):
            for other_cat, other_kws in ELECTRONICS_CATEGORIES:
                if other_cat != cat_name and not ({cat_name, other_cat} <= {'headphone', 'vr_headset'}):
                    if any(re.search(r'\b' + re.escape(okw) + r'\b', it_lower) for okw in other_kws):
                        if not any(re.search(r'\b' + re.escape(kw) + r'\b', it_lower) for kw in keywords):
                            return False

    # 3. Minimum keyword overlap: At least 55% of significant core query tokens must appear in candidate title
    q_norm_cap = re.sub(r'\b(\d+)\s+(gb|tb|mb|mah|hz|mp)\b', r'\1\2', q_lower)
    it_norm_cap = re.sub(r'\b(\d+)\s+(gb|tb|mb|mah|hz|mp)\b', r'\1\2', it_lower)
    cap_tokens = set(re.findall(r'\b\d+(?:gb|tb)\b', q_norm_cap))
    q_tokens = [w for w in re.findall(r'\b[a-zA-Z0-9]{2,}\b', q_norm_cap) if w not in MATCH_COLOR_AND_NOISE_WORDS and (len(w) >= 3 or w.isdigit())]
    # Short Google Shopping titles (e.g. "Apple iPhone 16") omit capacity/RAM unless conflicting (already checked in 2b/2d)
    if cap_tokens and not re.search(r'\b(?:pi\s*\d+|raspberry)\b', q_norm_cap):
        q_core_tokens = [w for w in q_tokens if w not in cap_tokens]
        if len(q_core_tokens) >= 2:
            q_tokens = q_core_tokens
    if q_tokens:
        matched = sum(1 for tok in q_tokens if tok in it_norm_cap)
        if (matched / len(q_tokens)) < 0.55:
            return False

    # 3b. Refurbished / used / rental mismatch guard (do not compare a new item against a used/rented listing)
    if not REFURBISHED_OR_RENTAL_REGEX.search(q_lower) and REFURBISHED_OR_RENTAL_REGEX.search(it_lower):
        return False

    # 4. Outlier price guard: Reject candidates whose price is under 50% or over 165% of current price
    if current_price and current_price > 40 and item_price > 0:
        if item_price < (current_price * 0.50) or item_price > (current_price * 1.65):
            return False

    # 4b. Volume & Pack Size Verification
    vol_q = re.findall(r'\b(\d+(?:\.\d+)?)\s*(ml|l|gm|g|kg|pack\s*of\s*\d+|pcs|pieces)\b', q_lower)
    vol_it = re.findall(r'\b(\d+(?:\.\d+)?)\s*(ml|l|gm|g|kg|pack\s*of\s*\d+|pcs|pieces)\b', it_lower)
    if vol_q and vol_it:
        q_val, q_unit = vol_q[0]
        it_val, it_unit = vol_it[0]
        if q_unit == it_unit and q_val != it_val:
            return False

    pq_q = PricingService.extract_pack_quantity(query_title)
    pq_it = PricingService.extract_pack_quantity(item_title)
    if pq_q and pq_it and pq_q["total_units"] != pq_it["total_units"]:
        return False

    # 5. Beauty & personal care subtype guard
    BEAUTY_CATEGORIES = [
        ('perfume', ['perfume', 'edp', 'eau de parfum', 'parfum']),
        ('deodorant', ['deodorant', 'deo', 'body spray', 'antiperspirant']),
        ('face wash', ['face wash', 'facewash', 'cleanser']),
        ('moisturizer', ['moisturizer', 'moisturiser', 'face cream', 'body lotion']),
        ('serum', ['serum', 'face oil']),
        ('shampoo', ['shampoo']),
        ('conditioner', ['conditioner']),
    ]
    for cat_name, keywords in BEAUTY_CATEGORIES:
        if any(re.search(r'\b' + re.escape(kw) + r'\b', q_lower) for kw in keywords):
            for other_cat, other_kws in BEAUTY_CATEGORIES:
                if other_cat != cat_name:
                    if any(re.search(r'\b' + re.escape(okw) + r'\b', it_lower) for okw in other_kws):
                        if not any(re.search(r'\b' + re.escape(kw) + r'\b', it_lower) for kw in keywords):
                            return False

    return True


class DirectUrl(str):
    """
    Backwards-compatible string subclass that behaves identically to a str,
    while supporting .is_search_url attribute access and (url, is_search) unpacking.
    """
    def __new__(cls, url: str, is_search_url: bool = False):
        inst = super().__new__(cls, url)
        inst.is_search_url = is_search_url
        return inst

    def __iter__(self):
        return iter((str(self), self.is_search_url))


class PricingService:
    """
    Live Cross-Store Pricing Engine.
    Executes live search across Indian e-commerce merchants (Amazon.in, Flipkart, Croma, Reliance Digital, etc.),
    extracting real merchant prices, resolving direct retailer product URLs (never Google Shopping intermediaries),
    and computing verified savings deltas.
    """

    @staticmethod
    def extract_pack_quantity(title: str) -> Optional[Dict[str, Any]]:
        """
        Accurately parses nested pack/set quantities such as:
          - 'Natraj Pencil Set of 5 (50)' -> packs=5, total_units=50, units_per_pack=10
          - 'Pack of 5 (50 Pencils)' -> packs=5, total_units=50, units_per_pack=10
          - '5 x 10 Pencils' / 'Pack of 5 x 10' -> packs=5, total_units=50, units_per_pack=10
          - '5 Packs of 10' -> packs=5, total_units=50, units_per_pack=10
          - 'Pack of 10' / 'Set of 5' -> packs=1, total_units=10 (or 5)
        """
        if not title:
            return None
        t = title.lower()

        # Pattern 1: "set/pack/box of N (M ...)" where M > N (e.g. "set of 5 (50)" or "pack of 5 (50 pcs)")
        m_nested = re.search(
            r'\b(?:set|pack|box|combo|bundle)\s+of\s+(\d+)\s*\(\s*(\d+)\s*(?:pcs?|pieces?|pencils?|pens?|units?|nos?|count|sticks?|sheets?|books?)?\s*\)',
            t
        )
        if m_nested:
            packs = int(m_nested.group(1))
            inner = int(m_nested.group(2))
            if inner > packs and packs > 0:
                return {
                    "packs": packs,
                    "total_units": inner,
                    "units_per_pack": round(inner / packs, 2),
                }

        # Pattern 2: "set/pack of N, M pcs/pencils/units"
        m_comma = re.search(
            r'\b(?:set|pack|box)\s+of\s+(\d+)\s*[,\-/]\s*(\d+)\s*(?:pcs?|pieces?|pencils?|pens?|units?|nos?|count)\b',
            t
        )
        if m_comma:
            packs = int(m_comma.group(1))
            total = int(m_comma.group(2))
            if total > packs and packs > 0:
                return {
                    "packs": packs,
                    "total_units": total,
                    "units_per_pack": round(total / packs, 2),
                }

        # Pattern 3: "N packs/sets/boxes of M" (e.g., "5 packs of 10")
        m_packs_of = re.search(r'\b(\d+)\s*(?:packs?|sets?|boxes?)\s+of\s+(\d+)\b', t)
        if m_packs_of:
            packs = int(m_packs_of.group(1))
            per_pack = int(m_packs_of.group(2))
            if packs > 0 and per_pack > 0:
                return {
                    "packs": packs,
                    "total_units": packs * per_pack,
                    "units_per_pack": per_pack,
                }

        # Pattern 4: "N x M" (e.g., "5 x 10 pencils" or "pack of 5x10")
        m_mult = re.search(
            r'\b(\d+)\s*[x×]\s*(\d+)\s*(?:pcs?|pieces?|pencils?|pens?|units?|nos?|count|packs?|boxes?)\b',
            t
        )
        if m_mult:
            a, b = int(m_mult.group(1)), int(m_mult.group(2))
            if 1 <= a <= 100 and 1 <= b <= 500:
                return {
                    "packs": a,
                    "total_units": a * b,
                    "units_per_pack": b,
                }

        # Pattern 5: Simple "pack of N" / "set of N" / "N pcs"
        m_simple = re.search(r'\b(?:pack|set|box)\s+of\s+(\d+)\b', t)
        if m_simple:
            n = int(m_simple.group(1))
            if n > 0:
                return {"packs": 1, "total_units": n, "units_per_pack": n}

        m_pcs = re.search(r'\b(\d+)\s*(?:pcs?|pieces?|pencils?|pens?|units?)\b', t)
        if m_pcs:
            n = int(m_pcs.group(1))
            if n > 0:
                return {"packs": 1, "total_units": n, "units_per_pack": n}

        return None

    @staticmethod
    def _clean_search_query(raw_title: str, preserve_variant_specs: bool = True) -> str:
        if not raw_title:
            return ""
        t = raw_title.strip()
        pack_info = PricingService.extract_pack_quantity(t) if preserve_variant_specs else None

        variant_tokens = []
        if preserve_variant_specs:
            # Preserve discrete GPU model (e.g. RTX 4050), then strip GPU VRAM ("6GB NVIDIA RTX 4050" / "RTX 4050 6GB") from both base title and capacity extraction
            gpu_m = re.search(r'\b((?:RTX|GTX)\s*\d{3,4}(?:\s*Ti|\s*Super)?|RX\s*\d{4}(?:\s*XT)?)\b', t, flags=re.IGNORECASE)
            if gpu_m:
                variant_tokens.append(re.sub(r'\s+', ' ', gpu_m.group(1).upper()))
            t = re.sub(
                r'\b\d+\s*GB\s*[-/,]?\s*(?=(?:GDDR\d*X?|VRAM|Graphics|GPU|Video\s*Memory|(?:(?:NVIDIA|GeForce|AMD|Radeon|Intel|Dedicated|Discrete)\s+){0,3}(?:RTX|GTX|RX|Arc))\b)',
                '', t, flags=re.IGNORECASE
            )
            t = re.sub(
                r'\b((?:RTX|GTX)\s*\d{3,4}(?:\s*(?:Ti|Super))?|RX\s*\d{4}(?:\s*(?:XT|XTX))?)\s*[-,/|]?\s*\d+\s*GB(?:\s*GDDR\d*X?)?\b',
                r'\1', t, flags=re.IGNORECASE
            )
            cap_matches = re.findall(r'\b(\d+\s*(?:GB|TB))\b', t, flags=re.IGNORECASE)
            seen_caps = set()
            for cm in cap_matches[:2]:
                norm_cm = re.sub(r'\s+', '', cm.upper())
                if norm_cm not in seen_caps:
                    seen_caps.add(norm_cm)
                    variant_tokens.append(norm_cm)

        t = re.sub(r'(?i)\bonline\s+at\s+best\s+price.*$', '', t)
        t = re.sub(r'(?i)\b(?:flipkart|amazon|croma|myntra|reliancedigital)(?:\.com|\.in)?\b', '', t)

        t = re.sub(r'(?i)\((?:smartchoice|renewed|refurbished|limited edition|pack of \d+|set of \d+|combo)[^\)]*\)', '', t)
        t = re.sub(r'(?i)\[(?:smartchoice|renewed|refurbished|limited edition)[^\]]*\]', '', t)
        t = re.sub(r'(?i)\b(?:with(?:out)? exchange|renewed|refurbished|smartchoice|limited edition|best seller)\b', '', t)

        t = re.sub(r'(?i)\((?:carbon black|black|white|blue|silver|gray|grey|gold|starlight|midnight|green|red|pink|phantom black|phantom blue|dark shadow grey|titanium|mist grey|glacier blue|obsidian|hazel|porcelain)[^\)]*\)', '', t)

        t = re.sub(r'(?i)\([^\)]*(?:gb|ssd|ram|rom|storage|intel|ryzen|rtx|gtx|windows|kg|cms?|fhd|ips|hz)[^\)]*\)', '', t)
        t = re.sub(r'(?i)\(\d{4}\)', '', t)

        segments = re.split(r'[,|;]', t)
        first_seg = segments[0].strip()
        if len(first_seg.split()) >= 2:
            t = first_seg
        else:
            t = (first_seg + " " + (segments[1].strip() if len(segments) > 1 else "")).strip()

        t = re.sub(r'(?i)\bwith\s+\d+\s*(?:year|yr|month|day)s?\s+.*$', '', t)
        t = re.sub(r'(?i)\b(?:works\s+with\s+airpods|with\s+camera\s+control|with\s+camera|5g\s+mobile\s+phone)\b.*$', '', t)
        t = re.sub(r'(?i)\bwith\s+(?:built[\s-]*in|fast\s+charging|no\s+cost\s+emi|exchange|amoled|fhd|oled|quad[\s-]*core|octa[\s-]*core|dual[\s-]*core|64[\s-]*bit|32[\s-]*bit|arm\s+cortex|broadcom|processor).*$', '', t)
        t = re.sub(r'(?i)\b(?:quad[\s-]*core|octa[\s-]*core|64[\s-]*bit\s+processor|single\s+board\s+computer|development\s+board)\b', '', t)

        t = re.sub(r'(?i)\b\d+(?:\.\d+)?\s*(?:amoled|fhd|oled|ips|retina|lcd|hz|pixel|resolution)\b', '', t)
        t = re.sub(r'(?i)\b\d+(?:ft|m)?\s*(?:water resistance|battery|refresh rate|pixel resolution)\b', '', t)
        t = re.sub(r'(?i)\bbluetooth calling\b', '', t)
        t = re.sub(r'(?i)\bcalling smartwatch\b', 'Smartwatch', t)

        t = re.sub(r'[\(\)\[\],|"/]+', ' ', t)
        t = re.sub(r'\s*-\s*', ' ', t)
        t = re.sub(r'\s+', ' ', t).strip()
        t = re.sub(r'\b(\w+)\s+\1\b', r'\1', t, flags=re.IGNORECASE)

        words = t.split()
        if len(words) > 10:
            words = words[:10]
        trailing_stop = {'for', 'with', 'and', 'or', 'in', 'on', 'to', 'of', 'by', 'at', 'from', 'a', 'an', 'the', '&', '-'}
        while len(words) > 1 and words[-1].lower() in trailing_stop:
            words.pop()
        t = ' '.join(words)

        if preserve_variant_specs and variant_tokens:
            for vt in variant_tokens:
                if vt.lower() not in t.lower():
                    t = f"{t} {vt}"

        if preserve_variant_specs and pack_info and pack_info.get("packs", 1) > 1:
            total_str = str(pack_info["total_units"])
            if not re.search(r'\b' + re.escape(total_str) + r'\b', t):
                t = f"{t} Pack of {total_str}"

        return t.strip()

    MERCHANT_SEARCH_PATTERNS = {
        "flipkart": "https://www.flipkart.com/search?q={query}",
        "amazon": "https://www.amazon.in/s?k={query}",
        "croma": "https://www.croma.com/searchB?q={query}%3Arelevance",
        "reliance": "https://www.reliancedigital.in/search?q={query}:relevance",
        "tatacliq": "https://www.tatacliq.com/search/?searchCategory=all&text={query}",
        "tata cliq": "https://www.tatacliq.com/search/?searchCategory=all&text={query}",
        "vijaysales": "https://www.vijaysales.com/search/{query}",
        "vijay sales": "https://www.vijaysales.com/search/{query}",
        "jiomart": "https://www.jiomart.com/search/{query}",
        "myntra": "https://www.myntra.com/{query}",
        "ajio": "https://www.ajio.com/search/?text={query}",
        "nykaa": "https://www.nykaa.com/search/result/?q={query}",
        "meesho": "https://www.meesho.com/search?q={query}",
        "snapdeal": "https://www.snapdeal.com/search?keyword={query}",
        "shopclues": "https://www.shopclues.com/search?q={query}",
        "firstcry": "https://www.firstcry.com/search?q={query}",
        "pepperfry": "https://www.pepperfry.com/site_product/search?q={query}",
        "urbanladder": "https://www.urbanladder.com/products/search?utf8=%E2%9C%93&keywords={query}",
        "lenskart": "https://www.lenskart.com/search?q={query}",
        "purplle": "https://www.purplle.com/search?q={query}",
        "tira": "https://www.tirabeauty.com/products/?q={query}",
        "decathlon": "https://www.decathlon.in/search?query={query}",
        "blingqueen": "https://blingqueen.in/search?q={query}",
        "bling queen": "https://blingqueen.in/search?q={query}",
        "jewelpanda": "https://www.jewelpanda.com/search?q={query}",
        "jewel panda": "https://www.jewelpanda.com/search?q={query}",
        "boat": "https://www.boat-lifestyle.com/search?q={query}",
        "noise": "https://www.gonoise.com/search?q={query}",
        "samsung": "https://www.samsung.com/in/search/?searchvalue={query}",
        "vivo": "https://shop.vivo.com/in/sp/search?searchKey={query}",
        "oppo": "https://www.oppo.com/in/search/?q={query}",
        "oneplus": "https://www.oneplus.in/search?keyword={query}",
        "xiaomi": "https://www.mi.com/in/search/{query}",
        "mi.com": "https://www.mi.com/in/search/{query}",
        "realme": "https://buy.realme.com/in/search?k={query}",
        "iqoo": "https://shop.iqoo.com/in/sp/search?searchKey={query}",
        "apple": "https://www.apple.com/in/search/{query}",
        "asus": "https://in.store.asus.com/catalogsearch/result/?q={query}",
        "lenovo": "https://www.lenovo.com/in/en/search?fq=&text={query}",
        "hp": "https://www.hp.com/in-en/shop/catalogsearch/result/?q={query}",
        "dell": "https://www.dell.com/en-in/search/{query}",
        "robu": "https://robu.in/?s={query}&post_type=product",
        "mdcomputers": "https://mdcomputers.in/index.php?category_id=0&search={query}&submit_search=&route=product%2Fsearch",
        "vedant": "https://www.vedantcomputers.com/index.php?route=product/search&search={query}",
        "primeabgb": "https://www.primeabgb.com/?s={query}&post_type=product",
        "pcstudio": "https://www.pcstudio.in/?s={query}&post_type=product",
        "elitehubs": "https://elitehubs.com/search?q={query}",
        "clarion": "https://shop.clarioncomputers.in/?s={query}&post_type=product",
        "itdepot": "https://www.theitdepot.com/search.html?keywords={query}",
        "electronicscomp": "https://www.electronicscomp.com/index.php?route=product/search&search={query}",
        "zepto": "https://www.zeptonow.com/search?q={query}",
        "blinkit": "https://blinkit.com/s/?q={query}",
        "swiggy": "https://www.swiggy.com/instamart/search?custom_back=true&query={query}",
        "instamart": "https://www.swiggy.com/instamart/search?custom_back=true&query={query}",
        "bigbasket": "https://www.bigbasket.com/ps/?q={query}",
        "robokits": "https://robokits.co.in/index.php?main_page=advanced_search_result&search_in_description=1&keyword={query}",
        "roboticsdna": "https://roboticsdna.in/search?q={query}",
        "kitsguru": "https://kitsguru.com/search?q={query}",
        "robocraze": "https://robocraze.com/search?q={query}",
        "thingbits": "https://www.thingbits.in/search?q={query}",
        "silverline": "https://www.silverlineelectronics.in/search?q={query}",
        "sunfounder": "https://www.sunfounder.com/search?q={query}",
        "elecrow": "https://www.elecrow.com/catalogsearch/result/?q={query}",
        "ubuy": "https://www.ubuy.co.in/search/?q={query}",
        "digikey": "https://www.digikey.in/en/products/result?keywords={query}",
        "mouser": "https://www.mouser.in/c/?q={query}",
        "element14": "https://in.element14.com/search?st={query}",
        "bookswagon": "https://www.bookswagon.com/search-books/{query}",
        "crossword": "https://www.crossword.in/pages/search-results-page?q={query}",
        "aptronix": "https://www.aptronixindia.com/search?type=product&q={query}",
        "sangeetha": "https://www.sangeethamobiles.com/search?q={query}",
        "unicorn": "https://shop.unicorncare.in/search?q={query}",
        "imagine": "https://www.imagineonline.store/search?q={query}"
    }

    MERCHANT_SITE_DOMAINS = {
        "amazon": "amazon.in",
        "flipkart": "flipkart.com",
        "croma": "croma.com",
        "reliance": "reliancedigital.in",
        "vijaysales": "vijaysales.com",
        "vijay sales": "vijaysales.com",
        "tatacliq": "tatacliq.com",
        "tata cliq": "tatacliq.com",
        "jiomart": "jiomart.com",
        "myntra": "myntra.com",
        "ajio": "ajio.com",
        "nykaa": "nykaa.com",
        "tira": "tirabeauty.com",
        "purplle": "purplle.com",
        "meesho": "meesho.com",
        "snapdeal": "snapdeal.com",
        "shopclues": "shopclues.com",
        "firstcry": "firstcry.com",
        "decathlon": "decathlon.in",
        "blingqueen": "blingqueen.in",
        "bling queen": "blingqueen.in",
        "jewelpanda": "jewelpanda.com",
        "jewel panda": "jewelpanda.com",
        "boat": "boat-lifestyle.com",
        "noise": "gonoise.com",
        "samsung": "samsung.com",
        "vivo": "vivo.com",
        "oppo": "oppo.com",
        "oneplus": "oneplus.in",
        "xiaomi": "mi.com",
        "mi.com": "mi.com",
        "realme": "realme.com",
        "iqoo": "iqoo.com",
        "apple": "apple.com",
        "asus": "asus.com",
        "lenovo": "lenovo.com",
        "hp": "hp.com",
        "dell": "dell.com",
        "puma": "puma.com",
        "nike": "nike.com",
        "adidas": "adidas.co.in",
        "robu": "robu.in",
        "mdcomputers": "mdcomputers.in",
        "vedant": "vedantcomputers.com",
        "primeabgb": "primeabgb.com",
        "pcstudio": "pcstudio.in",
        "elitehubs": "elitehubs.com",
        "clarion": "clarioncomputers.in",
        "itdepot": "theitdepot.com",
        "electronicscomp": "electronicscomp.com",
        "robokits": "robokits.co.in",
        "roboticsdna": "roboticsdna.in",
        "kitsguru": "kitsguru.com",
        "robocraze": "robocraze.com",
        "thingbits": "thingbits.in",
        "silverline": "silverlineelectronics.in",
        "silverlineelectronics": "silverlineelectronics.in",
        "digikey": "digikey.in",
        "mouser": "mouser.in",
        "element14": "element14.com",
        "ubuy": "ubuy.co.in",
        "zepto": "zeptonow.com",
        "blinkit": "blinkit.com",
        "swiggy": "swiggy.com",
        "instamart": "swiggy.com",
        "bigbasket": "bigbasket.com",
        "lenskart": "lenskart.com",
        "pepperfry": "pepperfry.com",
        "urbanladder": "urbanladder.com",
        "urban ladder": "urbanladder.com",
        "bookswagon": "bookswagon.com",
        "crossword": "crossword.in",
        "aptronix": "aptronixindia.com",
        "sangeetha": "sangeethamobiles.com",
        "sangeetha mobiles": "sangeethamobiles.com",
        "unicorn": "unicorncare.in",
        "imagine": "imagineonline.store",
    }

    PLATFORM_DOMAIN_TO_NAME = {
        "amazon.in": "Amazon.in",
        "amazon.com": "Amazon.com",
        "flipkart.com": "Flipkart",
        "croma.com": "Croma",
        "reliancedigital.in": "Reliance Digital",
        "myntra.com": "Myntra",
        "ajio.com": "Ajio",
        "nykaa.com": "Nykaa",
        "tirabeauty.com": "Tira",
        "purplle.com": "Purplle",
        "tatacliq.com": "Tata CLiQ",
        "jiomart.com": "JioMart",
        "meesho.com": "Meesho",
        "vijaysales.com": "Vijay Sales",
        "snapdeal.com": "Snapdeal",
        "robu.in": "Robu.in",
        "robocraze.com": "Robocraze",
        "electronicscomp.com": "ElectronicsComp",
        "thingbits.in": "Thingbits",
        "silverlineelectronics.in": "Silverline Electronics",
        "mdcomputers.in": "MDComputers",
        "vedantcomputers.com": "Vedant Computers",
        "primeabgb.com": "PrimeABGB",
        "elitehubs.com": "EliteHubs",
        "aptronixindia.com": "Aptronix",
        "sangeetha.com": "Sangeetha Mobiles",
        "sangeethamobiles.com": "Sangeetha Mobiles",
        "element14.com": "element14 India",
    }

    MARKETPLACE_SELLER_TO_PLATFORM = {
        # Known Amazon India third-party marketplace sellers
        "appario": "Amazon.in",
        "cocoblu": "Amazon.in",
        "clicktech": "Amazon.in",
        "cloudtail": "Amazon.in",
        "darshita etel": "Amazon.in",
        "darshita electronics": "Amazon.in",
        "etrade online": "Amazon.in",
        "rk world infocom": "Amazon.in",
        "electronics bazaar": "Amazon.in",
        "kay kay overseas": "Amazon.in",
        "stpl exclusive": "Amazon.in",
        "dawntech": "Amazon.in",
        "vretail": "Amazon.in",
        "greenmobiles": "Amazon.in",
        "rocket kommerce": "Amazon.in",
        "thegiftkart": "Amazon.in",
        # Known Flipkart third-party marketplace sellers
        "supercomnet": "Flipkart",
        "retailnet": "Flipkart",
        "mpdsleretail": "Flipkart",
        "tbl online": "Flipkart",
        "svperipherals": "Flipkart",
        "omnitechretail": "Flipkart",
        "truecomretail": "Flipkart",
        "btpld": "Flipkart",
        "vision star": "Flipkart",
        "buzzindia": "Flipkart",
        "indiflashmart": "Flipkart",
        "flashtech retail": "Flipkart",
        "treasure hauler": "Flipkart",
        "shreyash retail": "Flipkart",
        "wizrob": "Flipkart",
        "corseca": "Flipkart",
    }

    THIRD_PARTY_AGGREGATOR_DOMAINS = (
        "amazon.", "flipkart.", "croma.", "reliancedigital.", "myntra.",
        "ajio.", "nykaa.", "meesho.", "tatacliq.", "jiomart.", "snapdeal.",
        "vijaysales.", "indiamart.", "tradeindia.", "justdial.",
        "91mobiles.", "smartprix.", "mysmartprice.", "gadgets360.", "pricebaba.",
    )

    @classmethod
    def _extract_unwrapped_host(cls, raw_link: Optional[str]) -> str:
        """Returns the normalized destination hostname, unwrapping Google redirect links if present."""
        if not raw_link or not isinstance(raw_link, str):
            return ""
        candidate = raw_link.strip()
        try:
            parsed = urllib.parse.urlparse(candidate)
            host = (parsed.netloc or "").lower().lstrip("www.")
            if "google." in host or "googleusercontent." in host:
                qs = urllib.parse.parse_qs(parsed.query)
                for param in ("url", "q", "adurl", "destination"):
                    if param in qs and qs[param]:
                        val = urllib.parse.unquote(qs[param][0])
                        if val.startswith(("http://", "https://")) and "google." not in val.lower():
                            return (urllib.parse.urlparse(val).netloc or "").lower().lstrip("www.")
            return host
        except Exception:
            return ""

    @classmethod
    def normalize_merchant_name(cls, merchant: str, raw_link: Optional[str] = None) -> str:
        """Normalizes third-party marketplace sellers (e.g. Appario Retail, SuperComNet) to their parent platform."""
        raw_merchant = (merchant or "").strip()
        m_lower = raw_merchant.lower()

        # 1. Parent platform from destination URL takes highest precedence
        host = cls._extract_unwrapped_host(raw_link)
        if host:
            for dom, platform_name in cls.PLATFORM_DOMAIN_TO_NAME.items():
                if host == dom or host.endswith("." + dom):
                    return platform_name

        # 2. Explicit marketplace attribution in seller string (e.g. "Appario via Amazon.in")
        if re.search(r'\bamazon(?:\.in|\.com)?\b', m_lower):
            return "Amazon.in" if ".com" not in m_lower else "Amazon.com"
        if re.search(r'\bflipkart(?:\.com)?\b', m_lower):
            return "Flipkart"

        # 3. Known third-party marketplace seller names
        m_compact = re.sub(r'[^a-z0-9]', '', m_lower)
        for seller_key, platform_name in cls.MARKETPLACE_SELLER_TO_PLATFORM.items():
            key_compact = re.sub(r'[^a-z0-9]', '', seller_key)
            if seller_key in m_lower or (key_compact and key_compact in m_compact):
                return platform_name

        return raw_merchant or "Online Store"

    @classmethod
    def is_trusted_merchant(cls, merchant: str, raw_link: Optional[str] = None) -> bool:
        """
        Returns True ONLY if the merchant belongs to a verified Indian/brand retailer.
        Security rules:
        - If an external destination hostname is present (and is not a google redirect),
          trust is decided STRICTLY by the hostname in TRUSTED_RETAILER_DOMAINS (never by
          falling back to the merchant display name, which prevents brand-impersonation phishing
          like merchant='Flipkart' on 'flipkart-clearance-loot.xyz').
        - When only a merchant name is available (no external host), use strict whole-word
          boundary matching so 2-letter keys like 'hp' never match 'TechPlanet'.
        """
        host = cls._extract_unwrapped_host(raw_link)
        if host and "google." not in host and "googleusercontent." not in host:
            if host == "duckduckgo.com" or host.endswith(".duckduckgo.com"):
                return False
            for dom in TRUSTED_RETAILER_DOMAINS:
                if host == dom or host.endswith("." + dom):
                    return True
            # External host is present and NOT in TRUSTED_RETAILER_DOMAINS -> NEVER trust via display name!
            return False

        # No external destination host available: check merchant display name using strict word boundaries
        m_lower = (merchant or "").lower().strip()
        if not m_lower:
            return False
        for key in cls.MERCHANT_SITE_DOMAINS.keys():
            k = key.lower().strip()
            if not k:
                continue
            if re.search(r'\b' + re.escape(k) + r'\b', m_lower):
                return True
        for dom, pname in cls.PLATFORM_DOMAIN_TO_NAME.items():
            if re.search(r'\b' + re.escape(pname.lower()) + r'\b', m_lower) or re.search(r'\b' + re.escape(dom) + r'\b', m_lower):
                return True
        return False

    @classmethod
    def is_safe_merchant_offer(
        cls,
        merchant: str,
        raw_link: Optional[str],
        item_price: int,
        current_price: int,
        query_title: str = "",
        item_title: str = "",
    ) -> bool:
        """
        Fraud & 'Too Good To Be True' Guard for Compare and Shopping Search:
        - Blocks brand-impersonation phishing domains (e.g. 'Flipkart' on '*.xyz').
        - Blocks unresolved duckduckgo.com wrappers for unverified merchants.
        - Blocks suspicious scam TLDs, scammy storefront names, IP hosts, and myshopify clones.
        - Blocks refurbished/used/rental sellers when comparing a new product.
        - Applies a strict tiered price floor so unverified websites with unbelievably cheap
          prices (>20-28% cheaper than current store) are never shown as 'Best Deal'.
        """
        m_lower = (merchant or "").lower().strip()
        link_lower = (raw_link or "").lower().strip()
        host = cls._extract_unwrapped_host(raw_link)

        # 0. Block USD / coupon-spam headlines (e.g. "Mastercard $100 OFF") and grocery domains for electronics
        if item_title and re.search(r'(?:\$\s*\d+|\bUSD\b|\bmastercard\b.*\boff\b|\bcoupon\s*code\b|\bpromo\s*code\b)', item_title, re.IGNORECASE):
            return False
        if query_title and any(g in m_lower or g in host for g in ("bigbasket", "blinkit", "zeptonow", "zepto", "instamart")):
            if re.search(r'\b(?:iphone|smartphone|laptop|macbook|rtx|gaming\s*pc|raspberry\s*pi|monitor|television|smart\s*tv|earbuds?|earphones?|headphones?|airpods?|tws|smartwatch|soundbar|speakers?)\b', query_title, re.IGNORECASE):
                return False

        # 1. Block B2B lead directories, foreign US stores, price-tracker aggregators & 2x import/refurb resellers
        b2b_dirs = ("aajjo", "indiamart", "india mart", "tradeindia", "trade india", "alibaba", "exportersindia")
        if any(b in m_lower or b in link_lower for b in b2b_dirs):
            return False
        if any(us_m in m_lower for us_m in FOREIGN_US_MERCHANTS):
            return False
        for blocked in BLOCKED_AGGREGATOR_AND_RESELLER_DOMAINS:
            blocked_base = blocked.split('.')[0]
            if (host and (host == blocked or host.endswith("." + blocked))) or blocked in link_lower or re.search(r'\b' + re.escape(blocked_base) + r'\b', m_lower):
                return False

        # 2. Block refurbished/second-hand/rental merchants when comparing a new product
        if query_title and not REFURBISHED_OR_RENTAL_REGEX.search(query_title):
            if REFURBISHED_OR_RENTAL_REGEX.search(m_lower) or REFURBISHED_OR_RENTAL_REGEX.search(host) or REFURBISHED_OR_RENTAL_REGEX.search(item_title or ""):
                return False

        # 2b. Reject unresolved duckduckgo.com wrappers (which hide unverified/scam destinations)
        if host == "duckduckgo.com" or host.endswith(".duckduckgo.com"):
            return False

        trusted = cls.is_trusted_merchant(merchant, raw_link)

        if not trusted:
            # 3. Reject raw IP hosts, high-risk scam TLDs, excessive hyphens, or scammy names
            if host:
                if re.match(r'^\d{1,3}(?:\.\d{1,3}){3}$', host):
                    return False
                if any(host.endswith(tld) for tld in HIGH_RISK_SCAM_TLDS):
                    return False
                if host.count("-") >= 3:
                    return False
            if SCAM_MERCHANT_REGEX.search(m_lower) or SCAM_MERCHANT_REGEX.search(host):
                return False

            # 4. Strict 'too good to be true' price floor for unverified merchants
            if current_price and current_price > 40 and item_price > 0:
                min_ratio = 0.82 if current_price >= 5000 else 0.85
                if item_price < (current_price * min_ratio):
                    return False
        else:
            # Trusted verified retailer: allow genuine lower prices when scalper baseline is detected,
            # otherwise block absurd <40% accessory/dummy mislistings
            if current_price and current_price > 40 and item_price > 0:
                if item_price < (current_price * 0.40):
                    return False

        # 5. Category collision guard for discovery/chat offers (e.g., Android tablet must never match Raspberry Pi Zero 2 W)
        if query_title and item_title:
            qt_l = query_title.lower()
            it_l = item_title.lower()
            sbc_kws = ('raspberry pi', 'pi zero', 'pi 5', 'pi 4', 'pi 3', 'pi pico', 'arduino', 'esp32', 'esp8266', 'nodemcu', 'microcontroller', 'jetson')
            non_sbc_kws = ('tablet', 'android tablet', 'ipad', 'galaxy tab', 'smartphone', 'mobile phone', 'laptop', 'notebook', 'smart tv', 'television')
            if any(k in qt_l for k in sbc_kws):
                if any(re.search(r'\b' + re.escape(nk) + r'\b', it_l) for nk in non_sbc_kws) and not any(k in it_l for k in sbc_kws):
                    return False

        return True

    @classmethod
    def _url_matches_merchant(cls, url: str, merchant: str, target_domain: Optional[str]) -> bool:
        """Ensures an organic search URL genuinely belongs to the target merchant (preventing Amazon/Flipkart domain bleed)."""
        host = cls._extract_unwrapped_host(url)
        if not host or "google." in host or "googleusercontent." in host:
            return False

        if target_domain:
            td = target_domain.lower().lstrip("www.")
            return host == td or host.endswith("." + td)

        # No known target_domain: prevent third-party marketplaces or price aggregators from hijacking D2C/brand merchants
        m_lower = (merchant or "").lower().strip()
        m_compact = re.sub(r'[^a-z0-9]', '', m_lower)
        for agg in cls.THIRD_PARTY_AGGREGATOR_DOMAINS:
            agg_base = agg.rstrip(".")
            if agg in host and agg_base not in m_compact:
                return False

        # Require at least one meaningful merchant token (or compact merchant slug) in the host
        stop = {"india", "online", "store", "shop", "official", "retail", "pvt", "ltd", "private", "limited", "the", "and"}
        tokens = [t for t in re.findall(r'[a-z0-9]{3,}', m_lower) if t not in stop]
        host_compact = re.sub(r'[^a-z0-9]', '', host)
        if tokens:
            return any(tok in host_compact for tok in tokens)
        return bool(m_compact and len(m_compact) >= 3 and m_compact in host_compact)

    @classmethod
    def _is_direct_product_url(cls, url: str) -> bool:
        if not url or not (url.startswith("http://") or url.startswith("https://")):
            return False
        u_lower = url.lower()
        if "google." in u_lower or "googleusercontent." in u_lower or "duckduckgo.com" in u_lower:
            return False
        try:
            parsed = urllib.parse.urlparse(u_lower)
            host = (parsed.netloc or "").lstrip("www.")
            path = (parsed.path or "").rstrip("/")
            query = parsed.query or ""
        except Exception:
            return False

        # Bare homepages are never direct product pages
        if not path or path == "/":
            return False

        # Explicit search / category / browse paths
        search_markers = (
            "/search", "/s?", "/search-books/", "/q/", "/pr?", "/b?", "/c/",
            "/category/", "/categories/", "/collections/", "/catalogsearch",
            "searchcategory=", "submit_search", "searchkey=", "searchvalue=",
            "route=product/search", "route=product%2fsearch", "post_type=product&s="
        )
        if any(s in u_lower for s in search_markers) or re.search(r'(?:^|&)(?:q|k|s|text|keyword|keywords)=', query):
            if not re.search(r'/(?:dp|p|gp/product|products?|item|pd|prn|pn|buy)/[a-z0-9_-]+', path):
                return False

        # Strict product-page verification for major Indian retailers
        if "amazon." in host:
            return bool(re.search(r'/(?:dp|gp/product)/[a-z0-9]{8,}', path))
        if "flipkart.com" in host:
            return bool("/p/" in path or "pid=" in query)
        if "croma.com" in host:
            return bool(re.search(r'/p/\d+', path))
        if "reliancedigital.in" in host:
            return bool(re.search(r'/p/\d+|/product/', path))
        if "myntra.com" in host:
            return bool(re.search(r'/\d+/buy(?:$|[/?])', path))
        if "ajio.com" in host:
            return bool("/p/" in path)
        if "nykaa.com" in host:
            return bool(re.search(r'/p/\d+', path))
        if "tatacliq.com" in host:
            return bool("/p-mp" in path or "/p/" in path)
        if "jiomart.com" in host or "meesho.com" in host:
            return bool("/p/" in path)
        if "vijaysales.com" in host:
            return bool("/p/" in path or re.search(r'-\d+$', path))

        return True

    @classmethod
    def build_direct_store_url(cls, merchant: str, product_title: str, raw_link: Optional[str] = None) -> DirectUrl:
        merchant_clean = (merchant or "").lower().strip()
        sanitized_title = cls._clean_search_query(product_title or '') or re.sub(r'[\r\n\t]+', ' ', product_title or '').strip()
        encoded_title = urllib.parse.quote_plus(sanitized_title)

        if raw_link:
            if "google." in raw_link or "googleusercontent." in raw_link:
                try:
                    parsed = urllib.parse.urlparse(raw_link)
                    qs = urllib.parse.parse_qs(parsed.query)
                    for param in ["url", "q", "adurl", "destination"]:
                        if param in qs and qs[param]:
                            target_val = urllib.parse.unquote(qs[param][0])
                            if (target_val.startswith("http://") or target_val.startswith("https://")) and "google." not in target_val:
                                is_search = not cls._is_direct_product_url(target_val)
                                return DirectUrl(target_val, is_search_url=is_search)
                except Exception:
                    pass
            elif raw_link.startswith("http://") or raw_link.startswith("https://"):
                is_search = not cls._is_direct_product_url(raw_link)
                return DirectUrl(raw_link, is_search_url=is_search)

        normalized_merchant = re.sub(r'[^a-z0-9]', '', merchant_clean)
        for pattern_key, pattern_url in cls.MERCHANT_SEARCH_PATTERNS.items():
            clean_key = re.sub(r'[^a-z0-9]', '', pattern_key)
            if pattern_key in merchant_clean or (clean_key and clean_key in normalized_merchant):
                return DirectUrl(pattern_url.format(query=encoded_title), is_search_url=True)

        domain_match = re.search(r'([a-z0-9-]+(?:\.[a-z0-9-]+)*(?:\.(?:com|in|co\.in|org|net|store|tech|io|co|shop|me|biz|edu)))', merchant_clean)
        if domain_match:
            clean_domain = domain_match.group(1).lstrip("www.")
            return DirectUrl(f"https://www.{clean_domain}/search?q={encoded_title}", is_search_url=True)

        if normalized_merchant:
            encoded_m = urllib.parse.quote_plus(merchant.strip())
            return DirectUrl(f"https://duckduckgo.com/?q=%5C{encoded_m}+{encoded_title}", is_search_url=False)

        return DirectUrl(f"https://www.amazon.in/s?k={encoded_title}", is_search_url=True)

    @classmethod
    def _url_slug_matches_product(cls, query_title: str, url: str) -> bool:
        """Verifies that a resolved product URL slug does not swap to a wrong variant tier (Pro/Plus/Max/Ultra) or model number."""
        if not query_title or not url:
            return True
        try:
            path = urllib.parse.urlparse(url).path or ""
        except Exception:
            return True
        slug_text = _normalize_match_text(path).lower()
        if not slug_text:
            return True
        q_norm = _normalize_match_text(query_title).lower()

        # 1. Variant tier & Compute Module form-factor check on URL slug (e.g. /apple-iphone-15-pro or compute-module-5 slug)
        if _has_compute_module_token(q_norm) != _has_compute_module_token(slug_text):
            return False
        q_tiers = {t for t in VARIANT_TIER_TOKENS if re.search(r'\b' + t + r'\b', q_norm)}
        slug_tiers = {t for t in VARIANT_TIER_TOKENS if re.search(r'\b' + t + r'\b', slug_text)}
        if slug_tiers - q_tiers:
            return False

        # 2. Model number / generation check on URL slug (e.g. 250-g9 must fail for HP 240 G9; pi-4 must fail for pi-5)
        q_meta = _extract_brand_and_model_tokens(q_norm)
        slug_meta = _extract_brand_and_model_tokens(slug_text)
        if q_meta["model_codes"] and slug_meta["model_codes"]:
            for code in q_meta["model_codes"][:2]:
                if re.match(r'^\d{3,4}$', code):
                    slug_nums = [c for c in slug_meta["model_codes"] if re.match(r'^\d{3,4}$', c)]
                    if slug_nums and code not in slug_nums:
                        return False

        gen_pattern = r'\b(?:pi[\s\-_+]*\d+|iphone[\s\-_+]*\d+|s[\s\-_+]*\d{2}|x[\s\-_+]*\d{2,3}|rtx[\s\-_+]*\d{4}|gtx[\s\-_+]*\d{4})\b'
        gen_q = re.findall(gen_pattern, q_norm)
        gen_slug = re.findall(gen_pattern, slug_text)
        if gen_q and gen_slug and re.sub(r'[\s\-_+]+', '', gen_q[0]) != re.sub(r'[\s\-_+]+', '', gen_slug[0]):
            return False

        suffix_model_pat = r'\b(?:oneplus|pixel|iphone|xiaomi|redmi|poco|realme|iqoo|vivo|oppo|nothing|moto|motorola|galaxy\s*[aszm])\s+(\d{1,2}[a-z]?)\b'
        sm_q = re.findall(suffix_model_pat, q_norm)
        sm_slug = re.findall(suffix_model_pat, slug_text)
        if sm_q and sm_slug and sm_q[0] != sm_slug[0]:
            return False

        # 3. Memory/storage capacity mismatch check on URL slug (e.g. 4gb-ram slug must fail for 8GB Pi 5; 256gb slug fails for 128GB phone)
        cap_pat = r'\b(1|2|4|8|16|32|64|128|256|512|1024)\s*gb\b|\b([124])\s*tb\b'
        q_caps = {f"{a or b}{'tb' if b else 'gb'}" for (a, b) in re.findall(cap_pat, q_norm)}
        slug_caps = {f"{a or b}{'tb' if b else 'gb'}" for (a, b) in re.findall(cap_pat, slug_text)}
        if len(q_caps) == 1 and slug_caps and not (q_caps & slug_caps):
            return False

        return True

    @classmethod
    async def _post_serper(
        cls,
        url: str,
        payload: Dict[str, Any],
        client: Optional[httpx.AsyncClient] = None,
        timeout: float = 5.0,
    ) -> Optional[httpx.Response]:
        """Calls Serper API with cooldown & automatic fallback key rotation when primary fails or returns 400/402/429."""
        keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
        if not keys:
            return None

        own_client = False
        if client is None:
            client = httpx.AsyncClient(timeout=timeout)
            own_client = True
        last_resp = None
        try:
            for idx, api_key in enumerate(keys):
                try:
                    resp = await client.post(
                        url,
                        headers={"X-API-KEY": api_key, "Content-Type": "application/json"},
                        json=payload,
                    )
                except (httpx.TimeoutException, httpx.RequestError) as exc:
                    if idx + 1 < len(keys):
                        logger.warning(f"Serper key #{idx + 1} failed ({type(exc).__name__}); rotating to fallback Serper key.")
                        continue
                    raise
                last_resp = resp
                if resp.status_code == 200:
                    return resp
                should_rotate = resp.status_code in (400, 402, 429) or resp.status_code in (401, 403) or (500 <= resp.status_code < 600)
                if should_rotate and idx + 1 < len(keys):
                    logger.warning(f"Serper key #{idx + 1} returned HTTP {resp.status_code}; rotating to fallback Serper key.")
                    continue
                return resp
        finally:
            if own_client:
                await client.aclose()
        return last_resp

    @staticmethod
    async def _gather_cancellable(coros, timeout: Optional[float] = None, default=None):
        """Runs coroutines concurrently using asyncio.wait with clean cancellation & exception draining (zero _GatheringFuture warnings)."""
        tasks = [asyncio.create_task(c) for c in coros]
        if not tasks:
            return []
        try:
            done, pending = await asyncio.wait(tasks, timeout=timeout)
            if pending:
                for t in pending:
                    t.cancel()
                await asyncio.wait(pending)
                for t in tasks:
                    if t.done() and not t.cancelled():
                        t.exception()
                if default is not None:
                    return default
            results = []
            for t in tasks:
                if t.cancelled():
                    results.append(asyncio.CancelledError())
                else:
                    exc = t.exception()
                    results.append(exc if exc is not None else t.result())
            return results
        except asyncio.CancelledError:
            for t in tasks:
                if not t.done():
                    t.cancel()
            await asyncio.wait(tasks)
            for t in tasks:
                if t.done() and not t.cancelled():
                    t.exception()
            raise

    @classmethod
    async def resolve_exact_product_url(
        cls,
        merchant: str,
        product_title: str,
        raw_link: Optional[str] = None,
        client: Optional[httpx.AsyncClient] = None
    ) -> DirectUrl:
        initial = cls.build_direct_store_url(merchant, product_title, raw_link=raw_link)
        if not initial.is_search_url and "duckduckgo.com" not in str(initial) and "google." not in str(initial):
            return initial

        clean_title = cls._clean_search_query(product_title, preserve_variant_specs=True) or product_title
        merchant_clean = (merchant or "").lower().strip()
        normalized_merchant = re.sub(r'[^a-z0-9]', '', merchant_clean)

        target_domain = None
        for key, dom in cls.MERCHANT_SITE_DOMAINS.items():
            clean_k = re.sub(r'[^a-z0-9]', '', key)
            if key in merchant_clean or (clean_k and clean_k in normalized_merchant):
                target_domain = dom
                break

        if not target_domain:
            dom_m = re.search(r'([a-z0-9-]+(?:\.[a-z0-9-]+)*(?:\.(?:com|in|co\.in|org|net|store|tech|io|co|shop|me|biz)))', merchant_clean)
            if dom_m:
                target_domain = dom_m.group(1).lstrip("www.")

        search_q = f"site:{target_domain} {clean_title}" if target_domain else f'"{merchant}" {clean_title} official store India'

        own_client = False
        if client is None:
            client = httpx.AsyncClient(timeout=3.0)
            own_client = True

        try:
            resp = await cls._post_serper(
                "https://google.serper.dev/search",
                {"q": search_q, "gl": "in", "hl": "en", "num": 8},
                client=client,
            )
            if resp is not None and resp.status_code == 200:
                organic = resp.json().get("organic", [])
                for org in organic:
                    link = org.get("link", "")
                    org_title = org.get("title", "")
                    if not link or "google." in link.lower():
                        continue
                    if not cls._url_matches_merchant(link, merchant, target_domain):
                        continue
                    if (
                        cls._is_direct_product_url(link)
                        and is_valid_match(clean_title, org_title, 0, 0)
                        and cls._url_slug_matches_product(clean_title, link)
                    ):
                        return DirectUrl(link, is_search_url=False)


        except Exception as e:
            logger.debug(f"Organic deep link resolution skipped for {merchant}: {e}")
        finally:
            if own_client:
                await client.aclose()

        return initial

    @staticmethod
    def _extract_snippet_price(text: str, min_price: int = 40, max_price: int = 0) -> int:
        """Extracts a real selling INR price from search title/snippet text while ignoring EMI/discount numbers."""
        if not text:
            return 0
        # Prefer explicit GST-inclusive total if present (e.g. "Rs. 16,950.00 + GST Rs. 20,001.00 Incl. GST")
        gst_m = re.search(r'(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d{1,2})?)\s*(?:Incl\.?\s*GST|Inclusive\s+of\s+all\s+taxes)', text, re.IGNORECASE)
        if gst_m:
            try:
                pv = int(round(float(gst_m.group(1).replace(',', ''))))
                if pv >= min_price and (max_price <= 0 or pv <= max_price):
                    return pv
            except Exception:
                pass
        cleaned = re.sub(
            r'\b(?:no\s*cost\s*)?emi\s*(?:from|starts?|at)?\s*(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?(?:\s*(?:/mo|per\s*month))?',
            ' ',
            text,
            flags=re.IGNORECASE,
        )
        cleaned = re.sub(
            r'\b(?:save|save\s*up\s*to|cashback|instant\s*discount|discount|coupon)\s*(?:up\s*to|of)?\s*(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?',
            ' ',
            cleaned,
            flags=re.IGNORECASE,
        )
        matches = re.findall(r'(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d{1,2})?)', cleaned, re.IGNORECASE)
        for m in matches:
            try:
                pv = int(round(float(m.replace(',', ''))))
                if pv >= min_price and (max_price <= 0 or pv <= max_price):
                    return pv
            except Exception:
                continue
        return 0

    @classmethod
    async def _fetch_live_price_from_direct_url(cls, url: str) -> int:
        """Fetches structured live INR price (JSON-LD / meta tags) from a trusted direct merchant URL."""
        host = cls._extract_unwrapped_host(url)
        if not host or not any(host == d or host.endswith("." + d) for d in TRUSTED_RETAILER_DOMAINS):
            return 0
        # Large WAF/SPA marketplaces block raw httpx HTML scrapes cleanly
        if any(b in host for b in ("amazon.", "flipkart.", "myntra.", "ajio.")):
            return 0
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept-Language": "en-IN,en;q=0.9",
        }
        try:
            async with httpx.AsyncClient(headers=headers, timeout=2.2, follow_redirects=True) as client:
                resp = await client.get(url)
                if resp.status_code != 200 or not resp.text:
                    return 0
                html = resp.text
                if len(html) > 600_000:
                    html = html[:600_000]
                soup = BeautifulSoup(html, "html.parser")

                # 1. JSON-LD Product offers price (skip explicitly OutOfStock offers)
                for sc in soup.select('script[type="application/ld+json"]')[:8]:
                    raw = (sc.string or sc.get_text() or "").strip()
                    if not raw or ('"Offer' not in raw and '"Product"' not in raw and '"price"' not in raw):
                        continue
                    try:
                        data = json.loads(raw)
                    except Exception:
                        continue
                    stack = data if isinstance(data, list) else [data]
                    while stack:
                        node = stack.pop(0)
                        if isinstance(node, list):
                            stack.extend(node)
                            continue
                        if not isinstance(node, dict):
                            continue
                        if "@graph" in node and isinstance(node["@graph"], list):
                            stack.extend(node["@graph"])
                        offers = node.get("offers")
                        if offers:
                            offer_list = offers if isinstance(offers, list) else [offers]
                            for off in offer_list:
                                if not isinstance(off, dict):
                                    continue
                                avail = str(off.get("availability", ""))
                                if avail and "outofstock" in avail.lower():
                                    return 0
                                curr = str(off.get("priceCurrency", "") or "").upper()
                                if curr and curr not in ("INR", "RS", "₹"):
                                    continue
                                raw_p = off.get("price") or off.get("lowPrice")
                                if raw_p is not None:
                                    try:
                                        pv = int(round(float(re.sub(r'[^\d.]', '', str(raw_p)))))
                                        if pv >= 40:
                                            return pv
                                    except Exception:
                                        pass

                # 2. Meta tags (product:price:amount / og:price:amount / itemprop="price")
                for sel, attr in (
                    ('meta[property="product:price:amount"]', "content"),
                    ('meta[property="og:price:amount"]', "content"),
                    ('meta[itemprop="price"]', "content"),
                    ('[itemprop="price"]', "content"),
                ):
                    el = soup.select_one(sel)
                    if el:
                        raw_v = el.get(attr) or el.get_text(strip=True)
                        if raw_v:
                            try:
                                pv = int(round(float(re.sub(r'[^\d.]', '', str(raw_v)))))
                                if pv >= 40:
                                    return pv
                            except Exception:
                                pass

                # 3. Storefront primary selling price elements (ignore <del> MRP)
                for sel in (
                    '.summary .price ins .woocommerce-Price-amount',
                    '.summary .price .woocommerce-Price-amount',
                    'p.price ins .woocommerce-Price-amount',
                    'p.price .woocommerce-Price-amount',
                    '.product-single__price',
                    '.price-item--sale',
                    '.price-item--regular',
                ):
                    el = soup.select_one(sel)
                    if el and not el.find_parent('del'):
                        txt = el.get_text(" ", strip=True)
                        m = re.search(r'(?:₹|Rs\.?|INR)?\s*([\d,]+(?:\.\d{1,2})?)', txt, re.IGNORECASE)
                        if m:
                            try:
                                pv = int(round(float(m.group(1).replace(',', ''))))
                                if pv >= 40:
                                    return pv
                            except Exception:
                                pass
        except Exception as exc:
            logger.debug(f"Live direct URL price fetch skipped for {url}: {exc}")
        return 0

    @classmethod
    def _compute_effective_reference_price(
        cls,
        title: str,
        current_price: int,
        shopping_items: List[Dict[str, Any]],
        current_store: str = "",
        clean_title: Optional[str] = None,
    ) -> int:
        """
        Detects scalper / inflated current listings (e.g. Raspberry Pi 4 listed at ₹13,629 on Amazon
        when Robu.in, ElectronicsComp, and Thingbits cluster around ₹5,200–₹6,500).
        When >=2 title-matched offers (or >=1 trusted retailer) cluster below 65% of current_price,
        returns that market cluster median so genuine retailers are NOT rejected by the 50% outlier floor.
        """
        if not current_price or current_price <= 40 or not shopping_items:
            return current_price

        match_q = clean_title or cls._clean_search_query(title, preserve_variant_specs=True) or title
        cluster_prices: List[int] = []
        trusted_low_prices: List[int] = []
        for it in shopping_items[:40]:
            raw_link = it.get("product_link") or it.get("link") or ""
            merchant = cls.normalize_merchant_name(it.get("source", ""), raw_link)
            if is_same_store(current_store, merchant):
                continue
            item_title = it.get("title", "")
            if not is_valid_match(match_q, item_title, 0, 0):
                continue
            pv = it.get("extractedPrice") or it.get("extracted_price") or 0
            if not pv:
                cn = re.sub(r'[^\d.]', '', str(it.get("price", "")))
                if cn:
                    try:
                        pv = int(round(float(cn)))
                    except Exception:
                        pv = 0
            pv = int(round(float(pv))) if pv else 0
            if pv <= 40:
                continue
            # Ignore blocked aggregators / scam TLDs when computing cluster median
            if not cls.is_safe_merchant_offer(merchant, raw_link, pv, 0, query_title=match_q, item_title=item_title):
                continue
            cluster_prices.append(pv)
            if cls.is_trusted_merchant(merchant, raw_link) and pv < current_price * 0.65:
                trusted_low_prices.append(pv)

        if len(trusted_low_prices) >= 1 and len(cluster_prices) >= 2:
            cluster_prices.sort()
            median_p = cluster_prices[len(cluster_prices) // 2]
            if median_p < current_price * 0.65:
                return median_p
        elif len(trusted_low_prices) >= 2:
            trusted_low_prices.sort()
            return trusted_low_prices[len(trusted_low_prices) // 2]
        elif len(trusted_low_prices) == 1 and len(cluster_prices) == 1 and current_price >= 5000:
            return trusted_low_prices[0]
        elif len(cluster_prices) >= 3:
            cluster_prices.sort()
            median_p = cluster_prices[len(cluster_prices) // 2]
            if median_p < current_price * 0.60:
                return median_p

        return current_price

    @classmethod
    async def _discover_serper_organic_matches(
        cls,
        clean_query: str,
        raw_title: str,
        current_price: int,
        current_store: str,
        existing_stores: set,
        client: httpx.AsyncClient,
    ) -> List[CrossStoreMatch]:
        """Discovers priced direct product listings across trusted Indian stores via Serper /search when /shopping is kit/reseller flooded."""
        organic_matches: List[CrossStoreMatch] = []
        resp = await cls._post_serper(
            "https://google.serper.dev/search",
            {"q": f"{clean_query} price buy online India", "gl": "in", "hl": "en", "num": 12},
            client=client,
        )
        if resp is None or resp.status_code != 200:
            return organic_matches

        organic_items = resp.json().get("organic", []) or []
        parsed_candidates = []
        seen_hosts = set()
        for org in organic_items[:12]:
            link = org.get("link", "") or ""
            org_title = org.get("title", "") or ""
            snippet = org.get("snippet", "") or ""
            host = cls._extract_unwrapped_host(link)
            if not host or "google." in host:
                continue
            if not any(host == d or host.endswith("." + d) for d in TRUSTED_RETAILER_DOMAINS):
                continue
            if is_same_store(current_store, host):
                continue
            if host in seen_hosts:
                continue
            if not cls._is_direct_product_url(link):
                continue
            if not is_valid_match(clean_query, org_title, 0, 0):
                continue
            if not cls._url_slug_matches_product(clean_query, link):
                continue

            store_name = cls.normalize_merchant_name("", link)
            for dom, friendly in cls.PLATFORM_DOMAIN_TO_NAME.items():
                if host == dom or host.endswith("." + dom):
                    store_name = friendly
                    break
            if store_name.lower() == "online store":
                parts = [p for p in host.split(".") if p not in ("www", "in", "shop", "store", "m")]
                store_name = (parts[0] if parts else host.split(".")[0]).capitalize()
            norm_m = re.sub(r'[^a-z0-9]', '', store_name.lower().replace('.com', '').replace('.in', ''))
            if norm_m in existing_stores:
                continue

            min_p = max(40, int(current_price * 0.22)) if current_price >= 5000 else max(40, int(current_price * 0.35))
            max_p = int(current_price * 1.65) if current_price > 40 else 0
            pv = cls._extract_snippet_price(f"{org_title} {snippet}", min_price=min_p, max_price=max_p)
            seen_hosts.add(host)
            parsed_candidates.append((store_name, norm_m, org_title, link, pv))

        # Hydrate live prices from up to 4 trusted direct product URLs that omitted ₹ in Google snippets
        need_hydrate_idxs = [i for i, (_, _, _, _, pv) in enumerate(parsed_candidates) if pv <= 0][:4]
        if need_hydrate_idxs:
            hydrated = await cls._gather_cancellable(
                [cls._fetch_live_price_from_direct_url(parsed_candidates[i][3]) for i in need_hydrate_idxs],
                timeout=2.5,
                default=[0 for _ in need_hydrate_idxs],
            )
            for pos, orig_idx in enumerate(need_hydrate_idxs):
                hp = hydrated[pos] if isinstance(hydrated[pos], int) else 0
                if hp >= 40:
                    s_n, n_m, o_t, lnk, _ = parsed_candidates[orig_idx]
                    min_p = max(40, int(current_price * 0.22)) if current_price >= 5000 else max(40, int(current_price * 0.35))
                    max_p = int(current_price * 1.65) if current_price > 40 else 0
                    if min_p <= hp <= (max_p or hp):
                        parsed_candidates[orig_idx] = (s_n, n_m, o_t, lnk, hp)

        for store_name, norm_m, org_title, link, pv in parsed_candidates:
            if norm_m in existing_stores or pv <= 0:
                continue
            if not cls.is_safe_merchant_offer(store_name, link, pv, 0, query_title=clean_query, item_title=org_title):
                continue
            existing_stores.add(norm_m)
            diff = max(0, current_price - pv) if current_price > 0 else 0
            organic_matches.append(CrossStoreMatch(
                store=store_name,
                price=pv,
                cheaperBy=diff,
                url=link,
                is_sample=False,
                is_live=True,
                is_search_url=False,
            ))

        return organic_matches

    @classmethod
    async def _fetch_from_serper(cls, title: str, current_price: int, current_store: str) -> List[CrossStoreMatch]:
        matches: List[CrossStoreMatch] = []
        serper_keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
        if not serper_keys:
            return matches

        clean_query = cls._clean_search_query(title, preserve_variant_specs=True)
        if not clean_query:
            clean_query = title

        try:
            url = "https://google.serper.dev/shopping"
            gl_country = "in"
            store_lower = (current_store or "").lower()
            if ".co.uk" in store_lower: gl_country = "uk"
            elif ".com.au" in store_lower: gl_country = "au"
            elif ".ca" in store_lower: gl_country = "ca"
            elif ".de" in store_lower: gl_country = "de"
            elif ".fr" in store_lower: gl_country = "fr"
            elif ".ae" in store_lower: gl_country = "ae"
            elif any(us_store in store_lower for us_store in ("amazon.com", "walmart.com", "bestbuy.com", "target.com", "newegg.com")):
                gl_country = "us"

            body = {
                "q": clean_query,
                "gl": gl_country,
                "hl": "en"
            }

            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = None
                try:
                    resp = await cls._post_serper(url, body, client=client)
                except Exception as shop_exc:
                    logger.warning(f"Serper.dev shopping lookup failed for {clean_query}: {shop_exc}")
                seen_merchants: Dict[str, int] = {}
                if resp is not None and resp.status_code == 200:
                    data = resp.json()
                    shopping_results = data.get("shopping", [])
                    effective_ref_price = cls._compute_effective_reference_price(
                        title, current_price, shopping_results, current_store, clean_title=clean_query
                    )
                    trusted_candidates = []
                    other_candidates = []
                    seen_cand_keys = set()

                    for item in shopping_results[:40]:
                        raw_link = item.get("link", "") or ""
                        merchant = cls.normalize_merchant_name(item.get("source", "Online Store"), raw_link)
                        merchant_lower = merchant.lower()

                        B2B_LEAD_DIRECTORIES = ("aajjo", "indiamart", "india mart", "tradeindia", "trade india", "alibaba", "exportersindia")
                        if any(b2b in merchant_lower for b2b in B2B_LEAD_DIRECTORIES) or any(b2b in raw_link.lower() for b2b in B2B_LEAD_DIRECTORIES):
                            continue

                        if is_same_store(current_store, merchant):
                            continue

                        raw_price_str = str(item.get("price", ""))
                        item_curr = str(item.get("currency", "")).upper()
                        if gl_country == "in":
                            if item_curr and item_curr not in ("INR", "RS", "RS.", "₹"):
                                continue
                            if any(curr in raw_price_str for curr in ("$", "USD", "usd", "US$", "£", "GBP", "€", "EUR", "CAD", "AUD")):
                                continue
                            if any(us_m in merchant_lower for us_m in FOREIGN_US_MERCHANTS):
                                continue

                        norm_m = re.sub(r'[^a-z0-9]', '', merchant_lower.replace('.com', '').replace('.in', ''))
                        if norm_m in seen_cand_keys:
                            continue

                        price_val = None
                        if "extractedPrice" in item and item["extractedPrice"] is not None:
                            try:
                                price_val = int(round(float(item["extractedPrice"])))
                            except (ValueError, TypeError):
                                pass

                        if not price_val:
                            clean_nums = re.sub(r'[^\d.]', '', raw_price_str)
                            if clean_nums:
                                try:
                                    price_val = int(round(float(clean_nums)))
                                except (ValueError, TypeError):
                                    pass

                        if not price_val or price_val <= 0:
                            continue

                        item_title = item.get("title", "")
                        if not is_valid_match(clean_query, item_title, effective_ref_price, price_val):
                            continue
                        if not cls.is_safe_merchant_offer(merchant, raw_link, price_val, effective_ref_price, query_title=clean_query, item_title=item_title):
                            continue

                        seen_cand_keys.add(norm_m)
                        entry = (norm_m, merchant, item_title or clean_query, price_val, raw_link)
                        if cls.is_trusted_merchant(merchant, raw_link):
                            trusted_candidates.append(entry)
                        else:
                            other_candidates.append(entry)

                    raw_candidates = (trusted_candidates + other_candidates)[:8]

                    if raw_candidates:
                        resolved_urls = await cls._gather_cancellable([
                            cls.resolve_exact_product_url(m, it_title, r_link, client=client)
                            for (_, m, it_title, _, r_link) in raw_candidates
                        ])

                        for idx, (norm_m, merchant, it_title, price_val, r_link) in enumerate(raw_candidates):
                            link_res = resolved_urls[idx]
                            if isinstance(link_res, Exception):
                                link_res = cls.build_direct_store_url(merchant, it_title, raw_link=r_link)
                            resolved_host = cls._extract_unwrapped_host(str(link_res))
                            if resolved_host and is_same_store(current_store, resolved_host):
                                continue
                            if not cls.is_safe_merchant_offer(merchant, str(link_res), price_val, effective_ref_price, query_title=clean_query, item_title=it_title):
                                continue
                            if not cls._url_slug_matches_product(clean_query, str(link_res)):
                                continue
                            seen_merchants[norm_m] = seen_merchants.get(norm_m, 0) + 1
                            diff = max(0, current_price - price_val)
                            matches.append(CrossStoreMatch(
                                store=merchant,
                                price=price_val,
                                cheaperBy=diff,
                                url=str(link_res),
                                is_sample=False,
                                is_live=True,
                                is_search_url=bool(getattr(link_res, "is_search_url", False))
                            ))

                # When Serper /shopping is dominated by kits/resellers (<2 priced Indian matches), discover trusted direct listings via Serper /search
                priced_count = sum(1 for m in matches if not m.is_search_url and m.price > 0)
                if priced_count < 2 and gl_country == "in":
                    existing_norm_stores = set(seen_merchants.keys())
                    org_matches = await cls._discover_serper_organic_matches(
                        clean_query, title, current_price, current_store, existing_norm_stores, client
                    )
                    matches.extend(org_matches)
        except httpx.TimeoutException:
            logger.warning(f"Serper.dev live shopping lookup timed out for {clean_query}.")
        except Exception as e:
            logger.warning(f"Serper.dev live shopping lookup failed: {e}")

        return matches

    @classmethod
    async def _fetch_from_serpapi(cls, title: str, current_price: int, current_store: str) -> List[CrossStoreMatch]:
        """SerpAPI disabled; rely on Serper primary/fallback and public search."""
        return []

    @classmethod
    async def _fetch_from_public_search(cls, title: str, current_price: int, current_store: str) -> List[CrossStoreMatch]:
        clean_query = cls._clean_search_query(title, preserve_variant_specs=True) or title
        words = clean_query.split()[:8]
        clean_query = ' '.join(words)
        search_term = f"{clean_query} price buy online India"
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
            "Accept-Language": "en-IN,en;q=0.9"
        }
        MERCHANT_DOMAINS = {
            'flipkart.com': 'Flipkart',
            'amazon.in': 'Amazon.in',
            'croma.com': 'Croma',
            'reliancedigital.in': 'Reliance Digital',
            'samsung.com': 'Samsung India',
            'vivo.com': 'Vivo India',
            'oppo.com': 'Oppo India',
            'oneplus.in': 'OnePlus India',
            'mi.com': 'Xiaomi India',
            'tatacliq.com': 'Tata CLiQ',
            'myntra.com': 'Myntra',
            'vijaysales.com': 'Vijay Sales',
            'mdcomputers.in': 'MDComputers',
            'vedantcomputers.com': 'Vedant Computers',
            'robu.in': 'Robu.in',
            'robocraze.com': 'Robocraze',
            'silverlineelectronics.in': 'Silverline Electronics',
            'thingbits.in': 'Thingbits',
            'electronicscomp.com': 'ElectronicsComp',
            'aptronixindia.com': 'Aptronix',
            'sangeethamobiles.com': 'Sangeetha Mobiles',
            'blingqueen.in': 'Bling Queen',
            'jewelpanda.com': 'Jewel Panda'
        }
        matches: List[CrossStoreMatch] = []
        current_store_lower = (current_store or "").lower()
        seen_merchants = {current_store_lower}
        if "amazon" in current_store_lower: seen_merchants.add("amazon.in")
        if "flipkart" in current_store_lower: seen_merchants.add("flipkart")
        if "croma" in current_store_lower: seen_merchants.add("croma")

        try:
            url = f"https://html.duckduckgo.com/html/?q={urllib.parse.quote_plus(search_term)}"
            async with httpx.AsyncClient(headers=headers, timeout=6.0) as client:
                resp = await client.get(url)
                if resp.status_code == 200:
                    soup = BeautifulSoup(resp.text, 'html.parser')
                    for res in soup.select('.result')[:18]:
                        if len(matches) >= 5:
                            break
                        title_el = res.select_one('.result__title a')
                        snippet_el = res.select_one('.result__snippet')
                        if not title_el:
                            continue
                        link = title_el.get('href', '')
                        m = re.search(r'uddg=([^&]+)', link)
                        real_url = urllib.parse.unquote(m.group(1)) if m else link

                        matched_store = None
                        for domain, store_name in MERCHANT_DOMAINS.items():
                            if domain in real_url.lower():
                                matched_store = store_name
                                break

                        if not matched_store or is_same_store(current_store, matched_store) or matched_store.lower() in seen_merchants:
                            continue

                        res_title_text = title_el.get_text(strip=True)
                        snip_text = snippet_el.get_text() if snippet_el else ''
                        full_text = res_title_text + ' ' + snip_text

                        if not is_valid_match(clean_query, res_title_text, 0, 0):
                            continue

                        min_ratio = 0.22 if current_price >= 5000 else 0.40
                        pv = cls._extract_snippet_price(
                            full_text,
                            min_price=max(40, int(current_price * min_ratio)) if current_price > 0 else 40,
                            max_price=int(current_price * 1.8) if current_price > 0 else 0,
                        )
                        price_val = pv if pv > 0 else None

                        if not price_val:
                            continue

                        seen_merchants.add(matched_store.lower())
                        diff = max(0, current_price - price_val)
                        is_search = not cls._is_direct_product_url(real_url)
                        matches.append(CrossStoreMatch(
                            store=matched_store,
                            price=price_val,
                            cheaperBy=diff,
                            url=real_url,
                            is_sample=False,
                            is_live=True,
                            is_search_url=is_search
                        ))
        except Exception as e:
            logger.warning(f"Public store scraper fallback error: {e}")

        return matches

    @classmethod
    async def _resolve_rival_store_direct_match(
        cls,
        rival_store: str,
        rival_domain: str,
        title: str,
        current_price: int
    ) -> Optional[CrossStoreMatch]:
        keys = settings.get_serper_keys() if hasattr(settings, "get_serper_keys") else ([settings.SERPER_API_KEY] if settings.SERPER_API_KEY else [])
        if not keys:
            return None

        clean_title = cls._clean_search_query(title, preserve_variant_specs=True) or title
        query = f"site:{rival_domain} {clean_title}"
        try:
            async with httpx.AsyncClient(timeout=3.5) as client:
                resp = await cls._post_serper(
                    "https://google.serper.dev/search",
                    {"q": query, "gl": "in", "hl": "en", "num": 5},
                    client=client,
                )
                if resp is not None and resp.status_code == 200:
                    for item in resp.json().get("organic", []):
                        link = item.get("link", "")
                        org_title = item.get("title", "")
                        snippet = item.get("snippet", "")
                        if not link or rival_domain not in link.lower():
                            continue
                        if not cls._is_direct_product_url(link):
                            continue
                        if not is_valid_match(clean_title, org_title, 0, 0):
                            continue
                        if not cls._url_slug_matches_product(clean_title, link):
                            continue
                        min_p = max(40, int(current_price * 0.22)) if current_price >= 5000 else max(40, int(current_price * 0.35))
                        max_p = int(current_price * 1.65) if current_price > 0 else 0
                        price_val = cls._extract_snippet_price(f"{org_title} {snippet}", min_price=min_p, max_price=max_p)
                        if not price_val:
                            # Never fabricate a Parity price when no live ₹ price was scraped;
                            # return price=0 & is_search_url=True so UI routes to 'Search Other Retailers'.
                            return CrossStoreMatch(
                                store=rival_store,
                                price=0,
                                cheaperBy=0,
                                url=link,
                                is_sample=False,
                                is_live=True,
                                is_search_url=True
                            )
                        diff = max(0, current_price - price_val) if price_val and current_price else 0
                        return CrossStoreMatch(
                            store=rival_store,
                            price=price_val,
                            cheaperBy=diff,
                            url=link,
                            is_sample=False,
                            is_live=True,
                            is_search_url=False
                        )
        except Exception as e:
            logger.debug(f"Rival store direct lookup failed for {rival_store}: {e}")
        return None

    @classmethod
    def _detect_product_category(cls, title: str, current_store: str = "") -> str:
        """Classifies a product into a retail vertical so fallback rival stores are category-appropriate."""
        t = (title or "").lower()
        s = (current_store or "").lower()

        beauty_kw = (
            "lipstick", "foundation", "mascara", "eyeliner", "serum", "moisturizer", "moisturiser",
            "sunscreen", "face wash", "facewash", "cleanser", "shampoo", "conditioner", "perfume",
            "eau de parfum", "edp", "cologne", "deodorant", "makeup", "skincare", "cosmetic",
            "concealer", "toner", "kajal", "blush", "body lotion", "hair oil", "nail polish",
            "primer", "micellar", "lip gloss", "lip balm"
        )
        if any(dom in s for dom in ("nykaa", "tira", "purplle", "sephora")) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in beauty_kw
        ):
            return "beauty"

        maker_kw = (
            "raspberry pi", "orange pi", "banana pi", "rock pi", "arduino", "esp32",
            "esp8266", "stm32", "jetson nano", "single board computer", "microcontroller",
            "breadboard", "ultrasonic sensor", "servo motor", "stepper motor"
        )
        if any(dom in s for dom in ("robu", "robocraze", "thingbits", "silverline", "electronicscomp", "robokits", "roboticsdna")) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in maker_kw
        ):
            return "robotics_maker"

        laptop_kw = (
            "laptop", "notebook", "macbook", "chromebook", "ultrabook", "thinkpad",
            "ideapad", "vivobook", "zenbook", "pavilion", "vostro", "inspiron",
            "probook", "elitebook", "victus", "legion", "zephyrus"
        )
        is_standalone_component_for_laptop = bool(re.search(
            r'\b(?:laptop\s+ram|notebook\s+ram|sodimm|for\s+laptop|laptop\s+ssd|laptop\s+memory)\b',
            t
        ))
        is_complete_laptop = any(re.search(r'\b' + re.escape(k) + r'\b', t) for k in laptop_kw) and not is_standalone_component_for_laptop

        pc_kw = (
            "rtx", "gtx", "radeon", "ryzen", "core i5", "core i7", "core i9", "core ultra",
            "motherboard", "b650", "b550", "z790", "x670", "smps", "power supply", "psu",
            "pc cabinet", "cpu cooler", "aio cooler", "ddr5", "ddr4", "nvme", "m.2 ssd",
            "graphics card", "gpu", "raspberry pi", "arduino", "esp32", "thermal paste"
        )
        if not is_complete_laptop and (
            any(dom in s for dom in ("mdcomputers", "vedant", "primeabgb", "elitehubs", "pcstudio", "robu", "theitdepot"))
            or any(re.search(r'\b' + re.escape(k) + r'\b', t) for k in pc_kw)
        ):
            return "pc_components"

        fashion_kw = (
            "shirt", "t-shirt", "tshirt", "jeans", "trouser", "trousers", "pant", "pants",
            "dress", "kurta", "kurti", "saree", "lehenga", "shoes", "shoe", "sneaker", "sneakers",
            "footwear", "sandal", "sandals", "heel", "heels", "boot", "boots", "loafer", "loafers",
            "jacket", "hoodie", "sweatshirt", "sweater", "blazer", "shorts", "skirt", "legging",
            "denim", "chinos", "polo", "handbag", "wallet", "sunglasses", "apparel", "clothing",
            "trackpants", "jogger", "joggers", "ethnic"
        )
        if any(dom in s for dom in ("myntra", "ajio", "meesho", "puma", "nike", "adidas")) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in fashion_kw
        ):
            return "fashion"

        books_kw = (
            "book", "books", "paperback", "hardcover", "hardbound", "novel", "edition",
            "isbn", "ncert", "textbook", "workbook", "encyclopedia", "biography",
            "autobiography", "fiction", "non-fiction", "manga", "comic", "comics",
            "author", "penguin", "harpercollins", "scholastic", "arihant", "oswaal",
            "question bank", "exam guide", "atomic habits", "rich dad", "harry potter",
            "alchemist", "ikigai", "psychology of money"
        )
        if any(dom in s for dom in ("bookswagon", "crossword", "sapnaonline")) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in books_kw
        ):
            return "books"

        stationery_kw = (
            "pencil", "pencils", "pen", "pens", "ballpoint", "gel pen", "fountain pen",
            "notebook", "notebooks", "register", "diary", "eraser", "sharpener", "ruler",
            "geometry box", "marker", "highlighter", "crayon", "crayons", "sketch pen",
            "stationery", "natraj", "nataraj", "apsara", "doms", "camlin", "classmate",
            "faber-castell", "reynolds", "cello", "parker", "stapler", "sticky notes",
            "file folder", "art set", "drawing book"
        )
        if any(re.search(r'\b' + re.escape(k) + r'\b', t) for k in stationery_kw):
            return "stationery"

        food_kw = (
            "biscuit", "biscuits", "chocolate", "chocolates", "noodles", "maggi", "pasta",
            "tea", "coffee", "masala", "spice", "spices", "dal", "rice", "atta", "flour",
            "cooking oil", "olive oil", "mustard oil", "ghee", "butter", "cheese", "paneer",
            "milk", "honey", "jam", "ketchup", "sauce", "chips", "namkeen", "bhujia",
            "snack", "snacks", "cookies", "oats", "cereal", "cornflakes", "almond", "almonds",
            "cashew", "cashews", "walnut", "raisins", "dry fruit", "peanut butter",
            "protein bar", "whey protein", "energy drink", "juice", "pickle", "papad",
            "sugar", "salt", "grocery", "edible", "haldiram", "britannia", "cadbury", "nestle"
        )
        if any(dom in s for dom in ("blinkit", "zepto", "bigbasket", "swiggy", "instamart")) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in food_kw
        ):
            return "food_grocery"

        furniture_kw = (
            "sofa", "mattress", "dining table", "wardrobe", "bookshelf", "study table",
            "office chair", "ergonomic chair", "recliner", "coffee table", "curtain", "bedsheet"
        )
        if any(dom in s for dom in ("pepperfry", "urbanladder", "ikea")) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in furniture_kw
        ):
            return "home_furniture"

        sports_kw = (
            "cricket", "bat", "bats", "willow", "football", "basketball", "badminton",
            "racket", "racquet", "shuttlecock", "tennis", "volleyball", "dumbbell", "dumbbells",
            "yoga mat", "skipping rope", "treadmill", "bicycle", "cycling", "gym", "fitness",
            "sport", "sports", "cosco", "nivia", "mrf", "kookaburra", "spartan", "symactive", "jaspo"
        )
        if any(dom in s for dom in ("decathlon",)) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in sports_kw
        ):
            return "sports"

        electronics_kw = (
            "phone", "smartphone", "iphone", "mobile", "laptop", "notebook", "macbook",
            "tablet", "ipad", "tv", "television", "monitor", "camera", "dslr", "mirrorless",
            "headphone", "headphones", "earbuds", "earphones", "airpods", "tws", "speaker",
            "soundbar", "smartwatch", "watch", "air conditioner", "refrigerator", "fridge",
            "washing machine", "microwave", "printer", "router", "charger", "power bank",
            "powerbank", "keyboard", "mouse", "playstation", "xbox", "projector", "vacuum",
            "purifier", "trimmer", "shaver", "mixer", "grinder", "geyser", "inverter",
            "samsung", "oneplus", "vivo", "oppo", "xiaomi", "redmi", "realme", "iqoo",
            "poco", "pixel", "nothing", "motorola", "sony", "lg", "apple", "dell", "hp",
            "lenovo", "asus", "acer", "msi", "boat", "noise", "jbl", "bose"
        )
        if any(dom in s for dom in ("croma", "reliancedigital", "vijaysales")) or any(
            re.search(r'\b' + re.escape(k) + r'\b', t) for k in electronics_kw
        ):
            return "electronics"

        return "general"

    @classmethod
    def _build_top_store_fallbacks(cls, title: str, current_price: int, current_store: str) -> List[CrossStoreMatch]:
        clean_title = cls._clean_search_query(title, preserve_variant_specs=True) or title
        category = cls._detect_product_category(title, current_store)

        category_pools = {
            "books": ["Amazon.in", "Flipkart", "Bookswagon", "Crossword"],
            "stationery": ["Amazon.in", "Flipkart", "JioMart", "Meesho"],
            "food_grocery": ["Blinkit", "Zepto", "BigBasket", "JioMart", "Amazon.in"],
            "beauty": ["Nykaa", "Tira", "Purplle", "Myntra", "Amazon.in"],
            "fashion": ["Myntra", "Ajio", "Tata CLiQ", "Flipkart", "Amazon.in"],
            "robotics_maker": ["Robu.in", "ElectronicsComp", "Thingbits", "Silverline Electronics", "Robocraze"],
            "pc_components": ["MDComputers", "Vedant Computers", "PrimeABGB", "EliteHubs", "Amazon.in"],
            "home_furniture": ["Pepperfry", "Urban Ladder", "Amazon.in", "Flipkart"],
            "sports": ["Decathlon", "Flipkart", "Amazon.in", "JioMart"],
            "electronics": ["Amazon.in", "Flipkart", "Croma", "Reliance Digital"],
            "general": ["Amazon.in", "Flipkart", "JioMart", "Meesho"],
        }
        pool = category_pools.get(category, category_pools["general"])
        candidates = [store for store in pool if not is_same_store(current_store, store)][:3]

        fallbacks: List[CrossStoreMatch] = []
        for store_name in candidates:
            link_res = cls.build_direct_store_url(store_name, clean_title)
            fallbacks.append(CrossStoreMatch(
                store=store_name,
                price=current_price if current_price > 0 else 0,
                cheaperBy=0,
                url=str(link_res),
                is_sample=False,
                is_live=True,
                is_search_url=True
            ))
        return fallbacks

    @classmethod
    async def _compare_cross_store_async(cls, title: str, price: int, current_store: str = "amazon.in") -> CompareResponse:
        current_store_clean = (current_store or "amazon.in").lower()
        clean_title = cls._clean_search_query(title, preserve_variant_specs=True) or title

        cache_key = f"{clean_title.lower()}_{current_store_clean}_{price}"
        now = time.time()
        if cache_key in COMPARE_CACHE:
            entry = COMPARE_CACHE[cache_key]
            if now - entry["time"] < CACHE_TTL_SECONDS:
                return entry["response"]

        # Single-flight coalescing: concurrent badge + sidepanel calls share one execution
        existing_task = IN_FLIGHT_COMPARES.get(cache_key)
        if existing_task is not None and not existing_task.done():
            return await existing_task

        task = asyncio.create_task(cls._execute_compare_cross_store(title, price, current_store_clean, cache_key, now))
        IN_FLIGHT_COMPARES[cache_key] = task
        try:
            return await task
        finally:
            if IN_FLIGHT_COMPARES.get(cache_key) is task:
                IN_FLIGHT_COMPARES.pop(cache_key, None)

    @classmethod
    async def _execute_compare_cross_store(
        cls,
        title: str,
        price: int,
        current_store_clean: str,
        cache_key: str,
        now: float,
    ) -> CompareResponse:
        matches = await cls._fetch_from_serper(title, price, current_store_clean)

        if not matches:
            matches = await cls._fetch_from_public_search(title, price, current_store_clean)

        existing_store_names = {m.store.lower() for m in matches}
        prod_cat = cls._detect_product_category(title, current_store_clean)
        if prod_cat not in ("robotics_maker", "pc_components", "beauty"):
            if "amazon" in current_store_clean and not any("flipkart" in s for s in existing_store_names):
                rival_match = await cls._resolve_rival_store_direct_match("Flipkart", "flipkart.com", title, price)
                if rival_match:
                    matches.append(rival_match)
                    existing_store_names.add("flipkart")
            elif "flipkart" in current_store_clean and not any("amazon" in s for s in existing_store_names):
                rival_match = await cls._resolve_rival_store_direct_match("Amazon.in", "amazon.in", title, price)
                if rival_match:
                    matches.append(rival_match)
                    existing_store_names.add("amazon.in")

        priced_matches_count = sum(1 for m in matches if not m.is_search_url and m.price > 0)
        if priced_matches_count < 2:
            fallbacks = cls._build_top_store_fallbacks(title, price, current_store_clean)
            pending_fbs = [
                fb for fb in fallbacks
                if not any(is_same_store(fb.store, s) for s in existing_store_names)
            ][:max(0, 4 - priced_matches_count)]

            if settings.get_serper_keys() and pending_fbs:
                async def _upgrade_fb(fb_item: CrossStoreMatch) -> CrossStoreMatch:
                    dom = None
                    fb_clean = fb_item.store.lower().strip()
                    fb_norm = re.sub(r'[^a-z0-9]', '', fb_clean)
                    for k, d in cls.MERCHANT_SITE_DOMAINS.items():
                        if k in fb_clean or re.sub(r'[^a-z0-9]', '', k) in fb_norm:
                            dom = d
                            break
                    if dom:
                        direct = await cls._resolve_rival_store_direct_match(fb_item.store, dom, title, price)
                        if direct and not direct.is_search_url:
                            return direct
                        if direct and direct.url:
                            live_p = await cls._fetch_live_price_from_direct_url(direct.url)
                            min_p = max(40, int(price * 0.22)) if price >= 5000 else max(40, int(price * 0.35))
                            max_p = int(price * 1.65) if price > 0 else 0
                            if live_p >= min_p and (max_p <= 0 or live_p <= max_p):
                                diff = max(0, price - live_p) if price > 0 else 0
                                return CrossStoreMatch(
                                    store=fb_item.store,
                                    price=live_p,
                                    cheaperBy=diff,
                                    url=direct.url,
                                    is_sample=False,
                                    is_live=True,
                                    is_search_url=False,
                                )
                    return fb_item

                upgraded = await cls._gather_cancellable(
                    [_upgrade_fb(fb) for fb in pending_fbs],
                    timeout=3.5,
                    default=list(pending_fbs),
                )
                for idx, fb in enumerate(pending_fbs):
                    chosen = upgraded[idx] if not isinstance(upgraded[idx], Exception) else fb
                    matches.append(chosen)
                    existing_store_names.add(chosen.store.lower())
            else:
                for fb in pending_fbs:
                    matches.append(fb)
                    existing_store_names.add(fb.store.lower())

        # Filter out invalid verified entries (price <= 0 on non-search matches or protection/warranty URLs)
        q_wants_protection = bool(PROTECTION_PLAN_REGEX.search((title or "").lower()))
        cleaned_matches = []
        for m in matches:
            if not m.is_search_url and (not m.price or m.price <= 0):
                continue
            if not q_wants_protection and PROTECTION_PLAN_REGEX.search(f"{m.store} {m.url}".lower()):
                continue
            cleaned_matches.append(m)
        matches = cleaned_matches

        matches.sort(key=lambda m: (1 if m.is_search_url else 0, -m.cheaperBy, m.price))

        if not matches:
            resp = CompareResponse(matches=[], best_deal=None)
            COMPARE_CACHE[cache_key] = {"time": now, "response": resp}
            return resp

        trusted_direct_deals = [
            m for m in matches
            if not m.is_search_url and m.cheaperBy > 0 and cls.is_trusted_merchant(m.store, m.url)
        ]
        trusted_priced = [m for m in matches if not m.is_search_url and m.price > 0 and cls.is_trusted_merchant(m.store, m.url)]
        trusted_any = [m for m in matches if cls.is_trusted_merchant(m.store, m.url)]
        if trusted_direct_deals:
            best_deal = max(trusted_direct_deals, key=lambda m: m.cheaperBy)
        elif trusted_priced:
            best_deal = min(trusted_priced, key=lambda m: m.price)
        elif trusted_any:
            best_deal = trusted_any[0]
        else:
            # Never elevate an unverified small storefront (e.g. Sppartos) as a Verified Best Deal
            best_deal = None

        resp = CompareResponse(matches=matches, best_deal=best_deal)
        if len(COMPARE_CACHE) >= 500:
            expired = [k for k, v in COMPARE_CACHE.items() if now - v.get("time", 0) >= CACHE_TTL_SECONDS]
            for k in expired:
                COMPARE_CACHE.pop(k, None)
            if len(COMPARE_CACHE) >= 500:
                for k, _ in sorted(COMPARE_CACHE.items(), key=lambda item: item[1].get("time", 0))[:100]:
                    COMPARE_CACHE.pop(k, None)
        COMPARE_CACHE[cache_key] = {"time": now, "response": resp}
        return resp

    @classmethod
    def compare_cross_store(cls, title: str, price: int, current_store: str = "amazon.in") -> Any:
        coro = cls._compare_cross_store_async(title, price, current_store)
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None

        if loop and loop.is_running():
            return coro
        return asyncio.run(coro)


pricing_service = PricingService()
