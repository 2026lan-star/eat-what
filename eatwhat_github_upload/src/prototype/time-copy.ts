export function diningHeadlineForHour(hour: number): string {
  if (hour >= 11 && hour < 14) return "今天中午，就别纠结了。";
  if (hour >= 17 && hour < 23) return "今晚这顿，就别纠结了。";
  return "今天这顿，就别纠结了。";
}

export function currentDiningHeadline(date = new Date()): string {
  return diningHeadlineForHour(date.getHours());
}

/** Time-aware short noun for the current meal, e.g. "今晚这顿" / "今天中午". */
export function diningNounForHour(hour: number): string {
  if (hour >= 11 && hour < 14) return "今天中午";
  if (hour >= 17 && hour < 23) return "今晚这顿";
  return "今天这顿";
}

export function currentMealNoun(date = new Date()): string {
  return diningNounForHour(date.getHours());
}

/** Meal-period label for the home supply line, e.g. "晚餐时间". Same hour bands. */
export function diningPeriodLabelForHour(hour: number): string {
  if (hour < 10) return "早餐时间";
  if (hour < 14) return "午餐时间";
  if (hour < 17) return "下午时间";
  if (hour < 22) return "晚餐时间";
  return "夜宵时间";
}

export function currentMealPeriodLabel(date = new Date()): string {
  return diningPeriodLabelForHour(date.getHours());
}
