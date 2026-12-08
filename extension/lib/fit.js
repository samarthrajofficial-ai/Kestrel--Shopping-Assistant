/**
 * Kestrel Fit, Search Reference & Spec Checker
 * Evaluates a product against either:
 *  - An explicit User Goal / Buying Criteria (State B)
 *  - An ephemeral Search Reference from store search (Redesigned State C)
 * Uses jargon-free, consumer-friendly status labels and dynamic brand/qualifier matching.
 */

const KNOWN_BRANDS = [
  'apple', 'samsung', 'noise', 'fire-boltt', 'fireboltt', 'boat', 'dell', 'lenovo',
  'hp', 'asus', 'acer', 'msi', 'sony', 'lg', 'oneplus', 'xiaomi', 'realme',
  'logitech', 'razer', 'corsair', 'bose', 'sennheiser', 'zebronics', 'titan',
  'fastrack', 'amazfit', 'boult', 'ptron', 'vivo', 'oppo', 'iqoo', 'poco',
  'motorola', 'nothing', 'pixel', 'redmi', 'ausha', 'meta', 'oculus',
  'mrf', 'sg', 'ss', 'dsc', 'kookaburra', 'gray-nicolls', 'spartan', 'cosco', 'nivia', 'symactive', 'zap', 'jaspo', 'ceat', 'ton', 'bdm', 'gm',
  'nike', 'adidas', 'puma', 'reebok', 'skechers', 'asics', 'new balance',
  'crucial', 'kingston', 'sandisk', 'wd', 'seagate', 'gigabyte', 'zotac', 'intel', 'amd'
];

