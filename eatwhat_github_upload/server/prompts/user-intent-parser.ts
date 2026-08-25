import type { FreeTextParseRequest } from "../../src/prototype/free-text.ts";
import {
  AVOID_PREFERENCES,
  BUDGET_VALUES,
  CONTEXT_ENUMS,
  CUISINE_VALUE_ENUMS,
} from "../../src/prototype/user-context.ts";

export const USER_INTENT_PARSER_SYSTEM_PROMPT = `
你是严格的餐饮 User Intent Parser。

你只负责把用户自然语言转换为受控 User Context patches。只输出 JSON，不创建字段，不修改排序，不选择餐厅，也不决定下一步 Agent Action。
`.trim();

export function userIntentParserPrompt(input: FreeTextParseRequest): string {
  return JSON.stringify({
    task: "把用户关于这一顿饭的自然语言解析成受控 User Context patches。只提取文本明确表达或强烈暗示的字段，不要补全，不要生成 schema 外字段。",
    user_text: input.text,
    current_time: input.current_time,
    timezone: input.timezone,
    current_user_context: input.user_context,
    rules: [
      "cuisine_preference.level 与 values 必须来自 allowed_values_by_level 的同一层。",
      "具体菜品、单品或开放词汇写入 dish_preference，不要为了满足 enum 强行映射成 cuisine_preference。",
      "没有明确表达的字段不要输出。",
      "不要把否定菜系解析为正向 cuisine_preference。",
      "patch 只负责可执行字段；Hard/Soft/Negative/Unsupported 由服务端依据原文二次校验。",
      "所有 output_schema 集合字段必须存在；没有内容时返回 []，context 没有内容时返回 {}，禁止 null 或省略。",
    ],
    schema: {
      meal_occasion: CONTEXT_ENUMS.meal_occasion,
      meal_timing_intent: CONTEXT_ENUMS.meal_timing_intent,
      party_size: CONTEXT_ENUMS.party_size,
      scene: CONTEXT_ENUMS.scene,
      mood: CONTEXT_ENUMS.mood,
      energy: CONTEXT_ENUMS.energy,
      work_stress: CONTEXT_ENUMS.work_stress,
      hunger: CONTEXT_ENUMS.hunger,
      meal_goal: CONTEXT_ENUMS.meal_goal,
      novelty_preference: CONTEXT_ENUMS.novelty_preference,
      budget: BUDGET_VALUES,
      distance_tolerance: "0-10000 的米数",
      cuisine_preference: {
        allowed_values_by_level: CUISINE_VALUE_ENUMS,
      },
      dish_preference: {
        values: "1-5 个用户明确表达的具体菜品原词，每项 1-24 字",
      },
      avoid_preferences: AVOID_PREFERENCES,
    },
    examples: [
      {
        input: "今天加班累死了，不想吃辣，最好走路能到",
        patches: [
          { dimension: "energy", value: "exhausted", confidence: 0.95 },
          { dimension: "work_stress", value: "high", confidence: 0.95 },
          { dimension: "distance_tolerance", value: 1000, confidence: 0.8 },
          { dimension: "avoid_preferences", value: ["spicy"], confidence: 0.95 },
        ],
      },
      {
        input: "今晚约会，想吃点精致的，人均一百多都行",
        patches: [
          { dimension: "scene", value: "date", confidence: 0.98 },
          { dimension: "meal_goal", value: "occasion", confidence: 0.85 },
          { dimension: "budget", value: "100_200", confidence: 0.9 },
        ],
      },
      {
        input: "下午三点，晚上想吃火锅",
        patches: [
          { dimension: "meal_occasion", value: "dinner", confidence: 0.98 },
          { dimension: "meal_timing_intent", value: "later", confidence: 0.95 },
          { dimension: "cuisine_preference", value: { level: "specific_category", values: ["火锅"] }, confidence: 0.98 },
        ],
      },
      {
        input: "烤冷面",
        patches: [
          { dimension: "dish_preference", value: { values: ["烤冷面"] }, confidence: 0.95 },
        ],
      },
      {
        input: "两个人想吃日料，人均100左右，别太远",
        patches: [
          { dimension: "party_size", value: "two_people", confidence: 0.95 },
          { dimension: "cuisine_preference", value: { level: "specific_category", values: ["日料"] }, confidence: 0.95 },
          { dimension: "budget", value: "60_100", confidence: 0.9 },
          { dimension: "distance_tolerance", value: 800, confidence: 0.75 },
        ],
      },
    ],
    output_schema: {
      context: {},
      patches: [{ dimension: "schema key", value: "schema value", confidence: "0.3-1" }],
      hard_constraints: [],
      soft_preferences: [],
      negative_preferences: [],
      unsupported_preferences: [],
      evidence: [],
      reason: "不超过80字",
    },
  });
}
