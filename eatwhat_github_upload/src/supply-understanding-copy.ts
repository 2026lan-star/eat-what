export function supplyResultJudgement(args: {
  sparse: boolean;
  expandedRange: boolean;
}): string {
  if (!args.sparse) {
    return "我会优先从这些真实可选的店里帮你做决定。";
  }
  return args.expandedRange
    ? "附近现在选择不算多，我已经帮你扩大了一点范围。"
    : "附近现在选择不算多，我会从当前真实可选的店里仔细挑。";
}