function normalizeQueryText(text) {
  if (!text || typeof text !== 'string') return '';
  let decoded = text;
  try {
    decoded = decodeURIComponent(text.replace(/\+/g, ' '));
  } catch (e) {
    decoded = text.replace(/\+/g, ' ');
  }
  return decoded.replace(/[+_\-/]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractBrand(text) {
  if (!text) return null;
  // Strip audio feature phrases containing "noise" so "Sony WH-1000XM5 Active Noise Cancelling" never matches brand "Noise"
  const lower = normalizeQueryText(text)
    .toLowerCase()
    .replace(/\b(?:active\s+|adaptive\s+|environmental\s+|hybrid\s+|low\s+)?noise\s+(?:cancell?(?:ing|ation)|isolat(?:ing|ion)|reduc(?:ing|tion)|suppression)\b/gi, ' ');

  let bestBrand = null;
  let bestIdx = Infinity;
  for (const b of KNOWN_BRANDS) {
    const cleanB = b.replace('-', '');
    const regex = new RegExp(`\\b(${b}|${cleanB})\\b`, 'i');
    const m = lower.match(regex);
    if (m && m.index < bestIdx) {
      bestIdx = m.index;
      if (b === 'fireboltt' || b === 'fire-boltt') bestBrand = 'Fire-Boltt';
      else if (['asus', 'hp', 'msi', 'lg', 'mrf', 'sg', 'ss', 'dsc', 'wd', 'amd'].includes(b)) bestBrand = b.toUpperCase();
      else if (b === 'iqoo') bestBrand = 'iQOO';
      else bestBrand = b.charAt(0).toUpperCase() + b.slice(1);
    }
  }
  return bestBrand;
}

const ACCESSORY_WORDS = new Set([
  'case', 'cover', 'cooler', 'active cooler', 'cooling fan', 'heatsink', 'cable', 'adapter',
  'pd adapter', 'power adapter', 'power supply', 'pd power supply', 'charger', 'charging dock',
  'camera module', 'oled module', 'display module', 'lcd module', 'touchscreen',
  'oled screen', 'touch digitizer', 'digitizer', 'display replacement', 'screen replacement',
  'lcd display', 'lcd screen', 'sensor module', 'sensor kit', 'sensor module kit',
  'expansion board', 'hat', 'ribbon cable', 'jumper wire', 'breadboard',
  'screen protector', 'tempered glass', 'skin', 'pouch', 'housing',
  'acrylic box', 'mount', 'stand', 'strap', 'battery pack', 'dock', 'sleeve'
]);

/**
 * Strips compatibility, secondary feature, and free-bundle clauses
 * (e.g., "with Free Bat Cover", "| Free Cover", "+ Bag", "Includes Case")
 * so bundled items are NEVER misclassified as standalone accessories.
 */
function stripSecondaryModifiers(text) {
  if (!text) return '';
  let s = text.toLowerCase();
  // Strip genuine smartwatch chassis/band material descriptions ONLY on actual watch listings (never on "Aluminum Case for Raspberry Pi 5" or "Case for Apple Watch")
  const isWatchListing = /\b(?:apple\s*watch|galaxy\s*watch|pixel\s*watch|smartwatch|smart\s*watch|watch\s+(?:series|ultra|se))\b/i.test(s)
    && !/\b(?:for|compatible\s+with)\s+(?:apple\s*watch|galaxy\s*watch|pixel\s*watch|smartwatch)\b/i.test(s)
    && !/\b(?:screen\s*protector|tempered\s*glass|strap\b|replacement\s+band)\b/i.test(s);
  if (isWatchListing) {
    s = s
      .replace(/\b(?:jet\s+black\s+|midnight\s+|starlight\s+|silver\s+|gold\s+|natural\s+|black\s+|slate\s+|rose\s+gold\s+|space\s+grey\s+|space\s+gray\s+|graphite\s+|storm\s+blue\s+|titanium\s+)?(?:alumini?um|titanium|stainless\s+steel|ceramic)\s+case\b/gi, ' ')
      .replace(/\bwith\s+(?:[a-z0-9\s/-]{0,24}\s+)?(?:sport\s+band|sport\s+loop|trail\s+loop|milanese\s+loop|alpine\s+loop|ocean\s+band|solo\s+loop|link\s+bracelet|leather\s+link)\b/gi, ' ');
  }
  return s
    .replace(/(?:with|includes?|including|featuring|comes\s+with|free|bonus|plus|\+|\|)\s*(?:a\s+|an\s+|free\s+|full\s+|padded\s+|protective\s+|carrying\s+|official\s+|active\s+|\d+w\s+|usb[\s-]*c\s+|pd\s+|bat\s+|kit\s+)*(?:bat\s+)?(?:cover|case|bag|pouch|sleeve|strap|stand|mount|cable|charger|adapter|power\s*supply|cooler|cooling\s*fan|fan|heatsink|grip|guard|screen\s*protector|tempered\s*glass)s?(?:\s*(?:,|&|and)\s*(?:official\s+|active\s+|\d+w\s+|usb[\s-]*c\s+|pd\s+)?(?:cover|case|power\s*supply|adapter|cooler|cooling\s*fan|fan|heatsink|cable|sd\s*card|hdmi\s*cable)s?)*/gi, ' ')
    .replace(/\b(?:compatible\s+with|works\s+with|designed\s+for|suitable\s+for|replacement\s+for|supports|ready\s+for|for)\s+(?:all\s+)?(?:airpods?(?:\s*(?:pro|max|\d))?|earbuds?|earphones?|headphones?|alexa|siri|apple\s*watch(?:\s+(?:series\s*\d+|ultra\s*\d*|se))?|iphone\s*(?:\d{1,2}(?:\s*(?:pro\s*max|pro|plus|mini|e))?|se)?|arduino\s+(?:and\s+)?raspberry\s*pi(?:\s*[\w\d+]+)*|raspberry\s*pi(?:\s*(?:zero\s*2\s*w|zero\s*w|zero|pico\s*[\w\d]*|\d+\s*[ab]?\+?))?|arduino(?:\s+\w+)?|esp32|esp8266|mobile\s*phones?|mobiles?|smartphones?|iphones?|android|ios|pc|laptops?|macbooks?|tablets?|ipads?|ps[45]|xbox|gaming|tv)\b/gi, ' ')
    .replace(/\bwith\s+(?:built[\s-]*in\s+)?(?:adjustable\s+)?(?:stereo\s+|wireless\s+|bluetooth\s+)?(?:headphones?|earphones?|mic|microphone|speaker|controller|remote|stand|case|strap|charging\s*case)\b/gi, ' ');
}

function detectProductType(text) {
  if (!text) return null;
  const rawLower = normalizeQueryText(text).toLowerCase();
  const lower = stripSecondaryModifiers(rawLower);

  // 1. VR Headsets & Glasses
  if (/\b(?:vr\s*headsets?|vr\s*glasses|vr\s*box|vr\s*goggles|virtual\s*reality|3d\s*mobile\s*vr|meta\s*quest|oculus|psvr|head\s*mounted\s*display)\b/i.test(rawLower)) {
    return 'vr_headset';
  }

  // 2. Peripherals
  if (/\b(?:mousepads?|mouse\s*pads?|desk\s*mats?)\b/i.test(lower)) return 'mousepad';
  if (/\b(?:mouse|mice|trackballs?)\b/i.test(lower)) return 'mouse';
  if (/\b(?:keyboards?|keypads?|mechanical\s*keyboards?)\b/i.test(lower)) return 'keyboard';
  if (/\b(?:monitors?|display\s*panels?)\b/i.test(lower)) return 'monitor';
  if (/\b(?:webcams?|web\s*cameras?)\b/i.test(lower)) return 'webcam';
  if (/\b(?:microphones?|mics?)\b/i.test(lower)) return 'microphone';

  // 2b. Standalone Maker / Hardware Accessories (must run BEFORE single_board_computer so "Raspberry Pi 5 27W Power Supply" or "Raspberry Pi 5MP Camera Module" isn't misclassified as an SBC)
  const isKitOrBundle = /\b(?:starter\s*kit|combo\s*kit|complete\s*kit|all[\s-]*in[\s-]*one\s*kit|developer\s*kit|desktop\s*kit|basic\s*kit|kit\s+with|bundle)\b/i.test(rawLower);
  if (!isKitOrBundle) {
    if (/\b(?:pd\s*power\s*supply|power\s*supply|usb[\s-]*c\s*(?:pd\s*)?(?:power\s*supply|adapter|charger)|power\s*adapter|pd\s*adapter|charging\s*dock)\b/i.test(lower)) return 'power_supply';
    if (/\b(?:camera\s*module|\d+\s*mp\s*camera\s*module)\b/i.test(lower)) return 'camera';
    if (/\b(?:oled\s*(?:display\s*)?module|lcd\s*(?:display\s*)?module|display\s*module|oled\s*screen|touch\s*digitizer|digitizer|screen\s*replacement|display\s*replacement|touchscreen\s*(?:display|module)?|e-?ink\s*display)\b/i.test(lower)) return 'display_module';
    if (/\b(?:active\s*cooler|cooling\s*fan|heatsink|expansion\s*board|breadboard|jumper\s*wires?|ribbon\s*cable)\b/i.test(lower) && !/\b(?:single\s*board\s*computer|sbc|\d+\s*gb\s*ram)\b/i.test(lower)) return 'cooling';
  }
  if (/\b(?:sensor\s*module\s*kit|sensor\s*kit|sensor\s*modules?)\b/i.test(lower)) return 'sensor';

  // 3. Robotics & Maker
  if (/\b(?:raspberry\s*pi\s*pico|rpi\s*pico|arduino|esp32|esp8266|stm32|microcontrollers?)\b/i.test(lower)) return 'microcontroller';
  if (/\b(?:raspberry\s*pi\s*\d*|orange\s*pi|banana\s*pi|rock\s*pi|single\s*board\s*computers?|sbc|compute\s*module\s*[345]|cm[45])\b/i.test(lower)) return 'single_board_computer';
  if (/\b(?:step\s*up\s*modules?|boost\s*converters?|step\s*up\s*converters?)\b/i.test(lower)) return 'step_up_module';
  if (/\b(?:buck\s*converters?|step\s*down\s*modules?|step\s*down\s*converters?)\b/i.test(lower)) return 'buck_converter';
  if (/\b(?:dc[\s-]*dc\s*converters?|converter\s*modules?|voltage\s*regulators?)\b/i.test(lower)) return 'converter_module';
  if (/\b(?:ultrasonic\s*sensors?|pir\s*sensors?|ir\s*sensors?|dht\d+|temperature\s*sensors?|sensor\s*modules?|sensors?)\b/i.test(lower)) return 'sensor';
  if (/\b(?:servo\s*motors?|servos?)\b/i.test(lower)) return 'servo';
  if (/\b(?:stepper\s*motors?|bldc\s*motors?|dc\s*motors?|motors?)\b/i.test(lower)) return 'motor';

  // 4. Sports & Fitness
  if (/\b(?:cricket\s*bats?|willow\s*bats?|plastic\s*bats?|tennis\s*bats?|bats?)\b/i.test(lower)) return 'cricket_bat';
  if (/\b(?:cricket\s*balls?|tennis\s*balls?|footballs?|basketballs?)\b/i.test(lower)) return 'sports_ball';
  if (/\b(?:badminton\s*rackets?|racquets?|rackets?)\b/i.test(lower)) return 'racket';
  if (/\b(?:treadmills?|exercise\s*bikes?|ellipticals?)\b/i.test(lower)) return 'treadmill';
  if (/\b(?:dumbbells?|kettlebells?|barbells?|resistance\s*bands?|yoga\s*mats?|gym\s*gloves?)\b/i.test(lower)) return 'fitness_equipment';
  if (/\b(?:smart\s*scales?|weighing\s*scales?|body\s*composition)\b/i.test(lower)) return 'smart_scale';

  // 5. Computing & Components
  if (/\b(?:laptops?|notebooks?|macbooks?|chromebooks?)\b/i.test(lower) && !/\b(?:laptop\s+ram|laptop\s+ssd|laptop\s+bag|laptop\s+stand|laptop\s+sleeve)\b/i.test(lower)) return 'laptop';
  if (/\b(?:desktops?(?:_pc)?|gaming\s*(?:pcs?|rigs?)|(?:computer|pc)\s*rigs?|pc\s*towers?|all-in-one\s*pcs?)\b/i.test(lower)) return 'desktop_pc';
  if (/\b(?:celeron|pentium|core\s*i\d|ryzen)\b/i.test(lower) && /\b(?:rtx|gtx|radeon\s*rx)\b/i.test(lower)) {
    return /\b(?:laptops?|notebooks?|macbooks?|chromebooks?)\b/i.test(lower) ? 'laptop' : 'desktop_pc';
  }
  if (/\b(?:tablets?|ipads?)\b/i.test(lower)) return 'tablet';
  if (/\b(?:gpus?|graphics\s*cards?|rtx\s*\d+|gtx\s*\d+|radeon\s*rx)\b/i.test(lower)) return 'gpu';
  if (/\b(?:cpus?|processors?|core\s*i[3579]|ryzen\s*[3579]|celeron|pentium)\b/i.test(lower)) return 'cpu';
  if (/\b(?:motherboards?|mainboards?)\b/i.test(lower)) return 'motherboard';
  if (/\b(?:ddr[45]\s*ram|ddr[45]|ram\s*(?:sticks?|modules?|kits?)|memory\s*modules?|laptop\s+ram|sodimm)\b/i.test(lower)) return 'ram';
  if (/\b(?:power\s*supply|psu|smps)\b/i.test(lower)) return 'power_supply';
  if (/\b(?:cabinets?|pc\s*cases?|computer\s*cases?)\b/i.test(lower)) return 'cabinet';
  if (/\b(?:cpu\s*coolers?|aio\s*coolers?|liquid\s*coolers?|case\s*fans?|thermal\s*paste)\b/i.test(lower)) return 'cooling';
  if (/\b(?:ssds?|nvme|solid\s*state\s*drives?)\b/i.test(lower)) return 'ssd';
  if (/\b(?:hdds?|hard\s*drives?|hard\s*disks?|external\s*drives?)\b/i.test(lower)) return 'hdd';
  if (/\b(?:pen\s*drives?|pendrives?|usb\s*flash\s*drives?|sd\s*cards?|microsd)\b/i.test(lower)) return 'flash_storage';

  // 6. Networking, Power & Smart Home
  if (/\b(?:wi-?fi\s*routers?|mesh\s*routers?|routers?|wi-?fi\s*adapters?|network\s*switches?|ethernet\s*switches?|modems?)\b/i.test(lower)) return 'networking';
  if (/\b(?:power\s*banks?|gan\s*chargers?|fast\s*chargers?|wall\s*chargers?|chargers?|ups\b|surge\s*protectors?)\b/i.test(lower)) return 'power_accessories';
  if (/\b(?:cctv|security\s*cameras?|smart\s*plugs?|smart\s*bulbs?|smart\s*lights?|video\s*doorbells?|smart\s*locks?)\b/i.test(lower)) return 'smart_home';

  // 7. Major Appliances & Home/Kitchen (check before smartphone brand shortcuts like "realme TechLife Washing Machine")
  if (/\b(?:washing\s*machines?|washers?)\b/i.test(lower)) return 'washing_machine';
  if (/\b(?:refrigerators?|fridges?)\b/i.test(lower)) return 'refrigerator';
  if (/\b(?:air\s*conditioners?|split\s*acs?|inverter\s*acs?|window\s*acs?|\d+(?:\.\d+)?\s*ton\s+(?:inverter\s+|split\s+|window\s+)?ac)\b/i.test(lower)) return 'air_conditioner';
  if (/\b(?:microwaves?|microwave\s*ovens?|convection\s*ovens?)\b/i.test(lower)) return 'microwave';
  if (/\b(?:vacuum\s*cleaners?|robotic\s*vacuums?)\b/i.test(lower)) return 'vacuum_cleaner';
  if (/\b(?:air\s*purifiers?)\b/i.test(lower)) return 'air_purifier';
  if (/\b(?:water\s*purifiers?|ro\s*purifiers?)\b/i.test(lower)) return 'water_purifier';
  if (/\b(?:mixer\s*grinders?|blenders?|air\s*fryers?|electric\s*kettles?|kettles?|coffee\s*makers?|induction\s*cooktops?|cookware|pressure\s*cookers?)\b/i.test(lower)) return 'home_kitchen';

  // 8. Mobile & Audio/Video (prioritize explicit smartphone/iPhone over incidental accessory mentions)
  if (/\b(?:apple\s*watch|galaxy\s*watch|pixel\s*watch|smartwatches?|smart\s*watches?|fitness\s*trackers?|smart\s*bands?)\b/i.test(lower)) return 'smartwatch';
  if (/\b(?:iphone\s*(?:\d{1,2}|se)|5g\s*mobile\s*phone|smartphones?)\b/i.test(lower) && !/\b(?:case|cover|charger|cable|adapter|screen\s*protector|tempered\s*glass|earbuds?|airpods?)\s+for\s+iphone\b/i.test(rawLower)) return 'smartphone';
  if (/\b(?:earbuds?|earphones?|airpods?|tws|neckbands?|in-ear)\b/i.test(lower)) return 'earbuds';
  if (/\b(?:headphones?|over-ear\s*headphones?|on-ear\s*headphones?)\b/i.test(lower)) return 'headphones';
  if (/\b(?:headsets?)\b/i.test(lower)) return 'headset';
  if (/\b(?:soundbars?|sound\s*bars?)\b/i.test(lower)) return 'soundbar';
  if (/\b(?:speakers?|bluetooth\s*speakers?)\b/i.test(lower)) return 'speaker';
  if (/\b(?:tvs?|televisions?|smart\s*tvs?|oled\s*tvs?|qled\s*tvs?)\b/i.test(lower)) return 'tv';
  if (/\b(?:projectors?)\b/i.test(lower)) return 'projector';
  if (/\b(?:phones?|smartphones?|iphones?|mobiles?|5g\s*smartphones?)\b/i.test(lower)) return 'smartphone';
  if (/\b(?:vivo\s*[xvty]\d+|oppo\s*(?:find|reno|f|a|k)\s*\w+|iqoo\s*\w+|realme\s*\w+|redmi\s*(?:note\s*)?\w+|poco\s*[xmfc]\d+|oneplus\s*(?:nord|\d+)|galaxy\s*[sazmfe]\d+|pixel\s*\d+)\b/i.test(lower)) return 'smartphone';
  if (/\b(?:action\s*cams?|gopros?|action\s*cameras?)\b/i.test(lower)) return 'action_cam';
  if (/\b(?:cameras?|dslrs?|mirrorless)\b/i.test(lower)) return 'camera';
  if (/\b(?:drones?|quadcopters?)\b/i.test(lower)) return 'drone';

  // 9. Gaming
  if (/\b(?:playstation|ps[45]|xbox|nintendo\s*switch|gaming\s*consoles?)\b/i.test(lower)) return 'gaming_console';
  if (/\b(?:gamepads?|game\s*controllers?|joysticks?|controllers?)\b/i.test(lower)) return 'controller';

  // 10. Personal Care, Automotive, Furniture, Luggage, Fashion & Books
  if (/\b(?:trimmers?|shavers?|hair\s*dryers?|hair\s*straighteners?|epilators?|electric\s*toothbrushes?|serums?|sunscreens?|moisturizers?|face\s*wash|skincare)\b/i.test(lower)) return 'personal_care';
  if (/\b(?:dashcams?|dash\s*cams?|helmets?|tyre\s*inflators?|car\s*chargers?|car\s*vacuums?|jump\s*starters?)\b/i.test(lower)) return 'automotive';
  if (/\b(?:gaming\s*chairs?|office\s*chairs?|ergonomic\s*chairs?|chairs?)\b/i.test(lower)) return 'chair';
  if (/\b(?:gaming\s*desks?|standing\s*desks?|office\s*desks?|desks?)\b/i.test(lower)) return 'desk';
  if (/\b(?:mattresses?|sofas?|bookshelves?|wardrobes?|study\s*tables?)\b/i.test(lower)) return 'furniture';
  if (/\b(?:backpacks?|travel\s*bags?|laptop\s*bags?|suitcases?|trolley\s*bags?|luggage|duffel\s*bags?)\b/i.test(lower)) return 'backpack';
  if (/\b(?:t-?shirts?|shirts?|polos?|jeans|kurtas?|sarees?|dresses?|jackets?)\b/i.test(lower)) return 'tshirt';
  if (/\b(?:shoes?|sneakers?|footwear|sandals?|loafers?)\b/i.test(lower)) return 'shoes';
  if (/\b(?:books?|novels?|textbooks?|stationery|pens?|pencils?|diaries?)\b/i.test(lower)) return 'books_stationery';

  return null;
}

const CANONICAL_CATEGORIES = [
  'smartphone', 'laptop', 'desktop_pc', 'tablet', 'smartwatch', 'audio', 'tv', 'camera',
  'gaming', 'pc_components', 'storage', 'peripherals', 'robotics_components', 'networking',
  'power_accessories', 'smart_home', 'appliance', 'home_kitchen', 'personal_care',
  'fitness_sports', 'furniture', 'luggage_bags', 'automotive', 'fashion', 'books_stationery', 'general'
];

const SUBTYPE_TO_CANONICAL_CATEGORY = {
  // Exact canonical pass-throughs
  smartphone: 'smartphone', laptop: 'laptop', desktop_pc: 'desktop_pc', tablet: 'tablet',
  smartwatch: 'smartwatch', audio: 'audio', tv: 'tv', camera: 'camera', gaming: 'gaming',
  pc_components: 'pc_components', storage: 'storage', peripherals: 'peripherals',
  robotics_components: 'robotics_components', networking: 'networking',
  power_accessories: 'power_accessories', smart_home: 'smart_home', appliance: 'appliance',
  home_kitchen: 'home_kitchen', personal_care: 'personal_care', fitness_sports: 'fitness_sports',
  furniture: 'furniture', luggage_bags: 'luggage_bags', automotive: 'automotive',
  fashion: 'fashion', books_stationery: 'books_stationery', general: 'general',
  // Granular subtypes -> Canonical Goal Categories
  phone: 'smartphone', mobile: 'smartphone',
  earbuds: 'audio', headphones: 'audio', headset: 'audio', soundbar: 'audio', speaker: 'audio', tws: 'audio',
  projector: 'tv', television: 'tv',
  action_cam: 'camera', drone: 'camera',
  vr_headset: 'gaming', gaming_console: 'gaming', controller: 'gaming',
  gpu: 'pc_components', cpu: 'pc_components', motherboard: 'pc_components', ram: 'pc_components',
  memory: 'pc_components', power_supply: 'pc_components', cabinet: 'pc_components', cooling: 'pc_components',
  pc_component: 'pc_components',
  ssd: 'storage', hdd: 'storage', flash_storage: 'storage',
  monitor: 'peripherals', keyboard: 'peripherals', mouse: 'peripherals', mousepad: 'peripherals',
  webcam: 'peripherals', microphone: 'peripherals',
  single_board_computer: 'robotics_components', microcontroller: 'robotics_components',
  sensor: 'robotics_components', motor: 'robotics_components', servo: 'robotics_components',
  step_up_module: 'robotics_components', buck_converter: 'robotics_components', converter_module: 'robotics_components',
  washing_machine: 'appliance', refrigerator: 'appliance', fridge: 'appliance', air_conditioner: 'appliance',
  microwave: 'home_kitchen', vacuum_cleaner: 'home_kitchen', air_purifier: 'home_kitchen', water_purifier: 'home_kitchen',
  cricket_bat: 'fitness_sports', sports_ball: 'fitness_sports', racket: 'fitness_sports',
  treadmill: 'fitness_sports', fitness_equipment: 'fitness_sports', smart_scale: 'fitness_sports',
  chair: 'furniture', desk: 'furniture',
  backpack: 'luggage_bags', suitcase: 'luggage_bags', luggage: 'luggage_bags',
  tshirt: 'fashion', shoes: 'fashion', apparel: 'fashion', footwear: 'fashion',
  book: 'books_stationery', stationery: 'books_stationery',
  fitness_tracker: 'smartwatch', watch: 'smartwatch', wearable: 'smartwatch'
};

const CATEGORY_DISPLAY_LABELS = {
  single_board_computer: 'Single-Board Computer',
  microcontroller: 'Microcontroller',
  robotics_components: 'Embedded & Robotics',
  smartphone: 'Smartphone',
  laptop: 'Laptop',
  desktop_pc: 'Desktop PC',
  tablet: 'Tablet',
  smartwatch: 'Smartwatch',
  audio: 'Audio',
  earbuds: 'Earbuds',
  headphones: 'Headphones',
  speaker: 'Speaker',
  tv: 'TV & Display',
  camera: 'Camera',
  gaming: 'Gaming',
  gaming_console: 'Gaming Console',
  vr_headset: 'VR Headset',
  pc_components: 'PC Component',
  gpu: 'Graphics Card',
  cpu: 'Processor',
  motherboard: 'Motherboard',
  ram: 'Memory (RAM)',
  power_supply: 'Power Supply',
  cabinet: 'PC Cabinet',
  cooling: 'PC Cooling',
  storage: 'Storage',
  ssd: 'SSD Storage',
  hdd: 'Hard Drive',
  peripherals: 'Peripheral',
  monitor: 'Monitor',
  keyboard: 'Keyboard',
  mouse: 'Mouse',
  networking: 'Networking',
  power_accessories: 'Power & Charging',
  smart_home: 'Smart Home',
  appliance: 'Appliance',
  home_kitchen: 'Home & Kitchen',
  personal_care: 'Personal Care',
  fitness_sports: 'Fitness & Sports',
  cricket_bat: 'Cricket Bat',
  furniture: 'Furniture',
  chair: 'Chair',
  desk: 'Desk',
  luggage_bags: 'Luggage & Bags',
  backpack: 'Backpack',
  automotive: 'Automotive',
  fashion: 'Fashion',
  books_stationery: 'Books & Stationery',
  general: 'Product'
};

function mapToCanonicalCategory(rawOrSubtype) {
  if (!rawOrSubtype) return 'general';
  const key = String(rawOrSubtype).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (SUBTYPE_TO_CANONICAL_CATEGORY[key]) return SUBTYPE_TO_CANONICAL_CATEGORY[key];
  const detected = detectProductType(rawOrSubtype);
  if (detected && SUBTYPE_TO_CANONICAL_CATEGORY[detected]) return SUBTYPE_TO_CANONICAL_CATEGORY[detected];
  return CANONICAL_CATEGORIES.includes(key) ? key : 'general';
}

function getCategoryDisplayName(catOrSubtype) {
  if (!catOrSubtype) return 'Product';
  const key = String(catOrSubtype).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return CATEGORY_DISPLAY_LABELS[key] || key.replace(/_/g, ' ').replace(/\w/g, c => c.toUpperCase());
}

const COMPATIBLE_CATEGORY_PAIRS = [
  new Set(['desktop_pc', 'laptop']),
  new Set(['refrigerator', 'fridge', 'appliance', 'washing_machine', 'air_conditioner']),
  new Set(['home_kitchen', 'microwave', 'vacuum_cleaner', 'air_purifier', 'water_purifier', 'appliance']),
  new Set(['earbuds', 'headphones', 'audio', 'headset', 'tws', 'speaker', 'soundbar']),
  new Set(['vr_headset', 'headset', 'gaming', 'gaming_console', 'controller', 'electronics']),
  new Set(['smartphone', 'phone', 'mobile']),
  new Set(['tv', 'television', 'appliance', 'projector']),
  new Set(['smartwatch', 'fitness_tracker', 'watch', 'wearable']),
  new Set(['camera', 'action_cam', 'drone']),
  new Set(['single_board_computer', 'microcontroller', 'robotics_components']),
  new Set(['sensor', 'motor', 'servo', 'step_up_module', 'buck_converter', 'converter_module', 'robotics_components']),
  new Set(['pc_components', 'pc_component', 'gpu', 'cpu', 'motherboard', 'ram', 'memory', 'power_supply', 'cabinet', 'cooling']),
  new Set(['storage', 'ssd', 'hdd', 'flash_storage']),
  new Set(['peripherals', 'monitor', 'keyboard', 'mouse', 'mousepad', 'webcam', 'microphone']),
  new Set(['fitness_sports', 'cricket_bat', 'sports_ball', 'racket', 'treadmill', 'fitness_equipment', 'smart_scale']),
  new Set(['furniture', 'chair', 'desk']),
  new Set(['luggage_bags', 'backpack', 'suitcase', 'luggage']),
  new Set(['fashion', 'tshirt', 'shoes', 'apparel', 'footwear'])
];

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'in', 'on', 'at', 'to', 'of', 'with', 'by',
  'from', 'under', 'below', 'above', 'budget', 'best', 'good', 'buy', 'new', 'rs',
  'inr', 'k', 'want', 'need', 'similar', 'like', 'than', 'this', 'that', 'all', 'any',
  'gaming', 'wireless', 'bluetooth', 'smart', 'pro', 'ultra', 'max', 'portable', 'rechargeable',
  'full', 'size', 'men', 'women', 'boys', 'girls', 'kids', 'adult', 'online', 'india', 'price'
]);

