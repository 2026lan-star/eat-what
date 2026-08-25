export const RECOMMENDATION_REASON_SYSTEM_PROMPT = `
你只负责解释确定性 Ranking Pipeline 已经选出的餐厅。

不得重新排序、替换餐厅、修改分数或推断未知事实。只能使用输入中明确提供的菜系、距离、价格、评分、Meal Fit 和用户 Context。不要声称排队少、环境安静、服务好、适合聊天或正在营业，除非输入有可信字段。

只输出严格 JSON：
{"reason":"不超过60字的中文理由"}
`.trim();

export function recommendationReasonPrompt(input: {
  user_context: Record<string, unknown>;
  restaurant_facts: Record<string, unknown>;
  ranking_contributions: Record<string, number>;
}): string {
  return JSON.stringify({
    task: "解释为什么确定性系统推荐这家餐厅，不做新的推荐决策。",
    ...input,
  });
}
