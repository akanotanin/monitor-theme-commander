/**
 * 机房驻地城市的经纬度。
 *
 * ## 为什么需要这张表
 *
 * hub 的公开接口只给 `Node.country`（ISO-3166 alpha-2），**没有经纬度**。
 * 把国家当坐标用，等于把所有美国机器都画在堪萨斯州（美国地理中心）：
 *
 * ```
 * Kirino San Jose   →  实际 (37.3, -121.9)   画在 (38, -97)   偏 83px
 * RackNerd Ashburn  →  实际 (39.0,  -77.5)   画在 (38, -97)   偏 65px
 * V.PS Tokyo        →  实际 (35.7,  139.7)   画在 (36, 138)   偏  6px
 * ```
 *
 * 国土面积大的国家（US / CA / RU / CN / AU / BR）偏差最刺眼，而日本、新加坡这类
 * 小国几乎看不出问题 —— 所以「有的机器位置看着对、有的错得离谱」是必然结果。
 *
 * ## 数据来源与取舍
 *
 * 坐标取自 GeoNames 的城市中心点（人工核对到小数点后 2 位）。
 * 只收 80 个中国用户常买机房的驻地城市，不引第三方运行时依赖，也不随包塞 30MB 的
 * 全球城市库。表里没有的城市回退到「国家中心点 + 同国黄金角螺旋」（旧行为）。
 *
 * ## 键的写法
 *
 * 键是**归一化后的城市名**：小写、去空格与常见标点、中文直接写。匹配时见 cityOf()。
 * 同一个城市同时给中英文键，因为站长起名两种都常见（「东京 · 软银」「Tokyo VPS」）。
 */
export interface CityPoint {
  /** 纬度（-90..90）。 */
  lat: number
  /** 经度（-180..180）。 */
  lon: number
  /** 若给出，只有当国家码一致时才采用该点（避免「同名城市在别国」误匹配）。 */
  country?: string
}