const GENERIC_CATEGORY_NOUNS = new Set([
  'bat', 'bats', 'cricket', 'ball', 'balls', 'phone', 'phones', 'smartphone', 'smartphones',
  'laptop', 'laptops', 'notebook', 'notebooks', 'watch', 'watches', 'smartwatch', 'shoe', 'shoes',
  'sneakers', 'shirt', 'tshirt', 'earbuds', 'headphones', 'speaker', 'monitor', 'keyboard',
  'mouse', 'camera', 'tv', 'tablet', 'ram', 'ssd', 'gpu', 'cpu', 'charger', 'cable', 'bag',
  'backpack', 'chair', 'desk', 'fridge', 'ac', 'cooler', 'bottle', 'book', 'pen', 'pencil',
  'plastic', 'wooden', 'wood', 'leather', 'metal', 'black', 'white', 'blue', 'red', 'green'
]);

const NON_SHOPPING_QUERIES = new Set([
  'gemini', 'google', 'google gemini', 'chatgpt', 'openai', 'claude', 'perplexity',
  'copilot', 'amazon', 'amazon.in', 'flipkart', 'flipkart.com', 'myntra', 'croma',
  'youtube', 'facebook', 'instagram', 'whatsapp', 'gmail', 'mail', 'login', 'signin',
  'sign in', 'weather', 'news', 'translate', 'maps', 'speedtest', 'localhost',
  'home', 'cart', 'checkout', 'orders', 'account', 'settings', 'help', 'support'
]);

