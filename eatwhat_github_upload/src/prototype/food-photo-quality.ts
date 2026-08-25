import type { PrototypeRestaurant } from "./types.ts";

type FoodPhoto = { url: string; quality: "verified" | "heuristic" };

// 2026-08-15 基于 data/raw_poi_response.json 的三里屯真实高德图片人工审计结果。
// 值为 photo_urls 的零基索引；这里只记录能明确看出菜品内容的图片。
const VERIFIED_FOOD_PHOTO_INDEX: Record<string, number> = {
  B0JKJSJ447: 1, // 壶·茶馆火锅
  B0IDA72WOZ: 1, // 锦边炉糟粕醋火锅
  B0L69ZGYRY: 2, // 三出山火锅
  B0L39ZRFLJ: 1, // 三叁吾约炭火烤肉
  B0L2R7O2W4: 2, // NEED 韩国料理
  B0I1FRV4UE: 2, // 肉问屋和牛烧肉
  B0KR46YAW9: 1, // 酬板前寿司
  B000A9JI1U: 1, // 文三里屯面馆
  B0FFFFYHS8: 2, // 东方宫牛肉拉面
  B0GKTUOIWU: 0, // gaga
  B0HASR98TS: 2, // BUONA BOCCA
  B0FFLKLQAZ: 2, // 湘寻辣访
  B000A9JGXZ: 2, // 潇湘阁
  B0G064LY13: 2, // 塔挞 Tart
  B0I37UQ2RH: 1, // Cupcake coma
  B0H305D455: 1, // 陶陶居
  B0HBR63BKZ: 1, // 阿公阿嬤
  B0L0ORJD2U: 2, // 野果 yeego
};

const FOOD_FORWARD_CATEGORIES = new Set([
  "火锅", "日料", "韩餐", "西餐", "川湘云贵", "粤闽菜", "海鲜", "中餐综合",
  "地方特色", "快餐简餐", "京味北方菜", "烘焙甜品", "其他异国料理", "亚洲料理",
]);

const LOW_CONFIDENCE_NAME = /KFC|肯德基|麦当劳|Shake\s*Shack|NESPRESSO|咖啡|Coffee|茶饮|奶茶|商场|便利店|超市/i;

const CATEGORY_PHOTO_ORDER: Record<string, number[]> = {
  "火锅": [1, 2],
  "日料": [1, 2],
  "韩餐": [2, 1],
  "西餐": [1, 2],
  "川湘云贵": [2, 1],
  "烘焙甜品": [2, 1],
  "中餐综合": [1, 2],
  "快餐简餐": [1, 2],
};

export function foodPhotoForRestaurant(restaurant: PrototypeRestaurant): FoodPhoto | null {
  const verifiedIndex = VERIFIED_FOOD_PHOTO_INDEX[restaurant.id];
  const verifiedUrl = verifiedIndex === undefined ? null : restaurant.photo_urls[verifiedIndex];
  if (verifiedUrl) return { url: verifiedUrl, quality: "verified" };
  if (restaurant.photo_urls.length < 3 || !FOOD_FORWARD_CATEGORIES.has(restaurant.specific_category) || LOW_CONFIDENCE_NAME.test(restaurant.name)) return null;
  const order = CATEGORY_PHOTO_ORDER[restaurant.specific_category] ?? [1, 2];
  const url = order.map((index) => restaurant.photo_urls[index]).find(Boolean);
  return url ? { url, quality: "heuristic" } : null;
}

export function foodVisualGroup(restaurant: PrototypeRestaurant): "hotpot_bbq" | "japanese_korean" | "noodles_rice" | "western" | "dessert" | "other" {
  const text = `${restaurant.name}|${restaurant.specific_category}|${restaurant.tags.join("|")}`;
  if (/火锅|烤肉|烧肉|铁板烧|涮肉/.test(text)) return "hotpot_bbq";
  if (restaurant.specific_category === "日料" || restaurant.specific_category === "韩餐" || /寿司|刺身|韩国|Omakase/i.test(restaurant.name)) return "japanese_korean";
  if (restaurant.specific_category === "西餐" || /披萨|牛排|汉堡|Bistro/i.test(restaurant.name)) return "western";
  if (restaurant.specific_category === "快餐简餐" || /面|饭|粉|饺|包子/.test(restaurant.name)) return "noodles_rice";
  if (/甜品|烘焙|蛋糕|面包|Tart|Cupcake/i.test(text)) return "dessert";
  return "other";
}
