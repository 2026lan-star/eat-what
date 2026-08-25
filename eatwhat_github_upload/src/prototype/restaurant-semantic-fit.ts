import type { MealFitProfile } from "../restaurant-meal-fit.ts";
import type { MealOccasion, UserContext } from "./user-context.ts";
import { contextValue } from "./user-context.ts";

/**
 * Restaurant Semantic Fit — score how well a restaurant's item-side semantic
 * profile (occasion_fit / goal_fit / party_fit / scene_fit, from
 * restaurant-meal-fit.ts) matches the user's current context.
 *
 * This is the supply-side counterpart the system was missing: user understanding
 * was detailed, but restaurants had no comparable per-daypart / per-goal fit, so
 * a 早点/粥铺 could win a dinner Top1. Two levers, deliberately different:
 *
 *   - semantic_fit (soft): a bounded reward/penalty that nudges ranking toward
 *     better-fitting venues. Applied INSIDE the ranking clamp.
 *   - semantic_conflict_penalty (hard): a large penalty for a STRONG mismatch
 *     (e.g. dinner intent × a店 whose dinner_fit ≈ 0.15). Applied OUTSIDE the clamp
 *     so extreme bad cases are pulled clearly apart, not just nudged.
 *
 * Pure & deterministic. Missing/low-confidence profile → neutral (0 fit, 0
 * penalty) so ranking gracefully falls back to base relevance.
 */

export type SemanticFitScore = {
  meal_fit_score: number;
  meal_goal_score: number;
  party_score: number;
  scene_score: number;
  // Combined soft reward, roughly -0.06..+0.10 (kept small; base relevance leads).
  semantic_score: number;
  // Large penalty (<= 0) for a strong, evidence-backed mismatch. 0 when no conflict.
  semantic_conflict_penalty: number;
  // Whether a STRONG conflict was detected (drives the Final Guard).
  strong_conflict: boolean;
  conflict_reason: string | null;
  fit_confidence: number;
  evidence: string[];
};

// --- Tunable thresholds (no magic numbers scattered in ranking) -------------
export const SEMANTIC_FIT = {
  // occasion_fit bands for the CURRENT meal occasion.
  OCCASION_STRONG: 0.7, // >= → clearly suitable
  OCCASION_NEUTRAL_LOW: 0.4, // [low, strong) → neutral-ish
  OCCASION_CONFLICT: 0.2, // < → strong conflict for a committed occasion
  // meal_goal "satisfying/ritual" floor when the user wants a proper meal.
  GOAL_CONFLICT: 0.25,
  // Soft reward/penalty scale for each sub-dimension.
  FIT_REWARD_SCALE: 0.06,
  // The hard penalty applied on a strong occasion conflict (before confidence).
  CONFLICT_PENALTY: 0.5,
  // Below this fit_confidence we don't fire a hard conflict (avoid punishing unknowns).
  MIN_CONFLICT_CONFIDENCE: 0.35,
} as const;

// Map the resolved user meal occasion to the item occasion_fit key.
function occasionKey(occasion: MealOccasion | null): keyof MealFitProfile["occasion_fit"] | null {
  switch (occasion) {
    case "breakfast": return "breakfast";
    case "brunch": return "brunch";
    case "lunch": return "lunch";
    case "afternoon_tea": return "afternoon_tea";
    case "dinner": return "dinner";
    case "late_night": return "late_night";
    default: return null; // snack / null → no occasion gating
  }
}

// Map user meal_goal → the item goal_fit key it most depends on.
function goalKey(goal: string | null): keyof MealFitProfile["goal_fit"] | null {
  switch (goal) {
    case "quick": return "quick";
    case "comfort": return "casual";
    case "satisfying": return "satisfying";
    case "occasion": return "ritual";
    case "explore": return "novelty";
    case "relax": return "casual";
    default: return null;
  }
}

function partyKey(party: string | null, scene: string | null): keyof MealFitProfile["party_fit"] | null {
  if (scene === "date") return "date";
  switch (party) {
    case "solo": return "solo";
    case "two_people": return scene === "date" ? "date" : "two_people";
    case "group": return "small_group";
    default: return null;
  }
}

function sceneKey(scene: string | null): keyof MealFitProfile["scene_fit"] | null {
  switch (scene) {
    case "work_meal": return "work_meal";
    case "casual": return "casual";
    case "date": return "date";
    case "friends_gathering": return "friends";
    case "business_meal": return "business";
    default: return null;
  }
}

const NEUTRAL: SemanticFitScore = {
  meal_fit_score: 0,
  meal_goal_score: 0,
  party_score: 0,
  scene_score: 0,
  semantic_score: 0,
  semantic_conflict_penalty: 0,
  strong_conflict: false,
  conflict_reason: null,
  fit_confidence: 0,
  evidence: [],
};