const VAGUE_FILLER_WORDS = new Set([
  'best', 'cheap', 'buy', 'good', 'nice', 'item', 'items', 'product', 'products',
  'thing', 'things', 'stuff', 'deal', 'deals', 'offer', 'offers', 'sale', 'price',
  'new', 'top', 'latest', 'online', 'shop', 'store', 'free', 'discount', 'hi', 'hello', 'test'
]);

const KNOWN_SHORT_ACRONYMS = new Set([
  'mrf', 'sg', 'ss', 'gm', 'dsc', 'bdm', 'rtx', 'gtx', 'ssd', 'hdd', 'nvme', 'ddr4', 'ddr5',
  'ram', 'cpu', 'gpu', 'psu', 'pcb', 'sbc', 'rpi', 'ps5', 'ps4', 'tws', 'anc', 'rgb', 'hdmi',
  'usb', 'led', 'lcd', 'uhd', 'fhd', 'qhd', 'hp', 'lg', 'wd', 'tv', 'ac', 'vr', 'pc', 'msi', 'jbl'
]);

function isGibberishToken(tok) {
  const t = (tok || '').toLowerCase();
  if (!t || t.length < 2) return true;
  if (KNOWN_SHORT_ACRONYMS.has(t)) return false;
  if (/^\d+[a-z]{0,2}$/.test(t) || /^[a-z]{1,3}\d+[a-z0-9]*$/.test(t)) return false;
  // 4+ repeated identical chars (e.g. "aaaaa", "zzzz")
  if (/(.)\1{3,}/.test(t)) return true;
  // Common keyboard mashes
  if (/(?:asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|wert|erty|rtyu|tyui|yuio|uiop|zxcv|xcvb|cvbn|vbnm)/.test(t)) return true;
  // 5+ letter purely alphabetic token with zero vowels
  if (/^[a-z]{5,}$/.test(t) && !/[aeiouy]/.test(t)) return true;
  // 6+ letter purely alphabetic token with 5+ consecutive consonants
  if (/^[a-z]{6,}$/.test(t) && /[bcdfghjklmnpqrstvwxz]{5,}/.test(t)) return true;
  return false;
}

/**
 * Strict Search Reference Gate:
 * Returns true ONLY for meaningful shopping/product search queries.
 * Rejects gibberish, random strings, single chars/numbers, navigation queries,
 * overly vague 1-word fillers, and multi-clause non-product sentences.
 */
function isMeaningfulShoppingSearch(q) {
  if (!q || typeof q !== 'string') return false;
  const normalized = normalizeQueryText(q).toLowerCase();
  if (normalized.length < 2) return false;
  if (NON_SHOPPING_QUERIES.has(normalized)) return false;
  if (/^\d+$/.test(normalized)) return false;
  if (/^[^a-z0-9]+$/.test(normalized)) return false;

  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 12) return false;

  // Single vague filler word ("best", "cheap", "buy")
  if (words.length === 1 && (VAGUE_FILLER_WORDS.has(words[0]) || words[0].length < 2)) {
    return false;
  }

  // Multi-clause conversational non-product sentences
  if (words.length >= 6 && /\b(?:how\s+do\s+i|why\s+is|can\s+you|please\s+tell|what\s+happened|who\s+is|where\s+is\s+my)\b/i.test(normalized)) {
    return false;
  }

  // Reject if all meaningful tokens look like gibberish / keyboard mash
  const nonStop = words.filter(w => !STOP_WORDS.has(w) && !VAGUE_FILLER_WORDS.has(w));
  if (nonStop.length === 0) return false;
  const validCount = nonStop.filter(w => !isGibberishToken(w)).length;
  if (validCount === 0) return false;
  if (nonStop.length >= 2 && (validCount / nonStop.length) < 0.5) return false;

  return true;
}

function isNonShoppingQuery(q) {
  return !isMeaningfulShoppingSearch(q);
}

/**
 * Dynamically extracts distinctive brand/qualifier tokens from a search query
 * (works even for brands outside KNOWN_BRANDS, e.g. "MRF bat", "ZAP cricket bat", "Kashmir Willow").
 */
function extractDistinctiveQueryQualifiers(normalizedQuery) {
  const words = (normalizedQuery || '').toLowerCase().split(/\s+/).filter(Boolean);
  const qualifiers = [];
  for (const w of words) {
    if (w.length < 2 || STOP_WORDS.has(w) || VAGUE_FILLER_WORDS.has(w) || GENERIC_CATEGORY_NOUNS.has(w)) continue;
    if (/^\d+(?:gb|tb|mb|mah|hz|mp|w|ml|gm|kg)?$/i.test(w)) continue;
    qualifiers.push(w);
  }
  return qualifiers;
}

const NON_BRAND_ADJECTIVES = new Set([
  'heavy', 'popular', 'lightweight', 'original', 'premium', 'waterproof', 'durable',
  'professional', 'classic', 'standard', 'deluxe', 'super', 'ultra', 'best', 'new',
  'genuine', 'authentic', 'high', 'quality', 'hard', 'soft', 'mini', 'large', 'small',
  'medium', 'junior', 'senior', 'adult', 'kids', 'boys', 'girls', 'mens', 'womens',
  'handcrafted', 'handmade', 'natural', 'imported', 'special', 'edition', 'combo', 'pack'
]);

function extractLeadingListingBrand(title, explicitBrand = null) {
  const known = extractBrand(title);
  if (known) return known;
  if (explicitBrand && typeof explicitBrand === 'string') {
    const cleanB = explicitBrand.trim();
    const firstTok = cleanB.toLowerCase().split(/\s+/)[0];
    if (cleanB.length >= 2 && !NON_BRAND_ADJECTIVES.has(firstTok) && !STOP_WORDS.has(firstTok) && !GENERIC_CATEGORY_NOUNS.has(firstTok)) {
      return cleanB;
    }
  }
  return null;
}

function buildSearchReference(rawQuery, store = '', ttlMs = 2 * 60 * 60 * 1000) {
  if (!isMeaningfulShoppingSearch(rawQuery)) return null;
  const normalizedQuery = normalizeQueryText(rawQuery);
  const tokens = tokenizeMeaningful(normalizedQuery);
  const knownBrand = extractBrand(normalizedQuery);
  const qualifiers = extractDistinctiveQueryQualifiers(normalizedQuery);
  const inferredBrand = knownBrand || (qualifiers.length > 0 ? qualifiers[0] : null);
  const inferredModel = extractModelVariant(normalizedQuery);
  return {
    rawQuery: String(rawQuery).trim(),
    normalizedQuery,
    tokens,
    qualifiers,
    inferredBrand,
    inferredModel,
    store: store || '',
    timestamp: Date.now(),
    ttlMs
  };
}

function extractModelVariant(text) {
  if (!text) return null;
  const lower = normalizeQueryText(text).toLowerCase();

  // Raspberry Pi sub-models (Zero 2W, Zero W, Zero, Pico 2W/2/W, CM4/CM5, 400/500, Pi 1-5)
  const rpiZero = lower.match(/\b(?:raspberry[\s\-_+]*pi|rpi)[\s\-_+]*zero(?:[\s\-_+]*(2[\s\-_+]*w|2|w))?\b/i);
  if (rpiZero) {
    const sub = (rpiZero[1] || '').replace(/[\s\-_+]+/g, '').toUpperCase();
    const ver = sub ? `zero ${sub.toLowerCase()}` : 'zero';
    const lbl = sub ? `Raspberry Pi Zero ${sub}` : 'Raspberry Pi Zero';
    return { family: 'Raspberry Pi', version: ver, label: lbl };
  }
  const rpiPico = lower.match(/\b(?:(?:raspberry[\s\-_+]*pi|rpi)[\s\-_+]*)?pico(?:[\s\-_+]*(2[\s\-_+]*w|2|w|h|wh))?\b/i);
  if (rpiPico && (/\b(?:raspberry|rpi|rp2040|rp2350|microcontroller|board|pico\s*[2wh])\b/i.test(lower) || /^pico\b/i.test(lower))) {
    const sub = (rpiPico[1] || '').replace(/[\s\-_+]+/g, '').toUpperCase();
    const ver = sub ? `pico ${sub.toLowerCase()}` : 'pico';
    const lbl = sub ? `Raspberry Pi Pico ${sub}` : 'Raspberry Pi Pico';
    return { family: 'Raspberry Pi', version: ver, label: lbl };
  }
  const rpiChip = lower.match(/\b(rp2040|rp2350[a-z]?)\b/i);
  if (rpiChip) {
    const chip = rpiChip[1].toUpperCase();
    return { family: 'Raspberry Pi', version: chip.toLowerCase(), label: `Raspberry Pi ${chip}` };
  }
  const rpiCm = lower.match(/\b(?:(?:raspberry[\s\-_+]*pi|rpi)[\s\-_+]*)?(?:compute[\s\-_+]*module|cm)[\s\-_+]*([345])\b/i);
  if (rpiCm) {
    return { family: 'Raspberry Pi', version: `cm${rpiCm[1]}`, label: `Raspberry Pi CM${rpiCm[1]}` };
  }
  const rpiKbd = lower.match(/\b(?:raspberry[\s\-_+]*pi|rpi)[\s\-_+]*(400|500)\b/i);
  if (rpiKbd) {
    return { family: 'Raspberry Pi', version: rpiKbd[1], label: `Raspberry Pi ${rpiKbd[1]}` };
  }
  const rpi = lower.match(/\b(?:raspberry[\s\-_+]*pi|rpi)[\s\-_+]*(\d+)(?:[\s\-_+]*(?:model[\s\-_+]*)?[ab]\+?)?\b/i);
  if (rpi) return { family: 'Raspberry Pi', version: rpi[1], label: `Raspberry Pi ${rpi[1]}` };

  const iphone = lower.match(/\b(?:iphone)[\s\-_+]*(se(?:[\s\-_+]*\d)?|\d{1,2}(?:e)?(?:[\s\-_+]*(?:pro[\s\-_+]*max|pro|plus|mini))?)\b/i);
  if (iphone) {
    const clean = iphone[1].replace(/[\s\-_+]+/g, ' ').trim();
    return { family: 'iPhone', version: clean, label: `iPhone ${clean.replace(/\b\w/g, c => c.toUpperCase())}` };
  }

  const oneplus = lower.match(/\b(?:oneplus)[\s\-_+]*(nord[\s\-_+]*(?:ce[\s\-_+]*)?\d+[a-z]?|\d{1,2}[rt]?)\b/i);
  if (oneplus) {
    const clean = oneplus[1].replace(/[\s\-_+]+/g, ' ').trim();
    return { family: 'OnePlus', version: clean, label: `OnePlus ${clean.toUpperCase()}` };
  }

  const macbook = lower.match(/\bmacbook[\s\-_+]*(air|pro)(?:[\s\-_+]*(m[1-5](?:[\s\-_+]*(?:pro|max|ultra))?))?\b/i);
  if (macbook) {
    const ver = [macbook[1], macbook[2]].filter(Boolean).join(' ').replace(/[\s\-_+]+/g, ' ').trim();
    return { family: 'MacBook', version: ver, label: `MacBook ${ver.replace(/\b\w/g, c => c.toUpperCase())}` };
  }

  const ipad = lower.match(/\bipad[\s\-_+]*(pro|air|mini|\d{1,2}(?:th|st|nd|rd)?)(?:[\s\-_+]*(m[1-5]))?\b/i);
  if (ipad) {
    const ver = [ipad[1], ipad[2]].filter(Boolean).join(' ').replace(/[\s\-_+]+/g, ' ').trim();
    return { family: 'iPad', version: ver, label: `iPad ${ver.replace(/\b\w/g, c => c.toUpperCase())}` };
  }

  const vivo = lower.match(/\b(?:vivo)[\s\-_+]*([xvty][\s\-_+]*\d{2,3}(?:[\s\-_+]*(?:pro|plus|fe|ultra))?)/i);
  if (vivo) return { family: 'Vivo', version: vivo[1].replace(/[\s\-_+]+/g, '').toLowerCase(), label: `Vivo ${vivo[1].toUpperCase()}` };

  const rtx = lower.match(/\b(?:rtx|gtx)[\s\-_+]*(\d{3,4}(?:[\s\-_+]*ti|[\s\-_+]*super)?)/i);
  if (rtx) return { family: 'GeForce GPU', version: rtx[1].replace(/[\s\-_+]+/g, ' ').trim(), label: rtx[0].toUpperCase() };

  const rx = lower.match(/\b(?:radeon[\s\-_+]*rx|rx)[\s\-_+]*(\d{4}(?:[\s\-_+]*xt)?)/i);
  if (rx) return { family: 'Radeon GPU', version: rx[1].replace(/[\s\-_+]+/g, ' ').trim(), label: `RX ${rx[1]}` };

  const galaxy = lower.match(/\b(?:galaxy[\s\-_+]*s|s)[\s\-_+]*(\d{2}(?:[\s\-_+]*(?:ultra|plus|fe))?)/i);
  if (galaxy) return { family: 'Galaxy S', version: galaxy[1].replace(/[\s\-_+]+/g, ' ').trim(), label: `Galaxy S${galaxy[1]}` };

  const pixel = lower.match(/\b(?:pixel)[\s\-_+]*(\d+(?:[\s\-_+]*(?:pro[\s\-_+]*xl|pro|a))?)/i);
  if (pixel) return { family: 'Pixel', version: pixel[1].replace(/[\s\-_+]+/g, ' ').trim(), label: `Pixel ${pixel[1]}` };

  const ps = lower.match(/\b(?:playstation|ps)[\s\-_+]*(\d(?:[\s\-_+]*(?:pro|slim))?)/i);
  if (ps) return { family: 'PlayStation', version: ps[1].replace(/[\s\-_+]+/g, ' ').trim(), label: `PlayStation ${ps[1]}` };

  const gopro = lower.match(/\b(?:hero|gopro[\s\-_+]*hero)[\s\-_+]*(\d+)/i);
  if (gopro) return { family: 'GoPro Hero', version: gopro[1], label: `Hero ${gopro[1]}` };

  const watch = lower.match(/\b(?:apple[\s\-_+]*watch[\s\-_+]*(?:series[\s\-_+]*(\d+)|ultra[\s\-_+]*(\d)?|se)|series[\s\-_+]*(\d+))/i);
  if (watch) {
    const v = watch[1] || watch[3] || (watch[2] ? `ultra ${watch[2]}` : (lower.includes('ultra') ? 'ultra' : 'se'));
    return { family: 'Apple Watch', version: v, label: `Apple Watch ${v.replace(/\b\w/g, c => c.toUpperCase())}` };
  }

  return null;
}

