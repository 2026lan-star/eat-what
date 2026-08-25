import type { ContextDimension } from "./prototype/user-context.ts";
import type { SupplyCluster } from "./restaurant-supply-summary.ts";

const localAsset = (filename: string): string =>
  new URL(`./assets/supply-food/${filename}`, import.meta.url).href;

export type SupplyFoodAssetKey =
  | "hotpot"
  | "chinese_hot_dish"
  | "bbq"
  | "ramen"
  | "sushi"
  | "burger"
  | "dessert"
  | "general_feast";

export type SupplyFoodAsset = {
  key: SupplyFoodAssetKey;
  src: string;
  alt: string;
};

export type HomeSelectableChip = {
  label: string;
  dimension: ContextDimension;
  value: unknown;
};

export type FoodSupplyRailItem = {
  category_key: string;
  label: string;
  count: number;
  asset_key: SupplyFoodAssetKey;
  asset_src: string;
  asset_alt: string;
  selection: HomeSelectableChip;
};

export const SUPPLY_FOOD_ASSETS: Record<SupplyFoodAssetKey, SupplyFoodAsset> = {
  hotpot: {
    key: "hotpot",
    src: localAsset("hotpot.webp"),
    alt: "热气腾腾的火锅与丰富配菜",
  },
  chinese_hot_dish: {
    key: "chinese_hot_dish",
    src: localAsset("chinese-hot-dish.webp"),
    alt: "酱汁油亮的中餐热菜",
  },
  bbq: {
    key: "bbq",
    src: localAsset("bbq.webp"),
    alt: "炭火烤网上滋滋冒香气的烤肉",
  },
  ramen: {
    key: "ramen",
    src: localAsset("ramen.webp"),
    alt: "配有溏心蛋的热汤拉面",
  },
  sushi: {
    key: "sushi",
    src: localAsset("sushi.webp"),
    alt: "近景拍摄的寿司拼盘",
  },
  burger: {
    key: "burger",
    src: localAsset("burger.webp"),
    alt: "层次饱满的牛肉芝士汉堡",
  },
  dessert: {
    key: "dessert",
    src: localAsset("dessert.webp"),
    alt: "覆有巧克力与浆果的蛋糕",
  },
  general_feast: {
    key: "general_feast",
    src: localAsset("general-feast.webp"),
    alt: "摆满多种料理的丰盛餐桌",
  },
};

const CATEGORY_ASSET_MAP: Record<string, SupplyFoodAssetKey> = {
  火锅: "hotpot",
  中餐综合: "chinese_hot_dish",
  中餐: "chinese_hot_dish",
  川湘云贵: "chinese_hot_dish",
  川湘菜: "chinese_hot_dish",
  粤闽菜: "chinese_hot_dish",
  粤菜: "chinese_hot_dish",
  京味北方菜: "chinese_hot_dish",
  京味菜: "chinese_hot_dish",
  地方特色: "chinese_hot_dish",
  海鲜: "chinese_hot_dish",
  素食清真: "chinese_hot_dish",
  烧烤: "bbq",
  烤肉: "bbq",
  韩餐: "bbq",
  快餐简餐: "burger",
  面食: "ramen",
  拉面: "ramen",
  日料: "sushi",
  日本料理: "sushi",
  寿司: "sushi",
  西餐: "burger",
  其他异国料理: "general_feast",
  异国菜: "general_feast",
  烘焙甜品: "dessert",
  烘焙: "dessert",
  甜品: "dessert",
  咖啡: "dessert",
  茶饮冷饮: "general_feast",
  茶饮: "general_feast",
  轻食休闲: "general_feast",
  轻食: "general_feast",
  亚洲料理: "general_feast",
  亚洲菜: "general_feast",
  其他餐饮: "general_feast",
  其他: "general_feast",
};

export function supplyFoodAssetKey(cluster: Pick<SupplyCluster, "key" | "label">): SupplyFoodAssetKey {
  const exact = CATEGORY_ASSET_MAP[cluster.key] ?? CATEGORY_ASSET_MAP[cluster.label];
  if (exact) return exact;

  const evidence = `${cluster.key}|${cluster.label}`;
  if (/火锅|涮肉/.test(evidence)) return "hotpot";
  if (/烧烤|烤肉|烧肉|韩餐/.test(evidence)) return "bbq";
  if (/日料|日本|寿司|刺身/.test(evidence)) return "sushi";
  if (/面|粉|米线/.test(evidence)) return "ramen";
  if (/汉堡|西餐|快餐/.test(evidence)) return "burger";
  if (/甜品|烘焙|蛋糕|面包|咖啡/.test(evidence)) return "dessert";
  if (/中餐|川|湘|粤|京味|海鲜|地方/.test(evidence)) return "chinese_hot_dish";
  return "general_feast";
}

export function buildFoodSupplyRail(
  clusters: readonly SupplyCluster[],
  limit = 3,
): FoodSupplyRailItem[] {
  return clusters
    .filter((cluster) => cluster.count > 0)
    .slice(0, limit)
    .map((cluster) => {
      const assetKey = supplyFoodAssetKey(cluster);
      const asset = SUPPLY_FOOD_ASSETS[assetKey];
      return {
        category_key: cluster.key,
        label: cluster.label,
        count: cluster.count,
        asset_key: assetKey,
        asset_src: asset.src,
        asset_alt: `${cluster.label}：${asset.alt}`,
        selection: {
          label: cluster.label,
          dimension: "cuisine_preference",
          value: { level: "specific_category", values: [cluster.key] },
        },
      };
    });
}