// Convert a 0..1 fit into a centered soft reward in [-scale, +scale].
function softReward(fit: number, scale: number): number {
  return Number(((fit - 0.5) * 2 * scale).toFixed(4));
}

/**
 * Score a restaurant's semantic fit against the user context + resolved occasion.
 */
export function semanticFit(args: {
  profile: MealFitProfile | undefined;
  context: UserContext;
  occasion: MealOccasion | null;
}): SemanticFitScore {
  const profile = args.profile;
  if (!profile || profile.meal_type === "unknown" || profile.fit_confidence <= 0) {
    return NEUTRAL; // graceful fallback: no item evidence → no semantic effect
  }

  const confidence = profile.fit_confidence;
  const evidence: string[] = [];

  // --- meal occasion fit -----------------------------------------------------
  const oKey = occasionKey(args.occasion);
  let mealFitScore = 0;
  let strongConflict = false;
  let conflictReason: string | null = null;
  let conflictPenalty = 0;
  if (oKey) {
    const oFit = profile.occasion_fit[oKey];
    mealFitScore = softReward(oFit, SEMANTIC_FIT.FIT_REWARD_SCALE);
    if (oFit >= SEMANTIC_FIT.OCCASION_STRONG) {
      evidence.push(`${args.occasion}适配 ${oFit.toFixed(2)}`);
    } else if (oFit <= SEMANTIC_FIT.OCCASION_CONFLICT && confidence >= SEMANTIC_FIT.MIN_CONFLICT_CONFIDENCE) {
      strongConflict = true;
      conflictReason = `${args.occasion}_fit=${oFit.toFixed(2)}`;
      conflictPenalty -= SEMANTIC_FIT.CONFLICT_PENALTY * confidence;
      evidence.push(`${args.occasion}适配仅 ${oFit.toFixed(2)}（明显不合时段）`);
    }
  }

  // --- meal goal fit ---------------------------------------------------------
  const gKey = goalKey(contextValue(args.context, "meal_goal"));
  let mealGoalScore = 0;
  if (gKey) {
    const gFit = profile.goal_fit[gKey];
    mealGoalScore = softReward(gFit, SEMANTIC_FIT.FIT_REWARD_SCALE);
    // A user who wants a proper/satisfying meal at a店 that clearly can't → conflict.
    if ((gKey === "satisfying" || gKey === "ritual") && gFit <= SEMANTIC_FIT.GOAL_CONFLICT
      && confidence >= SEMANTIC_FIT.MIN_CONFLICT_CONFIDENCE) {
      strongConflict = true;
      conflictReason = conflictReason ?? `${gKey}_fit=${gFit.toFixed(2)}`;
      conflictPenalty -= SEMANTIC_FIT.CONFLICT_PENALTY * 0.6 * confidence;
      evidence.push(`${gKey}适配仅 ${gFit.toFixed(2)}`);
    } else if (gFit >= SEMANTIC_FIT.OCCASION_STRONG) {
      evidence.push(`${gKey}适配 ${gFit.toFixed(2)}`);
    }
  }

  // --- party fit (soft only) -------------------------------------------------
  const pKey = partyKey(contextValue(args.context, "party_size"), contextValue(args.context, "scene"));
  let partyScore = 0;
  if (pKey) {
    const pFit = profile.party_fit[pKey];
    partyScore = softReward(pFit, SEMANTIC_FIT.FIT_REWARD_SCALE * 0.7);
    if (pFit >= SEMANTIC_FIT.OCCASION_STRONG) evidence.push(`${pKey}适配 ${pFit.toFixed(2)}`);
  }

  // --- scene fit (soft only) — never invents evidence (date needs real fit) --
  const sKey = sceneKey(contextValue(args.context, "scene"));
  let sceneScore = 0;
  if (sKey) {
    const sFit = profile.scene_fit[sKey];
    sceneScore = softReward(sFit, SEMANTIC_FIT.FIT_REWARD_SCALE * 0.7);
    if (sFit >= SEMANTIC_FIT.OCCASION_STRONG) evidence.push(`${sKey}适配 ${sFit.toFixed(2)}`);
  }

  const semanticScore = Number(
    (mealFitScore + mealGoalScore + partyScore + sceneScore).toFixed(4),
  );

  return {
    meal_fit_score: mealFitScore,
    meal_goal_score: mealGoalScore,
    party_score: partyScore,
    scene_score: sceneScore,
    semantic_score: semanticScore,
    semantic_conflict_penalty: Number(conflictPenalty.toFixed(4)),
    strong_conflict: strongConflict,
    conflict_reason: conflictReason,
    fit_confidence: confidence,
    evidence,
  };
}