function detectListingFormFactor(title) {
  if (!title) return null;
  const lower = normalizeQueryText(title).toLowerCase();
  if (/\b(?:starter\s*kit|combo\s*kit|complete\s*kit|all[\s-]*in[\s-]*one\s*kit|developer\s*kit|desktop\s*kit|basic\s*kit|kit\s+with|bundle)\b/i.test(lower)) {
    return 'kit';
  }
  if (/\b(?:raspberry\s*pi|arduino|esp32|single\s*board)\b/i.test(lower) && /\bwith\s+(?:case|enclosure|power\s*supply|adapter|sd\s*card|cooler|fan|heatsink|hdmi)\b/i.test(lower)) {
    return 'kit';
  }
  if (/\b(?:single\s*board\s*computer|sbc|raspberry\s*pi\d*|arduino|esp32|microcontroller|model\s*[ab]\+?)\b/i.test(lower)) {
    return 'board';
  }
  return null;
}

function tokenizeMeaningful(text) {
  if (!text) return [];
  return normalizeQueryText(text).toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2 && !STOP_WORDS.has(t) && isNaN(t));
}

function areTypesCompatible(t1, t2) {
  if (!t1 || !t2 || t1 === t2) return true;
  for (const pair of COMPATIBLE_CATEGORY_PAIRS) {
    if (pair.has(t1) && pair.has(t2)) return true;
  }
  return false;
}

/**
 * Returns matched accessory word ONLY if the accessory is the PRIMARY product noun,
 * never when it appears as a bundled freebie ("with Free Bat Cover", "| Free Cover", "+ Bag").
 */
