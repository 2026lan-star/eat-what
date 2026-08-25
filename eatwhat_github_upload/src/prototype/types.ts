import type { V1Question, V1RankingItem, V1Restaurant } from "../interaction-policy-v1.ts";
import type { CompiledContextStrategy, V2RankingItem } from "../context-policy-v2.ts";
import type { RestaurantSemanticProfile } from "../restaurant-semantic-profile.ts";
import type { RestaurantEligibility } from "../restaurant-eligibility.ts";
import type { PolicyAction } from "./policy-action.ts";
import type { PolicyQuestion, QuestionHistoryEntry } from "./question-orchestrator.ts";
import type { ContextDimension, UserContext } from "./user-context.ts";
import type { DecisionIntent } from "./user-context.ts";
import type {
  FreeTextParseResponse,
  IntentUnderstanding,
  ParseConflict,
  ParsedContextValue,
  UnderstandingState,
} from "./free-text.ts";
import type { MealOccasionResolution } from "./meal-occasion.ts";
import type { NextQuestionResponse } from "./question-orchestrator.ts";
import type { DecisionLocation, LocationDiagnostic } from "./location.ts";
import type { RecallCoverage } from "./recall-coverage.ts";
import type { MealFitProfile } from "../restaurant-meal-fit.ts";
import type { RecommendationSessionState, RejectReason } from "./recommendation.ts";
import type { AgentAction, AgentTraceStep } from "./dining-agent.ts";
import type {
  CandidateQualityProfile,
  CandidateQualityFunnel,
  DiningVenueProfile,
  VenueQualityDiagnostic,
} from "../restaurant-venue-quality.ts";
import type {
  CandidateSupplySummary,
  SupplyCluster,
} from "../restaurant-supply-summary.ts";
import type {
  ResolvedLocationContext,
  SupplySnapshot,
} from "../supply-snapshot.ts";
import type { SpatialRecallMetadata } from "./spatial-recall.ts";

export type PrototypeRestaurant = V1Restaurant & {
  address: string | null;
  location: string | null;
  photo_url: string | null;
  photo_urls: string[];
  opentime_today: string | null;
  eligibility?: RestaurantEligibility;
  semantic_profile?: RestaurantSemanticProfile;
  meal_fit?: MealFitProfile;
  venue_profile?: DiningVenueProfile;
  quality_profile?: CandidateQualityProfile;
};

export type PoiResponse = {
  location: DecisionLocation;
  source: "amap_cached_real_poi" | "amap_live_poi_v2";
  requests: number;
  radius: number;
  cache: {
    key: string;
    hit: boolean;
    age_ms: number | null;
    recall_version: string;
  };
  recall: RecallCoverage & {
    seed_count: number;
    raw_poi_count: number;
    dedup_count: number;
    valid_count: number;
    complete: boolean;
  };
  spatial_recall: SpatialRecallMetadata;
  location_diagnostic?: Pick<LocationDiagnostic, "raw_wgs84" | "final_gcj02" | "coordinate_conversion">;
  eligibility?: { raw_unique: number; valid: number; rejected: number };
  restaurants: PrototypeRestaurant[];
};

export type FunnelStep = {
  order: number;
  question: string;
  answer: string;
  before: number;
  after: number;
  shrink_rate: number;
};

export type QuestionSnapshot = {
  order: number;
  action: PolicyAction;
  dimension?: ContextDimension;
  selected?: PolicyQuestion;
  all_scores: V1Question[];
  policy_source?: "deepseek" | "deterministic_fallback" | "fallback_v1";
  fallback_reason?: string;
  model_reason?: string;
  latency_ms?: number;
  input_summary?: NextQuestionResponse["input_summary"];
  agent_action?: AgentAction;
  final_action?: AgentAction;
  guardrail_override?: boolean;
  override_reason?: string | null;
  question_source?: "deepseek_generated" | "deterministic_fallback";
};