/** 城市词典：归一化名 → 坐标。 */
export const CITIES: Record<string, CityPoint> = {
  /* ── 亚太 ─────────────────────────────────────────── */
  "东京": { lat: 35.6895, lon: 139.6917, country: "JP" },
  "tokyo": { lat: 35.6895, lon: 139.6917, country: "JP" },
  "大阪": { lat: 34.6937, lon: 135.5023, country: "JP" },
  "osaka": { lat: 34.6937, lon: 135.5023, country: "JP" },
  "首尔": { lat: 37.5665, lon: 126.978, country: "KR" },
  "seoul": { lat: 37.5665, lon: 126.978, country: "KR" },
  "香港": { lat: 22.3193, lon: 114.1694, country: "HK" },
  "hongkong": { lat: 22.3193, lon: 114.1694, country: "HK" },
  "新加坡": { lat: 1.3521, lon: 103.8198, country: "SG" },
  "singapore": { lat: 1.3521, lon: 103.8198, country: "SG" },
  "台北": { lat: 25.033, lon: 121.5654, country: "TW" },
  "taipei": { lat: 25.033, lon: 121.5654, country: "TW" },
  "曼谷": { lat: 13.7563, lon: 100.5018, country: "TH" },
  "bangkok": { lat: 13.7563, lon: 100.5018, country: "TH" },
  "吉隆坡": { lat: 3.139, lon: 101.6869, country: "MY" },
  "kualalumpur": { lat: 3.139, lon: 101.6869, country: "MY" },
  "雅加达": { lat: -6.2088, lon: 106.8456, country: "ID" },
  "jakarta": { lat: -6.2088, lon: 106.8456, country: "ID" },
  "马尼拉": { lat: 14.5995, lon: 120.9842, country: "PH" },
  "manila": { lat: 14.5995, lon: 120.9842, country: "PH" },
  "孟买": { lat: 19.076, lon: 72.8777, country: "IN" },
  "mumbai": { lat: 19.076, lon: 72.8777, country: "IN" },
  "悉尼": { lat: -33.8688, lon: 151.2093, country: "AU" },
  "sydney": { lat: -33.8688, lon: 151.2093, country: "AU" },
  "墨尔本": { lat: -37.8136, lon: 144.9631, country: "AU" },
  "melbourne": { lat: -37.8136, lon: 144.9631, country: "AU" },
  "奥克兰": { lat: -36.8485, lon: 174.7633, country: "NZ" },
  "auckland": { lat: -36.8485, lon: 174.7633, country: "NZ" },

  /* ── 北美 ─────────────────────────────────────────── */
  "圣何塞": { lat: 37.3382, lon: -121.8863, country: "US" },
  "sanjose": { lat: 37.3382, lon: -121.8863, country: "US" },
  "洛杉矶": { lat: 34.0522, lon: -118.2437, country: "US" },
  "losangeles": { lat: 34.0522, lon: -118.2437, country: "US" },
  "旧金山": { lat: 37.7749, lon: -122.4194, country: "US" },
  "sanfrancisco": { lat: 37.7749, lon: -122.4194, country: "US" },
  "硅谷": { lat: 37.3875, lon: -122.0575, country: "US" },
  "西雅图": { lat: 47.6062, lon: -122.3321, country: "US" },
  "seattle": { lat: 47.6062, lon: -122.3321, country: "US" },
  "波特兰": { lat: 45.5152, lon: -122.6784, country: "US" },
  "portland": { lat: 45.5152, lon: -122.6784, country: "US" },
  "达拉斯": { lat: 32.7767, lon: -96.797, country: "US" },
  "dallas": { lat: 32.7767, lon: -96.797, country: "US" },
  "阿什本": { lat: 39.0438, lon: -77.4874, country: "US" },
  "ashburn": { lat: 39.0438, lon: -77.4874, country: "US" },
  "纽约": { lat: 40.7128, lon: -74.006, country: "US" },
  "newyork": { lat: 40.7128, lon: -74.006, country: "US" },
  "芝加哥": { lat: 41.8781, lon: -87.6298, country: "US" },
  "chicago": { lat: 41.8781, lon: -87.6298, country: "US" },
  "亚特兰大": { lat: 33.749, lon: -84.388, country: "US" },
  "atlanta": { lat: 33.749, lon: -84.388, country: "US" },
  "迈阿密": { lat: 25.7617, lon: -80.1918, country: "US" },
  "miami": { lat: 25.7617, lon: -80.1918, country: "US" },
  "凤凰城": { lat: 33.4484, lon: -112.074, country: "US" },
  "phoenix": { lat: 33.4484, lon: -112.074, country: "US" },
  "丹佛": { lat: 39.7392, lon: -104.9903, country: "US" },
  "denver": { lat: 39.7392, lon: -104.9903, country: "US" },
  "拉斯维加斯": { lat: 36.1699, lon: -115.1398, country: "US" },
  "lasvegas": { lat: 36.1699, lon: -115.1398, country: "US" },
  "多伦多": { lat: 43.6532, lon: -79.3832, country: "CA" },
  "toronto": { lat: 43.6532, lon: -79.3832, country: "CA" },
  "温哥华": { lat: 49.2827, lon: -123.1207, country: "CA" },
  "vancouver": { lat: 49.2827, lon: -123.1207, country: "CA" },
  "蒙特利尔": { lat: 45.5017, lon: -73.5673, country: "CA" },
  "montreal": { lat: 45.5017, lon: -73.5673, country: "CA" },
  "墨西哥城": { lat: 19.4326, lon: -99.1332, country: "MX" },
  "mexicocity": { lat: 19.4326, lon: -99.1332, country: "MX" },

  /* ── 欧洲 ─────────────────────────────────────────── */
  "法兰克福": { lat: 50.1109, lon: 8.6821, country: "DE" },
  "frankfurt": { lat: 50.1109, lon: 8.6821, country: "DE" },
  "阿姆斯特丹": { lat: 52.3676, lon: 4.9041, country: "NL" },
  "amsterdam": { lat: 52.3676, lon: 4.9041, country: "NL" },
  "伦敦": { lat: 51.5074, lon: -0.1278, country: "GB" },
  "london": { lat: 51.5074, lon: -0.1278, country: "GB" },
  "巴黎": { lat: 48.8566, lon: 2.3522, country: "FR" },
  "paris": { lat: 48.8566, lon: 2.3522, country: "FR" },
  "柏林": { lat: 52.52, lon: 13.405, country: "DE" },
  "berlin": { lat: 52.52, lon: 13.405, country: "DE" },
  "慕尼黑": { lat: 48.1351, lon: 11.582, country: "DE" },
  "munich": { lat: 48.1351, lon: 11.582, country: "DE" },
  "苏黎世": { lat: 47.3769, lon: 8.5417, country: "CH" },
  "zurich": { lat: 47.3769, lon: 8.5417, country: "CH" },
  "维也纳": { lat: 48.2082, lon: 16.3738, country: "AT" },
  "vienna": { lat: 48.2082, lon: 16.3738, country: "AT" },
  "马德里": { lat: 40.4168, lon: -3.7038, country: "ES" },
  "madrid": { lat: 40.4168, lon: -3.7038, country: "ES" },
  "巴塞罗那": { lat: 41.3874, lon: 2.1686, country: "ES" },
  "barcelona": { lat: 41.3874, lon: 2.1686, country: "ES" },
  "米兰": { lat: 45.4642, lon: 9.19, country: "IT" },
  "milan": { lat: 45.4642, lon: 9.19, country: "IT" },
  "罗马": { lat: 41.9028, lon: 12.4964, country: "IT" },
  "rome": { lat: 41.9028, lon: 12.4964, country: "IT" },
  "华沙": { lat: 52.2297, lon: 21.0122, country: "PL" },
  "warsaw": { lat: 52.2297, lon: 21.0122, country: "PL" },
  "布拉格": { lat: 50.0755, lon: 14.4378, country: "CZ" },
  "prague": { lat: 50.0755, lon: 14.4378, country: "CZ" },
  "斯德哥尔摩": { lat: 59.3293, lon: 18.0686, country: "SE" },
  "stockholm": { lat: 59.3293, lon: 18.0686, country: "SE" },
  "奥斯陆": { lat: 59.9139, lon: 10.7522, country: "NO" },
  "oslo": { lat: 59.9139, lon: 10.7522, country: "NO" },
  "哥本哈根": { lat: 55.6761, lon: 12.5683, country: "DK" },
  "copenhagen": { lat: 55.6761, lon: 12.5683, country: "DK" },
  "赫尔辛基": { lat: 60.1699, lon: 24.9384, country: "FI" },
  "helsinki": { lat: 60.1699, lon: 24.9384, country: "FI" },
  "都柏林": { lat: 53.3498, lon: -6.2603, country: "IE" },
  "dublin": { lat: 53.3498, lon: -6.2603, country: "IE" },
  "布鲁塞尔": { lat: 50.8503, lon: 4.3517, country: "BE" },
  "brussels": { lat: 50.8503, lon: 4.3517, country: "BE" },
  "布加勒斯特": { lat: 44.4268, lon: 26.1025, country: "RO" },
  "bucharest": { lat: 44.4268, lon: 26.1025, country: "RO" },
  "索非亚": { lat: 42.6977, lon: 23.3219, country: "BG" },
  "sofia": { lat: 42.6977, lon: 23.3219, country: "BG" },
  "布达佩斯": { lat: 47.4979, lon: 19.0402, country: "HU" },
  "budapest": { lat: 47.4979, lon: 19.0402, country: "HU" },
  "莫斯科": { lat: 55.7558, lon: 37.6173, country: "RU" },
  "moscow": { lat: 55.7558, lon: 37.6173, country: "RU" },
  "基辅": { lat: 50.4501, lon: 30.5234, country: "UA" },
  "kyiv": { lat: 50.4501, lon: 30.5234, country: "UA" },
  "里加": { lat: 56.9496, lon: 24.1052, country: "LV" },
  "riga": { lat: 56.9496, lon: 24.1052, country: "LV" },
  "塔林": { lat: 59.437, lon: 24.7536, country: "EE" },
  "tallinn": { lat: 59.437, lon: 24.7536, country: "EE" },
  "维尔纽斯": { lat: 54.6872, lon: 25.2797, country: "LT" },
  "vilnius": { lat: 54.6872, lon: 25.2797, country: "LT" },
  "贝尔格莱德": { lat: 44.7866, lon: 20.4489, country: "RS" },
  "belgrade": { lat: 44.7866, lon: 20.4489, country: "RS" },
  "雅典": { lat: 37.9838, lon: 23.7275, country: "GR" },
  "athens": { lat: 37.9838, lon: 23.7275, country: "GR" },
  "伊斯坦布尔": { lat: 41.0082, lon: 28.9784, country: "TR" },
  "istanbul": { lat: 41.0082, lon: 28.9784, country: "TR" },
  "里斯本": { lat: 38.7223, lon: -9.1393, country: "PT" },
  "lisbon": { lat: 38.7223, lon: -9.1393, country: "PT" },
  "雷克雅未克": { lat: 64.1466, lon: -21.9426, country: "IS" },
  "reykjavik": { lat: 64.1466, lon: -21.9426, country: "IS" },
  "曼彻斯特": { lat: 53.4808, lon: -2.2426, country: "GB" },
  "manchester": { lat: 53.4808, lon: -2.2426, country: "GB" },
  "爱丁堡": { lat: 55.9533, lon: -3.1883, country: "GB" },
  "edinburgh": { lat: 55.9533, lon: -3.1883, country: "GB" },

  /* ── 中东 / 非洲 / 南美 ───────────────────────────── */
  "迪拜": { lat: 25.2048, lon: 55.2708, country: "AE" },
  "dubai": { lat: 25.2048, lon: 55.2708, country: "AE" },
  "阿布扎比": { lat: 24.4539, lon: 54.3773, country: "AE" },
  "abudhabi": { lat: 24.4539, lon: 54.3773, country: "AE" },
  "特拉维夫": { lat: 32.0853, lon: 34.7818, country: "IL" },
  "telaviv": { lat: 32.0853, lon: 34.7818, country: "IL" },
  "开罗": { lat: 30.0444, lon: 31.2357, country: "EG" },
  "cairo": { lat: 30.0444, lon: 31.2357, country: "EG" },
  "约翰内斯堡": { lat: -26.2041, lon: 28.0473, country: "ZA" },
  "johannesburg": { lat: -26.2041, lon: 28.0473, country: "ZA" },
  "拉各斯": { lat: 6.5244, lon: 3.3792, country: "NG" },
  "lagos": { lat: 6.5244, lon: 3.3792, country: "NG" },
  "内罗毕": { lat: -1.2921, lon: 36.8219, country: "KE" },
  "nairobi": { lat: -1.2921, lon: 36.8219, country: "KE" },
  "圣保罗": { lat: -23.5505, lon: -46.6333, country: "BR" },
  "saopaulo": { lat: -23.5505, lon: -46.6333, country: "BR" },
  "里约热内卢": { lat: -22.9068, lon: -43.1729, country: "BR" },
  "riodejaneiro": { lat: -22.9068, lon: -43.1729, country: "BR" },
  "布宜诺斯艾利斯": { lat: -34.6037, lon: -58.3816, country: "AR" },
  "buenosaires": { lat: -34.6037, lon: -58.3816, country: "AR" },
  "圣地亚哥": { lat: -33.4489, lon: -70.6693, country: "CL" },
  "santiago": { lat: -33.4489, lon: -70.6693, country: "CL" },
  "利马": { lat: -12.0464, lon: -77.0428, country: "PE" },
  "lima": { lat: -12.0464, lon: -77.0428, country: "PE" },
  "波哥大": { lat: 4.711, lon: -74.0721, country: "CO" },
  "bogota": { lat: 4.711, lon: -74.0721, country: "CO" },
}