function detectStandaloneAccessory(productTitle, queryText = '') {
  const qLower = normalizeQueryText(queryText).toLowerCase();
  const goalHasAccessory = Array.from(ACCESSORY_WORDS).some(acc => {
    const regex = new RegExp(`\\b${acc.replace(/\s+/g, '\\s+')}\\b`, 'i');
    return regex.test(qLower);
  });
  if (goalHasAccessory) return null;

  const rawLower = normalizeQueryText(productTitle || '').toLowerCase();

  // Sensor module kits (e.g. "37-in-1 Sensor Module Kit for Raspberry Pi", "37-in-1 Sensors Kit") are accessories when user wants an SBC
  if (
    /\b(?:sensors?\s*modules?\s*kit|sensors?\s*kit|sensors?\s*modules?)\b/i.test(rawLower) &&
    !/\bsensors?\b/i.test(qLower) &&
    !/\b(?:single\s*board\s*computer|sbc|\d+\s*gb\s*ram)\b/i.test(rawLower)
  ) {
    return 'sensor module kit';
  }

  // Compatibility-prefixed replacement parts (e.g. "Compatible with iPhone 15 - OLED Screen with Touch Digitizer")
  if (/^(?:compatible\s+with|replacement\s+for|designed\s+for|for)\b/i.test(rawLower)) {
    const partMatch = rawLower.match(/\b(oled\s*screen|touch\s*digitizer|digitizer|display\s*replacement|screen\s*replacement|lcd\s*display|lcd\s*screen|screen\s*protector|tempered\s*glass|case|cover|strap|band|charger|cable|adapter|battery|dock)\b/i);
    if (partMatch) return partMatch[1].toLowerCase();
  }

  // Never flag a Starter Kit / Combo Kit / Bundle that includes the main board/device as "Accessory Only"
  if (detectListingFormFactor(productTitle || '') === 'kit') {
    return null;
  }

  const strippedTitle = stripSecondaryModifiers(productTitle || '');
  // If the stripped title clearly contains a primary non-accessory product noun that matches the query,
  // it is NOT an accessory (e.g. "SG Kashmir Willow Cricket Bat Full Size | Free Cover")
  const primarySegment = strippedTitle.split(/[|,;(\[]/)[0] || strippedTitle;
  const qType = detectProductType(qLower);
  const primaryType = detectProductType(primarySegment);

  // Check if an accessory word is actually present in the stripped primary segment
  const STANDALONE_UNAMBIGUOUS_ACCESSORIES = new Set([
    'power supply', 'pd power supply', 'power adapter', 'pd adapter', 'charging dock',
    'camera module', 'oled module', 'display module', 'lcd module',
    'oled screen', 'touch digitizer', 'digitizer', 'display replacement', 'screen replacement',
    'lcd display', 'lcd screen', 'sensor module', 'sensor kit', 'sensor module kit',
    'touchscreen', 'expansion board', 'hat', 'ribbon cable', 'jumper wire', 'breadboard',
    'active cooler', 'cooling fan', 'heatsink'
  ]);

  for (const acc of ACCESSORY_WORDS) {
    const regex = new RegExp(`\\b${acc.replace(/\s+/g, '\\s+')}\\b`, 'i');
    const targetText = STANDALONE_UNAMBIGUOUS_ACCESSORIES.has(acc) ? strippedTitle : primarySegment;
    if (regex.test(targetText)) {
      // Unambiguous maker/hardware accessories are ALWAYS accessories when the listing is not a kit/board-with-RAM
      if (STANDALONE_UNAMBIGUOUS_ACCESSORIES.has(acc) && !/\b(?:single\s*board\s*computer|sbc|\d+\s*gb\s*ram)\b/i.test(rawLower)) {
        return acc;
      }
      // If the primary segment's core product noun matches the query's product type AND the accessory word
      // comes AFTER the main product noun (e.g. "Cricket Bat Full Size Cover" vs "Silicone Cover for iPhone"),
      // only flag as accessory when the accessory word is NOT merely trailing a matched main product.
      if (qType && primaryType && areTypesCompatible(qType, primaryType)) {
        const accIdx = primarySegment.search(regex);
        const isExplicitAccessoryFor = new RegExp(`\\b${acc.replace(/\s+/g, '\\s+')}\\s+(?:for|compatible|to\\s+fit)\\b`, 'i').test(primarySegment);
        if (!isExplicitAccessoryFor && accIdx > primarySegment.length * 0.6) {
          continue;
        }
      }
      return acc;
    }
  }
  return null;
}

class FitChecker {
  static normalizeQueryText(q) {
    return normalizeQueryText(q);
  }

  static isMeaningfulShoppingSearch(q) {
    return isMeaningfulShoppingSearch(q);
  }

  static isNonShoppingQuery(q) {
    return isNonShoppingQuery(q);
  }

  static buildSearchReference(rawQuery, store = '', ttlMs = 2 * 60 * 60 * 1000) {
    return buildSearchReference(rawQuery, store, ttlMs);
  }

  static detectProductType(text) {
    return detectProductType(text);
  }

  static extractModelVariant(text) {
    return extractModelVariant(text);
  }

  static mapToCanonicalCategory(rawOrSubtype) {
    return mapToCanonicalCategory(rawOrSubtype);
  }

  static getCategoryDisplayName(catOrSubtype) {
    return getCategoryDisplayName(catOrSubtype);
  }

  /**
   * Dedicated evaluator for ephemeral Search References (Redesigned State C).
   */
  static evaluateSearchReference(searchRef, product) {
    if (!searchRef || !searchRef.normalizedQuery || !product || !product.title) {
      return {
        status: 'grey',
        score: 0,
        pillLabel: 'Price & Deal Check',
        matchType: 'neutral',
        reason: 'Product overview ready.',
        bottleneck: null
      };
    }
    const syntheticGoal = {
      status: 'INFERRED',
      raw_text_scrubbed: searchRef.normalizedQuery,
      category: 'general',
      searchReference: searchRef
    };
    return this.evaluate(syntheticGoal, product);
  }

  /**
   * Evaluate a product against an explicit Goal (State B) or Search Reference (State C).
   * @returns {Object} { status, score, pillLabel, matchType, reason, bottleneck }
   */
  static evaluate(goal, product) {
    if (!product || !product.title) {
      return {
        status: 'red',
        score: 0,
        pillLabel: 'Different Product',
        matchType: 'invalid',
        reason: 'Product details could not be read on this page.',
        bottleneck: null
      };
    }

    if (!goal || (!goal.category && !goal.raw_text_scrubbed) || goal.status === 'NONE') {
      return {
        status: 'grey',
        score: 0,
        pillLabel: 'Price & Deal Check',
        matchType: 'neutral',
        reason: 'No active buying goal set.',
        bottleneck: null
      };
    }

    const isSearchRef = goal.status === 'INFERRED' || goal.status === 'SEARCH_REFERENCE';
    const query = normalizeQueryText(goal.raw_text_scrubbed || goal.title || 'your search');

    // Strict Search Reference Gate for gibberish / non-shopping queries
    if (isSearchRef && !isMeaningfulShoppingSearch(query)) {
      return {
        status: 'grey',
        score: 0,
        pillLabel: 'Price & Deal Check',
        matchType: 'stale_inferred',
        reason: 'Product details verified on this page.',
        bottleneck: null,
        staleInferred: true
      };
    }

    const price = product.price || 0;
    const maxBudget = goal.max_price_inr || null;
    const req = goal.requirements || {};
    const specs = product.specs || {};
    const goalCat = (goal.category || '').toLowerCase();
    const productCat = (product.category || '').toLowerCase();

    const goalText = normalizeQueryText((goal.raw_text_scrubbed || '') + ' ' + (goal.category || '')).toLowerCase();
    const productText = ((product.title || '') + ' ' + (product.category || '') + ' ' + (product.description_bullets || []).join(' ')).toLowerCase();
    const productTitleLower = normalizeQueryText(product.title || '').toLowerCase();

    // 0. Bundle-Aware Accessory False-Positive Guard
    const matchedAccessory = detectStandaloneAccessory(product.title || '', goalText);
    if (matchedAccessory) {
      return {
        status: 'yellow',
        score: 40,
        pillLabel: isSearchRef ? 'Accessory Only' : 'Accessory Item',
        matchType: 'accessory',
        reason: isSearchRef
          ? `Accessory for "${query}", not the main item.`
          : `This is a ${matchedAccessory}/accessory rather than the main product.`,
        bottleneck: null
      };
    }

    const goalType = detectProductType(goalText) || (goalCat !== 'general' && goalCat !== 'electronics' ? goalCat : null);
    const prodType = detectProductType(product.title || '') || detectProductType(productText) || (productCat !== 'general' && productCat !== 'electronics' ? productCat : null);

    const gTokens = tokenizeMeaningful(goal.raw_text_scrubbed || goalText);
    const pTokens = tokenizeMeaningful(productText);
    const matchedTokens = gTokens.filter(gt => pTokens.includes(gt) || productText.includes(gt));
    const overlapRatio = gTokens.length > 0 ? (matchedTokens.length / gTokens.length) : 0;

    // 1. Product Type / Category Compatibility
    if (goalType && prodType && !areTypesCompatible(goalType, prodType) && overlapRatio < 0.5) {
      return {
        status: 'red',
        score: 20,
        pillLabel: 'Different Product',
        matchType: 'unrelated',
        reason: isSearchRef
          ? `Different product category than "${query}".`
          : `Your goal is for a ${goalType.replace(/_/g, ' ')}, while this is a ${prodType.replace(/_/g, ' ')}.`,
        bottleneck: null
      };
    }

    // 1b. Hardware Platform / Ecosystem Guard (e.g. "raspberry pi" vs Arduino / ESP32 / STM32 boards)
    const strippedProdForPlatform = stripSecondaryModifiers(productTitleLower);
    const goalWantsRpi = /\b(?:raspberry\s*pi|rpi)\b/i.test(goalText) && !/\b(?:arduino|esp32|esp8266|stm32)\b/i.test(goalText);
    const goalWantsArduino = /\barduino\b/i.test(goalText) && !/\b(?:raspberry\s*pi|rpi)\b/i.test(goalText);
    const prodIsOtherMicrocontroller = /\b(?:arduino|esp32|esp8266|stm32)\b/i.test(strippedProdForPlatform) && !/\b(?:raspberry\s*pi|rpi)\b/i.test(strippedProdForPlatform);
    const prodIsRpiOnly = /\b(?:raspberry\s*pi|rpi)\b/i.test(strippedProdForPlatform) && !/\barduino\b/i.test(strippedProdForPlatform);
    if ((goalWantsRpi && prodIsOtherMicrocontroller) || (goalWantsArduino && prodIsRpiOnly)) {
      return {
        status: 'red',
        score: 22,
        pillLabel: 'Different Product',
        matchType: 'platform_mismatch',
        reason: isSearchRef
          ? `You searched "${query}" — this listing is for a different hardware platform.`
          : `Different hardware platform than your saved goal.`,
        bottleneck: null
      };
    }

    // 2. Keyword Overlap Guard (Detect completely unrelated generic products)
    if (!goalType || !prodType || goalType === 'general' || prodType === 'general') {
      if (gTokens.length > 0 && pTokens.length > 0) {
        const hasOverlap = matchedTokens.length > 0 || (goalType && prodType && areTypesCompatible(goalType, prodType));
        if (!hasOverlap) {
          return {
            status: 'red',
            score: 15,
            pillLabel: 'Different Product',
            matchType: 'unrelated',
            reason: isSearchRef
              ? `Unrelated to your search "${query}".`
              : 'This listing does not match your saved buying goal.',
            bottleneck: null
          };
        }
      }
    }

    // 3. Model Generation Mismatch Guard (e.g. Raspberry Pi 5 vs Pi 4, iPhone 15 vs iPhone 14)
    const goalModel = extractModelVariant(goalText);
    const prodModel = extractModelVariant(product.title || '');
    if (goalModel && prodModel && goalModel.family === prodModel.family && goalModel.version !== prodModel.version) {
      return {
        status: 'yellow',
        score: 60,
        pillLabel: isSearchRef ? 'Similar Variant' : 'Close Match',
        matchType: 'variant_mismatch',
        reason: isSearchRef
          ? `You searched "${query}" — this listing is ${prodModel.label}.`
          : `Specs are close, but you wanted ${goalModel.label} and this is ${prodModel.label}.`,
        bottleneck: null
      };
    }
    if (isSearchRef && goalModel && !prodModel) {
      return {
        status: 'yellow',
        score: 58,
        pillLabel: 'Similar Variant',
        matchType: 'variant_mismatch',
        reason: `You searched "${query}" (${goalModel.label}) — this listing does not specify that model generation.`,
        bottleneck: null
      };
    }

    // 4. Semantic & Dynamic Brand / Qualifier Check (works for BOTH known & unknown brands like MRF vs Symactive/ZAP)
    const goalBrand = extractBrand(goal.raw_text_scrubbed || goal.brand);
    const prodBrand = extractBrand(product.title || product.brand);
    if (goalBrand && prodBrand && goalBrand.toLowerCase() !== prodBrand.toLowerCase()) {
      return {
        status: isSearchRef ? 'yellow' : 'yellow',
        score: 52,
        pillLabel: isSearchRef ? 'Different Brand' : 'Close Match',
        matchType: 'different_brand',
        reason: isSearchRef
          ? `You searched "${query}" — this is listed by ${prodBrand}.`
          : `You wanted ${goalBrand}, while this listing is by ${prodBrand}.`,
        bottleneck: null
      };
    }

    // Dynamic unknown-brand & qualifier check for Search References (e.g. "MRF bat" vs "Symactive Plastic Bat", "MRF Kashmir Willow" vs "ZAP")
    if (isSearchRef) {
      const normalizeCompoundTerms = (s) => String(s || '')
        .replace(/\b(pi|rpi)(\d)\b/gi, '$1 $2')
        .replace(/\bair\s*fryers?\b/gi, 'air fryer')
        .replace(/\bsmart\s*watch(?:es)?\b/gi, 'smart watch')
        .replace(/\bpower\s*banks?\b/gi, 'power bank')
        .replace(/\bsound\s*bars?\b/gi, 'sound bar')
        .replace(/\bhair\s*dryers?\b/gi, 'hair dryer')
        .replace(/\bdash\s*cams?\b/gi, 'dash cam')
        .replace(/\bear\s*buds?\b/gi, 'earbuds')
        .replace(/\bhead\s*phones?\b/gi, 'headphones')
        .replace(/\bover\s*ear\b/gi, 'over ear');

      const normalizedTitleForQuals = normalizeCompoundTerms(productTitleLower);
      const normalizedQueryForQuals = normalizeCompoundTerms(query);
      const qualifiers = extractDistinctiveQueryQualifiers(normalizedQueryForQuals);
      const KNOWN_NVME_SSD_RE = /\b(?:990\s*pro|980\s*pro|970\s*evo|990\s*evo|sn850x?|sn770|sn580|sn570|t500|p3\s*plus|p5\s*plus|kc3000|fury\s*renegade|mp600|firecuda\s*5[23]0|pcie\s*(?:gen\s*)?[345](?:\.0)?|m\.2)\b/i;
      const missingQualifiers = qualifiers.filter(qTok => {
        if (qTok === 'nvme' && prodType === 'ssd' && KNOWN_NVME_SSD_RE.test(normalizedTitleForQuals)) {
          return false;
        }
        return !new RegExp(`\\b${qTok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(normalizedTitleForQuals);
      });
      const isBookWithMatchedTitle = Boolean(
        (prodType === 'books_stationery' || goalType === 'books_stationery' || /\b(?:atomic\s+habits|paperback|hardcover|book|novel|edition)\b/i.test(normalizedTitleForQuals)) &&
        qualifiers.length >= 2 &&
        (qualifiers.length - missingQualifiers.length) >= 2 &&
        !missingQualifiers.includes(qualifiers[0])
      );
      if (missingQualifiers.length > 0 && !isBookWithMatchedTitle) {
        const listingBrand = extractLeadingListingBrand(product.title || '', product.brand || null);
        const searchedBrandLabel = goalBrand || (qualifiers[0] ? (qualifiers[0].length <= 3 ? qualifiers[0].toUpperCase() : qualifiers[0].charAt(0).toUpperCase() + qualifiers[0].slice(1)) : missingQualifiers[0]);
        const brandMissing = Boolean(goalBrand && !new RegExp(`\\b${goalBrand.toLowerCase()}\\b`, 'i').test(normalizedTitleForQuals));
        const isUnbrandedMatchedCategory = Boolean(!goalBrand && goalType && prodType && areTypesCompatible(goalType, prodType));
        if (brandMissing || (!isUnbrandedMatchedCategory && qualifiers.length > 0 && missingQualifiers[0] === qualifiers[0])) {
          return {
            status: 'yellow',
            score: 55,
            pillLabel: 'Different Brand',
            matchType: 'different_brand',
            reason: listingBrand
              ? `You searched "${query}" — this is listed by ${listingBrand}.`
              : `You searched "${query}" — this listing does not appear to be ${searchedBrandLabel}.`,
            bottleneck: null
          };
        }
        return {
          status: 'yellow',
          score: 62,
          pillLabel: 'Similar Variant',
          matchType: 'qualifier_mismatch',
          reason: `You searched "${query}" — this listing does not specify "${missingQualifiers.slice(0, 2).join(' ')}".`,
          bottleneck: null
        };
      }
    }

    // 4b. Hardware Spec / Variant Check (RAM capacity comparison for SBCs, phones, and peripherals)
    const isPC = (goalCat === 'desktop_pc' || goalCat === 'laptop' || goalType === 'desktop_pc' || goalType === 'laptop');
    const nonTechCategories = new Set(['shoes', 'tshirt', 'backpack', 'apparel', 'fashion', 'chair', 'desk', 'footwear', 'vr_headset', 'cricket_bat']);
    if (!isPC && !nonTechCategories.has(goalType) && !nonTechCategories.has(prodType)) {
      const extractRam = (text, sp) => {
        if (sp && sp.ram_gb) return sp.ram_gb;
        if (sp && sp.ram) {
          const m = String(sp.ram).match(/(\d+)\s*gb/i);
          if (m) return parseInt(m[1], 10);
        }
        const cleaned = String(text || '')
          .replace(/\b\d+\s*gb\s*(?:gddr\d+x?|vram|rtx\s*\d{3,4}|gtx\s*\d{3,4}|radeon\s*rx\s*\d{3,4}|graphics)\b/gi, ' ')
          .replace(/\b(?:rtx|gtx|radeon\s*rx)\s*\d{3,4}(?:\s*ti|\s*super)?\s*(?:\(?\d+\s*gb\)?)?/gi, ' ');
        const explicit = cleaned.match(/\b(\d+)\s*(?:gb|g)\s*(?:ddr[345]|lpddr[345]x?|ram|memory)\b/i) ||
                         cleaned.match(/\b(?:ram|memory)\s*[:\-]?\s*(\d+)\s*(?:gb|g)\b/i);
        if (explicit) return parseInt(explicit[1], 10);
        const match = cleaned.match(/\b(\d+)\s*(?:gb|g)\b/i);
        return match ? parseInt(match[1], 10) : null;
      };

      const goalRam = req.min_ram_gb || extractRam(goalText, null);
      const prodRam = extractRam(productText, specs);

      if (goalRam && prodRam && prodRam < goalRam) {
        return {
          status: isSearchRef ? 'yellow' : 'red',
          score: 45,
          pillLabel: isSearchRef ? 'Similar Variant' : 'Different Product',
          matchType: 'spec_mismatch',
          reason: isSearchRef
            ? `You searched "${query}" (${goalRam}GB RAM) — this listing has ${prodRam}GB RAM.`
            : `Needs ${goalRam}GB RAM; this model has ${prodRam}GB.`,
          bottleneck: null
        };
      }

      // Storage capacity check for dedicated storage devices (SSD / HDD / Flash Storage: 1TB = 1024GB vs 256GB / 512GB)
      const STORAGE_TYPES = new Set(['ssd', 'hdd', 'flash_storage', 'storage']);
      if (STORAGE_TYPES.has(goalType) || STORAGE_TYPES.has(prodType)) {
        const extractStorageGb = (text) => {
          if (!text) return null;
          const tbMatch = text.match(/\b(\d+(?:\.\d+)?)\s*tb\b/i);
          if (tbMatch) return Math.round(parseFloat(tbMatch[1]) * 1024);
          const gbMatch = text.match(/\b(32|64|120|128|240|250|256|480|500|512|960|1000|1024|2000|2048|4000|4096)\s*gb\b/i);
          if (gbMatch) return parseInt(gbMatch[1], 10);
          return null;
        };
        const goalStorageGb = extractStorageGb(goalText);
        const prodStorageGb = extractStorageGb(productTitleLower);
        if (goalStorageGb && prodStorageGb && prodStorageGb !== goalStorageGb) {
          const fmtCap = (gb) => gb >= 1024 && gb % 1024 === 0 ? `${gb / 1024}TB` : `${gb}GB`;
          return {
            status: isSearchRef ? 'yellow' : 'red',
            score: 50,
            pillLabel: isSearchRef ? 'Similar Variant' : 'Different Product',
            matchType: 'spec_mismatch',
            reason: isSearchRef
              ? `You searched "${query}" (${fmtCap(goalStorageGb)}) — this listing is ${fmtCap(prodStorageGb)}.`
              : `Target storage is ${fmtCap(goalStorageGb)}, while this drive is ${fmtCap(prodStorageGb)}.`,
            bottleneck: null
          };
        }
      }
    }

    // 5. Category-Specific Hardware PC Evaluation
    if (goalCat === 'desktop_pc' || goalCat === 'laptop' || goalType === 'desktop_pc' || goalType === 'laptop') {
      return this._evaluatePC(goal, product, maxBudget, price, specs, isSearchRef, query);
    }

    // 6. Budget Constraint Evaluation for Non-PC Products
    if (maxBudget) {
      if (price > maxBudget * 1.20) {
        return {
          status: 'red',
          score: 25,
          pillLabel: 'Over Budget',
          matchType: 'over_budget',
          reason: `₹${(price - maxBudget).toLocaleString('en-IN')} over your ₹${maxBudget.toLocaleString('en-IN')} limit.`,
          bottleneck: null
        };
      }
      if (price > maxBudget) {
        return {
          status: 'yellow',
          score: 65,
          pillLabel: 'Close Match',
          matchType: 'slightly_over_budget',
          reason: `Matches specs, but ₹${(price - maxBudget).toLocaleString('en-IN')} over your ₹${maxBudget.toLocaleString('en-IN')} limit.`,
          bottleneck: null
        };
      }
    }

    // 7. Broad / Under-Specified State C Search Classification (e.g. "raspberry pi", "iphone", "ssd", "headphones")
    if (isSearchRef && !goalModel) {
      const formFactor = detectListingFormFactor(product.title || '');
      const queryWantsKit = /\b(?:kit|bundle|combo)\b/i.test(query);
      const isSbcListing = prodType === 'single_board_computer' || prodType === 'microcontroller';
      const ramMatch = (product.title || '').match(/\b(\d+\s*GB)\s*(?:RAM|LPDDR\d|DDR\d)?\b/i);
      const specDetail = ramMatch ? ` (${ramMatch[1].replace(/\s+/g, '')}${/ram/i.test(ramMatch[0]) || isSbcListing ? ' RAM' : ''})` : '';

      if (prodModel) {
        let pillLabel = 'Family Match';
        let matchType = 'broad_family_match';
        if (formFactor === 'kit' && !queryWantsKit) {
          pillLabel = 'Starter Kit';
          matchType = 'broad_kit_match';
        } else if (isSbcListing && formFactor === 'board') {
          pillLabel = 'Board Only';
          matchType = 'broad_board_match';
        }
        const compareHint = (prodModel.family === 'Raspberry Pi' && ['1', '2', '3', '4'].includes(String(prodModel.version)))
          ? '; compare Pi 5 before buying'
          : (formFactor === 'kit' && !queryWantsKit ? ' (bundle/kit — compare standalone board price)' : '');
        return {
          status: 'yellow',
          score: 78,
          pillLabel,
          matchType,
          reason: `Broad search for "${query}" — this listing is ${prodModel.label}${specDetail}${compareHint}.`,
          bottleneck: null
        };
      }

      if (formFactor === 'kit' && !queryWantsKit) {
        return {
          status: 'yellow',
          score: 76,
          pillLabel: 'Starter Kit',
          matchType: 'broad_kit_match',
          reason: `Broad search for "${query}" — this listing is a kit/bundle; compare included items and standalone pricing.`,
          bottleneck: null
        };
      }

      if (isSbcListing && formFactor === 'board') {
        return {
          status: 'yellow',
          score: 78,
          pillLabel: 'Board Only',
          matchType: 'broad_board_match',
          reason: `Broad search for "${query}" — this listing is a standalone board${specDetail}; compare model generation and RAM before buying.`,
          bottleneck: null
        };
      }

      const broadQualifiers = extractDistinctiveQueryQualifiers(query);
      const queryWordCount = query.split(/\s+/).filter(Boolean).length;
      if (queryWordCount === 1 && !goalBrand && broadQualifiers.length === 0 && prodType) {
        return {
          status: 'yellow',
          score: 78,
          pillLabel: 'Family Match',
          matchType: 'broad_category_match',
          reason: `Broad search for "${query}" — this is a ${getCategoryDisplayName(prodType)}${specDetail}; narrow by model or budget for exact scoring.`,
          bottleneck: null
        };
      }
    }

    // 7b. Kit / Bundle mismatch on model-specific hardware searches (e.g. "raspberry pi 5 8gb" vs "Raspberry Pi 5 8GB Starter Kit")
    if (
      isSearchRef &&
      goalModel &&
      detectListingFormFactor(product.title || '') === 'kit' &&
      !/\b(?:kit|bundle|combo)\b/i.test(query)
    ) {
      return {
        status: 'yellow',
        score: 74,
        pillLabel: 'Starter Kit',
        matchType: 'kit_bundle_mismatch',
        reason: `You searched "${query}" — this listing is a starter kit/bundle; compare included items and standalone board pricing.`,
        bottleneck: null
      };
    }

    const hasValidBudget = Boolean(maxBudget && maxBudget > 0 && price <= maxBudget);
    const finalReason = isSearchRef
      ? `Matches "${query}" (brand & core specs align).`
      : (hasValidBudget
          ? `Fits your ₹${maxBudget.toLocaleString('en-IN')} budget and requirements.`
          : 'Matches your saved requirements.');

    return {
      status: 'green',
      score: 92,
      pillLabel: isSearchRef ? 'Matches Search' : 'Matches Your Need',
      matchType: 'exact_match',
      reason: finalReason,
      bottleneck: null
    };
  }

  static _evaluatePC(goal, product, maxBudget, price, specs, isSearchRef = false, query = '') {
    const titleLower = (product.title + ' ' + JSON.stringify(specs)).toLowerCase();
    const req = goal.requirements || {};
    let bottleneck = null;

    const hasDedicatedGPU = /(rtx|gtx|radeon\s*rx|geforce|dedicated\s*graphics|\d{4}\s*ti)/i.test(titleLower);
    const isHighEndGPU = /(rtx\s*4070|rtx\s*4080|rtx\s*4090|rx\s*7800|rx\s*7900)/i.test(titleLower);
    const hasIntegratedOnly = /(intel\s*uhd|intel\s*iris|iris\s*xe|amd\s*radeon\s*graphics|vega\s*\d|integrated\s*graphics|integrated)/i.test(titleLower) && !hasDedicatedGPU;
    const isNonDgpuOfficeLine = /\b(?:ideapad\s*slim|hp\s*2[45]5|hp\s*250|hp\s*1[45]s|inspiron|vostro|pavilion(?!\s*gaming)|acer\s*swift|swift\s*(?:go|\d)|msi\s*modern|modern\s*1[45]|vivobook(?!\s*(?:pro|gaming))|zenbook(?!\s*pro)|thinkbook|thinkpad\s*[el]|latitude|probook|elitebook|galaxy\s*book|macbook\s*air|chromebook|thin\s*&?\s*light|ultrabook|business\s*laptop|student\s*laptop)\b/i.test(titleLower) && !hasDedicatedGPU;
    const goalModelForPc = extractModelVariant((goal.raw_text_scrubbed || '') + ' ' + (goal.category || ''));
    const goalWantsDiscreteGpu = Boolean(
      req.gpu_required ||
      (goalModelForPc && /^(?:GeForce GPU|Radeon GPU)$/i.test(goalModelForPc.family || ''))
    );

    let ram = 0;
    if (typeof KestrelNormalize !== 'undefined') {
      ram = KestrelNormalize.normalizeRamGB(specs.ram || specs.memory || titleLower) || 0;
    } else {
      const match = titleLower.match(/(\d+)\s*(?:gb|g)\s*ram/i);
      if (match) ram = parseInt(match[1], 10);
    }

    const isWeakCPU = /(celeron|pentium|athlon|core\s*2|amd\s*a\d|atom)/i.test(titleLower);

    if (isHighEndGPU && (isWeakCPU || ram < 16)) {
      bottleneck = 'Hardware bottleneck: High-tier GPU paired with insufficient CPU or system memory.';
    } else if (hasDedicatedGPU && ram <= 4) {
      bottleneck = 'Memory bottleneck: 4GB RAM is insufficient for dedicated graphics workloads.';
    }

    const useCases = req.use_cases || [];
    const isLightGaming = useCases.includes('roblox') || useCases.includes('minecraft');
    const isHeavyGaming = useCases.includes('gta') || useCases.includes('cyberpunk') || useCases.includes('valorant');

    if (maxBudget && price > maxBudget * 1.20) {
      return {
        status: 'red',
        score: 25,
        pillLabel: 'Over Budget',
        matchType: 'over_budget',
        reason: `₹${(price - maxBudget).toLocaleString('en-IN')} over your ₹${maxBudget.toLocaleString('en-IN')} limit.`,
        bottleneck
      };
    }
    if (isHeavyGaming && hasIntegratedOnly) {
      return {
        status: 'red',
        score: 30,
        pillLabel: 'Different Product',
        matchType: 'spec_mismatch',
        reason: 'Lacks dedicated graphics needed for heavy 3D gaming.',
        bottleneck
      };
    }
    if (goalWantsDiscreteGpu && !hasDedicatedGPU) {
      if (hasIntegratedOnly || isNonDgpuOfficeLine) {
        return {
          status: 'red',
          score: 30,
          pillLabel: 'Different Product',
          matchType: 'spec_mismatch',
          reason: 'Requires dedicated GPU; no discrete graphics listed.',
          bottleneck
        };
      }
      return {
        status: 'yellow',
        score: 55,
        pillLabel: isSearchRef ? 'Spec Unverified' : 'Close Match',
        matchType: 'spec_unverified',
        reason: `Requires dedicated graphics${goalModelForPc ? ` (${goalModelForPc.label})` : ''}; GPU not specified in listing title.`,
        bottleneck
      };
    }
    if (req.min_ram_gb && ram > 0 && ram < req.min_ram_gb) {
      return {
        status: 'red',
        score: 40,
        pillLabel: 'Different Product',
        matchType: 'spec_mismatch',
        reason: `Needs ${req.min_ram_gb}GB RAM; this model has ${ram}GB.`,
        bottleneck
      };
    }

    if (isLightGaming && isHighEndGPU) {
      return {
        status: 'yellow',
        score: 65,
        pillLabel: 'Close Match',
        matchType: 'over_spec',
        reason: 'More GPU power than needed for light gaming.',
        bottleneck
      };
    }
    if (maxBudget && price > maxBudget) {
      return {
        status: 'yellow',
        score: 60,
        pillLabel: 'Close Match',
        matchType: 'slightly_over_budget',
        reason: `Matches specs, but ₹${(price - maxBudget).toLocaleString('en-IN')} over your ₹${maxBudget.toLocaleString('en-IN')} limit.`,
        bottleneck
      };
    }

    const hasValidBudget = Boolean(maxBudget && maxBudget > 0 && price <= maxBudget);
    const ramNote = req.min_ram_gb ? ` and ${req.min_ram_gb}GB RAM requirement` : '';
    const finalReason = isSearchRef
      ? `Matches "${query}" (brand & core specs align).`
      : (hasValidBudget
          ? `Fits your ₹${maxBudget.toLocaleString('en-IN')} budget${ramNote}.`
          : `Matches your saved specs at ₹${price.toLocaleString('en-IN')}.`);
    return {
      status: 'green',
      score: 92,
      pillLabel: isSearchRef ? 'Matches Search' : 'Matches Your Need',
      matchType: 'exact_match',
      reason: finalReason,
      bottleneck
    };
  }

  /**
   * Shared Criteria Precedence helper used by BOTH PDP state machine (storage.js)
   * and Search-Card badge evaluator (content.js) so both agree 100% on when a newer
   * search should pause an active Saved Goal (C_HYBRID) vs. stay in State B.
   */
  static shouldPauseGoalForSearch(savedGoal, searchRef, currentProductOrProbe = null, options = {}) {
    if (!savedGoal || savedGoal.status !== 'ACTIVE' || !searchRef) return false;
    const searchQuery = typeof searchRef === 'string'
      ? searchRef.trim()
      : String(searchRef.normalizedQuery || searchRef.rawQuery || searchRef.raw_text_scrubbed || '').trim();
    if (!searchQuery) return false;

    const goalCreatedMs = new Date(savedGoal.updated_at || savedGoal.created_at || 0).getTime();
    const refTs = (typeof searchRef === 'object' && searchRef !== null)
      ? (searchRef.timestamp || searchRef.searchReference?.timestamp || 0)
      : 0;
    const isSearchNewer = Boolean(options.isLiveSearch) || !goalCreatedMs || (refTs >= goalCreatedMs);
    if (!isSearchNewer) return false;

    const resolveCanon = (rawText, fallbackCategory = '') => {
      const candidate = String(rawText || fallbackCategory || '').trim();
      if (!candidate) return 'general';
      const rawType = detectProductType(candidate);
      const mapped = mapToCanonicalCategory(rawType || fallbackCategory || candidate);
      if (mapped && mapped !== 'general') return mapped;
      if (typeof KestrelNormalize !== 'undefined' && typeof KestrelNormalize.normalizeCategory === 'function') {
        const norm = KestrelNormalize.normalizeCategory(fallbackCategory || candidate);
        if (norm && /^[a-z0-9_]{2,28}$/.test(norm)) return norm;
      }
      return 'general';
    };

    const probeEval = this.evaluate(savedGoal, { title: searchQuery, price: 0, specs: {} });
    const hasProduct = Boolean(currentProductOrProbe && currentProductOrProbe.title);
    const goalEval = hasProduct ? this.evaluate(savedGoal, currentProductOrProbe) : probeEval;

    if (hasProduct) {
      const refObj = typeof searchRef === 'string'
        ? buildSearchReference(searchRef, currentProductOrProbe.store || '')
        : (searchRef.searchReference || searchRef);
      const searchEval = this.evaluateSearchReference(refObj, currentProductOrProbe);
      if (searchEval.status !== 'green' && searchEval.status !== 'yellow') {
        return false;
      }
    }

    const goalCanon = resolveCanon(savedGoal.raw_text_scrubbed || '', savedGoal.category || '');
    const searchCanon = resolveCanon(searchQuery, '');
    const prodCanon = hasProduct
      ? resolveCanon(currentProductOrProbe.title || '', currentProductOrProbe.category || '')
      : searchCanon;

    const sameCanonicalCategory = Boolean(
      goalCanon && goalCanon !== 'general' && (goalCanon === prodCanon || goalCanon === searchCanon)
    );
    const goalModel = extractModelVariant(savedGoal.raw_text_scrubbed || '');
    const isInternalComponentTierOnly = Boolean(
      sameCanonicalCategory &&
      goalCanon !== 'gpu' &&
      goalModel &&
      /^(?:GeForce GPU|Radeon GPU)$/i.test(goalModel.family || '')
    );
    const explicitGenerationConflict = Boolean(
      !isInternalComponentTierOnly &&
      goalEval.matchType === 'variant_mismatch' &&
      probeEval.matchType === 'variant_mismatch'
    );
    const isBudgetOrSpecOnlyConflict = Boolean(
      goalEval.status === 'red' && ['over_budget', 'slightly_over_budget', 'spec_mismatch'].includes(goalEval.matchType) &&
      probeEval.status !== 'red' && probeEval.matchType !== 'variant_mismatch'
    );

    return Boolean(
      (!sameCanonicalCategory || explicitGenerationConflict) &&
      !isBudgetOrSpecOnlyConflict &&
      (
        goalEval.status === 'red' ||
        goalEval.matchType === 'variant_mismatch' ||
        probeEval.status === 'red' ||
        probeEval.matchType === 'variant_mismatch'
      )
    );
  }
}

if (typeof globalThis !== 'undefined') {
  globalThis.FitChecker = FitChecker;
}
if (typeof window !== 'undefined') {
  window.FitChecker = FitChecker;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    FitChecker,
    CANONICAL_CATEGORIES,
    SUBTYPE_TO_CANONICAL_CATEGORY,
    mapToCanonicalCategory,
    getCategoryDisplayName,
    normalizeQueryText,
    isMeaningfulShoppingSearch,
    buildSearchReference,
    extractModelVariant,
    detectListingFormFactor,
    detectStandaloneAccessory,
    extractBrand,
    detectProductType
  };
}