export type DebugSnapshot = {
  updated_at: string;
  session_id: string;
  location_name: string;
  source: string;
  location_context: ResolvedLocationContext | null;
  recommendation_location_context: ResolvedLocationContext | null;
  supply_snapshot: SupplySnapshot | null;
  supply_snapshot_invariants: {
    violations: string[];
    recommendation_location_matches: boolean | null;
  } | null;
  decision_intent: DecisionIntent | null;
  raw_free_text: string | null;
  free_text_parse: FreeTextParseResponse | null;
  understanding: {
    state: UnderstandingState;
    raw_text: string | null;
    local_parse: ParsedContextValue[];
    deepseek_parse: ParsedContextValue[];
    merged_parse: ParsedContextValue[];
    parse_conflicts: ParseConflict[];
    displayed_chips: string[];
    deepseek_raw_response: string | null;
    deepseek_normalized: ParsedContextValue[];
    merged_understanding: IntentUnderstanding;
    normalize_warnings: string[];
    parse_error: string | null;
    ui_fallback_used: boolean;
    ui_error_stack: string | null;
  };
  meal_occasion: MealOccasionResolution;
  final_guard: {
    original_top1: { id: string; name: string } | null;
    guard_pass: boolean | null;
    guard_reject_reason: string[];
    replacement_top1: { id: string; name: string } | null;
  };
  initial_count: number;
  current_count: number;
  stop_reason: string | null;
  funnel: FunnelStep[];
  questions: QuestionSnapshot[];
  ranking: Array<V1RankingItem | V2RankingItem>;
  base_ranking: V2RankingItem[];
  user_context: UserContext;
  context_strategy: CompiledContextStrategy;
  question_history: QuestionHistoryEntry[];
  map_display_pool: { district_count: number; restaurant_count: number; cached_district_count: number };
  recommendation_pool: { initial_count: number; current_count: number; eligibility_rejected: number };
  latest_policy: {
    action: PolicyAction;
    dimension?: ContextDimension;
    question?: string;
    policy_source: "deepseek" | "deterministic_fallback" | "fallback_v1";
    fallback_reason?: string;
  } | null;
  location_diagnostic: LocationDiagnostic;
  recall: PoiResponse["recall"] | null;
  spatial_recall: SpatialRecallMetadata | null;
  meal_fit_distribution: Record<string, number>;
  recommendation_session: RecommendationSessionState;
  agent_trace: AgentTraceStep[];
  candidate_quality: {
    funnel: CandidateQualityFunnel | null;
    diagnostics: VenueQualityDiagnostic[];
  };
  supply_understanding: {
    phase:
      | "locating"
      | "recalling"
      | "summarizing"
      | "ready_await_confirm"
      | "confirmed";
    raw_recall_count: number | null;
    final_usable_count: number | null;
    within_1km_count: number | null;
    top_clusters: SupplyCluster[];
    confirmed_at: string | null;
    location_name: string | null;
    meal_period_label: string | null;
    expanded_range: boolean | null;
    sparse: boolean | null;
  } | null;
  food_supply_rail: Array<{
    category_key: string;
    category: string;
    count: number;
    asset_key: string;
  }>;
  supply_understanding_transition: {
    phase: string;
    location_name: string | null;
    recalled_count: number | null;
    final_usable_count: number | null;
    one_km_count: number | null;
    expanded_range: boolean | null;
    top_clusters: SupplyCluster[];
    confirmed_at: string | null;
  };
  agent_supply_context: {
    supply_summary_sent_to_llm: CandidateSupplySummary | null;
    supply_sensitive_question: {
      dimension: ContextDimension | null;
      question: string | null;
      action: AgentAction | null;
    } | null;
    expected_ranking_impact: string | null;
  } | null;
  // Counters that separate internal Agent loop activity from what the user was
  // actually asked. visible_question_count is the ONLY user-facing question count.
  interaction_counters: {
    visible_question_count: number;
    agent_decision_count: number;
    observe_count: number;
    tool_call_count: number;
  };
  // Why the Agent asked THIS question (or ranked) — the per-dimension
  // ask-worthiness scores behind the latest decision, so /debug can explain
  // "why this question and not another".
  question_selection: {
    action: AgentAction | null;
    selected_dimension: ContextDimension | null;
    override_reason: string | null;
    has_strong_intent: boolean;
    candidates: Array<{
      dimension: ContextDimension;
      semantic_compatibility: number;
      expected_ranking_impact: number;
      candidate_partition_quality: number;
      redundancy: number;
      conflict_risk: number;
      ask_value: number;
      worth_asking: boolean;
      reason: string;
    }>;
  } | null;
  // Why the current restaurant's reject reasons are what they are — evidence and
  // scores per candidate reason, plus what the last reject did to state/ranking.
  reject_reason_selection: {
    current_restaurant: {
      id: string;
      name: string;
      category: string;
      cuisine_group: string;
      avg_price: number | null;
      distance: number | null;
      tags: string[];
      scene_tags: string[];
    };
    title: string;
    subtitle: string | null;
    detected_attributes: string[];
    already_asked: ContextDimension[];
    recent_feedback: Array<{
      restaurant_id: string;
      category: string | null;
      cuisine_group: string | null;
      action: string;
      dimension: string | null;
      value: string | null;
    }>;
    remaining_supply: {
      total: number;
      category_distribution: Record<string, number>;
      price_distribution: Record<string, number>;
      distance_distribution: Record<string, number>;
      meal_type_distribution: Record<string, number>;
      staple_distribution: Record<string, number>;
      taste_distribution: Record<string, number>;
    };
    selected_options: Array<{
      id: string;
      label: string;
      description?: string;
      dimension: string;
      value: string;
      action: string;
      target_count: number;
    }>;
    generation_debug: {
      generated_options: string[];
      removed_by_asked_dimensions: string[];
      removed_by_supply_validation: string[];
      options_after_filter: string[];
      backfilled_options: string[];
      final_options: string[];
    };
    candidate_dimensions: Array<{
      id: string;
      dimension: string;
      label: string;
      description?: string;
      value: string;
      action: string;
      applicable: boolean;
      restaurant_feature_significance: number;
      remaining_supply_separation: number;
      expected_ranking_impact: number;
      history_novelty: number;
      score: number;
      evidence: string[];
      target_count: number;
      selected: boolean;
      rejected_reason: string | null;
      removed_by_asked_dimensions: boolean;
      removed_by_supply_validation: boolean;
      removed_by_history: boolean;
    }>;
    next_action: "RECOMMEND" | "ASK" | "EXPAND";
  } | null;
  feedback_effect: {
    selected_reason: RejectReason | null;
    feedback_dimension?: string | null;
    feedback_value?: string | null;
    current_restaurant: {
      id: string;
      name: string;
      category: string;
    };
    current_feedback: {
      label: string;
      dimension: string;
      value: string;
    };
    rejected_restaurant: { id: string; name: string } | null;
    state_update: {
      distance_max: number | null;
      budget_max: number | null;
      rejected_categories: string[];
      novelty_preference: string | null;
    };
    updated_preferences: {
      score_preference: {
        dimension: string;
        value: string;
        target_count: number;
      };
      budget: string | null;
      distance_tolerance: number | null;
      novelty_preference: string | null;
    };
    recent_categories: string[];
    generated_feedback_dimensions: string[];
    selected_feedback_options: Array<{
      label: string;
      dimension: string;
      value: string;
      target_count: number;
    }>;
    next_action: "RECOMMEND" | "ASK" | "EXPAND";
    ranking_before: Array<{ id: string; name: string }>;
    ranking_after: Array<{ id: string; name: string }>;
    recommendation_change_reason: {
      title: string;
      detail: string;
    } | null;
  } | null;
  // Question Planner V2: the Counterfactual Ranking Value behind the latest
  // ASK/RANK decision. For each candidate dimension we simulated its
  // representative answers through the REAL ranking pipeline and measured how
  // much the Top ranking moved — so /debug can answer "why ASK budget, and why
  // NOT distance/meal_occasion" with real evidence, not tuned constants.
  counterfactual_question_value: {
    // The decision the counterfactual planner actually produced.
    action: "ASK" | "RANK";
    selected_dimension: ContextDimension | null;
    reason: string;
    // How the model/guardrail decision was reconciled with the counterfactual plan.
    source_action: AgentAction | null;
    outcome: "kept" | "downgraded_to_rank" | "retargeted" | "upgraded_to_ask" | "fallback_v1" | "not_applicable";
    fallback_reason: string | null;
    baseline_top3: Array<{ id: string; name: string }>;
    ranking_runs: number;
    evaluations: Array<{
      dimension: ContextDimension;
      semantic_compatibility: number;
      redundancy: number;
      conflict_risk: number;
      expected_ranking_impact: number;
      answer_partition_quality: number;
      interaction_cost: number;
      question_value: number;
      worth_asking: boolean;
      reason: string;
      answer_scenarios: Array<{
        answer_label: string;
        is_anchor: boolean;
        candidate_count: number;
        top3: Array<{ id: string; name: string }>;
        top1_changed: boolean;
        top3_jaccard: number;
        top5_jaccard: number;
        rank_movement: number;
      }>;
    }>;
    rejected: Array<{
      dimension: ContextDimension;
      reason: string;
      semantic_compatibility: number;
      redundancy: number;
      conflict_risk: number;
    }>;
  } | null;
  // First Round Preference: what the natural-language parse knew, what the user
  // picked on the single-page selector, which dimensions were explicitly deferred
  // ("都可以/还没定") vs. left truly unknown, and the resulting context.
  first_round_preference: {
    entry_source: "expression" | "no_preference";
    raw_expression: string | null;
    known_before: ContextDimension[];
    selected: Array<{ dimension: ContextDimension; option: string }>;
    explicit_any: ContextDimension[];
    unknown_after: ContextDimension[];
    context_after: UserContext;
  } | null;
  // First Round PLANNER: the value-driven decision of WHICH single dimension to
  // ask (or to skip the first round entirely). Every dimension is scored via the same
  // real buildCandidatePipeline + rankV2 counterfactual, so /debug can answer
  // "why show budget but not distance".
  first_round_plan: {
    entry_source: "expression" | "no_preference";
    candidate_count: number;
    known_dimensions: ContextDimension[];
    prefilled_dimensions: ContextDimension[];
    explicit_any: ContextDimension[];
    ranking_runs: number;
    selected_question: {
      dimension: ContextDimension;
      question: string;
      options: Array<{
        label: string;
        candidate_count: number;
        candidate_share: number;
        is_any: boolean;
      }>;
    } | null;
    evaluated_dimensions: Array<{
      dimension: ContextDimension;
      expected_impact: number;
      candidate_partition: number;
      candidate_reduction: number;
      interaction_cost: number;
      question_value: number;
      qualified: boolean;
      reason: string;
    }>;
    skipped_dimensions: Array<{ dimension: ContextDimension; reason: string }>;
  } | null;
  decision_questions: Array<{
    stage: "first_round" | "agent";
    candidate_count: number;
    action: "ASK" | "RANK";
    evaluated_dimensions: Array<{
      dimension: ContextDimension;
      expected_impact: number;
      candidate_partition: number;
      question_value: number;
      selected: boolean;
      reason: string;
    }>;
    selected_dimension: ContextDimension | null;
    question: string | null;
    options: Array<{
      label: string;
      candidate_count: number;
      is_any: boolean;
    }>;
  }>;
  // Restaurant Semantic Profile (v6.9): per-Top-N item-side understanding + how it
  // moved ranking, so /debug can answer "why 早点 got pushed down at dinner".
  restaurant_semantic_profiles: {
    occasion: string | null;
    items: Array<{
      poi_id: string;
      name: string;
      rank: number;
      occasion_fit: Record<string, number>;
      goal_fit: Record<string, number>;
      party_fit: Record<string, number>;
      scene_fit: Record<string, number>;
      semantic_tags: string[];
      fit_confidence: number;
      base_score: number;
      semantic_fit_adjustment: number;
      semantic_conflict_penalty: number;
      final_score: number;
      semantic_guard_pass: boolean;
      guard_reject_reason: string[];
    }>;
  } | null;
};
