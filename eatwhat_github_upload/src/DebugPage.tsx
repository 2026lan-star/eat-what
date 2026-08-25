import {
  ArrowLeft,
  Bug,
  Clock3,
  Database,
  Gauge,
  GitBranch,
  MapPin,
  ShieldCheck,
} from "lucide-react";
import type { DebugSnapshot } from "./prototype/types.ts";

export const DEBUG_STORAGE_KEY = "today-eat-debug-v6";

function readSnapshot(): DebugSnapshot | null {
  try {
    const snapshot = JSON.parse(
      localStorage.getItem(DEBUG_STORAGE_KEY) ?? "null",
    ) as DebugSnapshot | null;
    if (!snapshot) return null;
    const emptyUnderstanding = {
      hard_constraints: [],
      soft_preferences: [],
      context: [],
      negative_preferences: [],
      unsupported_preferences: [],
      known_dimensions: [],
      dimensions: [],
      chips: [],
      evidence: [],
    };
    const rejectReasonSelection = snapshot.reject_reason_selection
      && "current_restaurant" in snapshot.reject_reason_selection
      && "generation_debug" in snapshot.reject_reason_selection
      ? snapshot.reject_reason_selection
      : null;
    return {
      ...snapshot,
      location_context: snapshot.location_context ?? null,
      recommendation_location_context:
        snapshot.recommendation_location_context ?? null,
      supply_snapshot: snapshot.supply_snapshot ?? null,
      supply_snapshot_invariants:
        snapshot.supply_snapshot_invariants ?? null,
      spatial_recall: snapshot.spatial_recall ?? null,
      candidate_quality: snapshot.candidate_quality ?? {
        funnel: null,
        diagnostics: [],
      },
      supply_understanding: snapshot.supply_understanding ?? null,
      food_supply_rail: snapshot.food_supply_rail ?? [],
      supply_understanding_transition: snapshot.supply_understanding_transition ?? {
        phase: "idle",
        location_name: null,
        recalled_count: null,
        final_usable_count: null,
        one_km_count: null,
        expanded_range: null,
        top_clusters: [],
        confirmed_at: null,
      },
      agent_supply_context: snapshot.agent_supply_context ?? null,
      interaction_counters: snapshot.interaction_counters ?? {
        visible_question_count: 0,
        agent_decision_count: 0,
        observe_count: 0,
        tool_call_count: 0,
      },
      question_selection: snapshot.question_selection ?? null,
      reject_reason_selection: rejectReasonSelection,
      feedback_effect: snapshot.feedback_effect ?? null,
      counterfactual_question_value: snapshot.counterfactual_question_value ?? null,
      first_round_preference: snapshot.first_round_preference ?? null,
      first_round_plan: snapshot.first_round_plan ?? null,
      decision_questions: snapshot.decision_questions ?? [],
      restaurant_semantic_profiles: snapshot.restaurant_semantic_profiles ?? null,
      understanding: {
        state: snapshot.understanding?.state ?? "idle",
        raw_text: snapshot.understanding?.raw_text ?? null,
        local_parse: snapshot.understanding?.local_parse ?? [],
        deepseek_parse: snapshot.understanding?.deepseek_parse ?? [],
        merged_parse: snapshot.understanding?.merged_parse ?? [],
        parse_conflicts: snapshot.understanding?.parse_conflicts ?? [],
        displayed_chips: snapshot.understanding?.displayed_chips ?? [],
        deepseek_raw_response: snapshot.understanding?.deepseek_raw_response ?? null,
        deepseek_normalized: snapshot.understanding?.deepseek_normalized ?? [],
        merged_understanding: snapshot.understanding?.merged_understanding
          ?? emptyUnderstanding,
        normalize_warnings: snapshot.understanding?.normalize_warnings ?? [],
        parse_error: snapshot.understanding?.parse_error ?? null,
        ui_fallback_used: snapshot.understanding?.ui_fallback_used ?? false,
        ui_error_stack: snapshot.understanding?.ui_error_stack ?? null,
      },
      meal_occasion: snapshot.meal_occasion ?? {
        local_time: "unknown",
        meal_occasion_prior: "dinner",
        meal_occasion_candidates: [],
        confirmed_meal_occasion: "dinner",
        meal_occasion: "dinner",
        meal_occasion_confidence: 0,
        meal_occasion_source: null,
        meal_timing_intent: "now",
        ambiguity: "none",
        ambiguous: false,
        explicit_evidence: null,
      },
      final_guard: snapshot.final_guard ?? {
        original_top1: null,
        guard_pass: null,
        guard_reject_reason: [],
        replacement_top1: null,
      },
    };
  } catch {
    return null;
  }
}

function score(value: number): string {
  return value.toFixed(3);
}

function optionalScore(value: number | null): string {
  return value === null ? "n/a" : score(value);
}

function selectedDimension(entry: DebugSnapshot["questions"][number]): string {
  if (entry.dimension) return entry.dimension;
  if (entry.selected?.question_kind === "v1") return entry.selected.type;
  return entry.selected?.dimension ?? "none";
}

function rejectMetrics(snapshot: DebugSnapshot) {
  const session = snapshot.recommendation_session;
  const rejected = new Set(session.exposure.session_rejected_restaurants);
  const exposure = session.exposure.restaurant_exposure_count;
  const shownCount = Object.values(exposure).reduce((sum, count) => sum + count, 0);
  const uniqueShownCount = Object.keys(exposure).length;
  const unseen = (id: string) => !rejected.has(id) && !(exposure[id] ?? 0);
  const survivalRate = session.reject_count
    ? session.reject_survival_count / session.reject_count
    : 1;
  return {
    reject_count: session.reject_count,
    reject_survival_count: session.reject_survival_count,
    reject_survival_rate: survivalRate,
    top1_unique_rate: shownCount ? uniqueShownCount / shownCount : 1,
    reject_after_repeat_rate: shownCount ? (shownCount - uniqueShownCount) / shownCount : 0,
    average_rejects_per_window_refresh: session.window_refresh_count
      ? session.reject_count / session.window_refresh_count
      : null,
    average_rejects_per_expand_recall: session.expand_recall_count
      ? session.reject_count / session.expand_recall_count
      : null,
    exhausted_recovery_success_rate: survivalRate,
    reject_reason: session.last_reject_reason,
    current_restaurant: session.current_restaurant_id,
    session_rejected_restaurants: session.exposure.session_rejected_restaurants,
    current_window: session.window.candidate_ids,
    window_version: session.window.version,
    window_candidate_count: session.window.candidate_ids.length,
    unseen_window_count: session.window.candidate_ids.filter(unseen).length,
    full_pool_count: snapshot.base_ranking.length,
    full_pool_unseen_count: snapshot.base_ranking.filter((item) => unseen(item.restaurant.id)).length,
    soft_constraint_relaxation: session.soft_constraints,
    expand_recall_triggered: session.expand_recall_triggered,
    recovery_level: session.recovery_level,
    recommendation_state: session.recommendation_state,
    empty_reason: session.empty_reason,
  };
}

function agentMetrics(snapshot: DebugSnapshot) {
  const trace = snapshot.agent_trace ?? [];
  const actionFrequency = trace.reduce<Record<string, number>>((counts, step) => {
    counts[step.decide.agent_action] = (counts[step.decide.agent_action] ?? 0) + 1;
    return counts;
  }, {});
  const generatedQuestions = trace.filter((step) =>
    step.decide.question_source === "deepseek_generated").length;
  const fallbackQuestions = trace.filter((step) =>
    step.decide.question_source === "deterministic_fallback").length;
  const modelCalls = trace.filter((step) =>
    step.decide.policy_source === "deepseek"
    || step.decide.fallback_reason?.startsWith("deepseek_")).length;
  return {
    total_decisions: trace.length,
    action_frequency: actionFrequency,
    guardrail_override_count: trace.filter((step) => step.guardrail.override).length,
    fallback_count: trace.filter((step) => step.decide.policy_source === "deterministic_fallback").length,
    average_agent_latency_ms: modelCalls
      ? Math.round(trace.reduce((sum, step) => sum + step.decide.latency_ms, 0) / modelCalls)
      : 0,
    generated_question_count: generatedQuestions,
    dynamic_generation_rate: generatedQuestions + fallbackQuestions
      ? generatedQuestions / (generatedQuestions + fallbackQuestions)
      : 0,
  };
}

export default function DebugPage() {
  const snapshot = readSnapshot();
  return (
    <main className="debug-shell">
      <header className="debug-header">
        <div>
          <p className="eyebrow"><Bug size={15} /> 独立调试视图</p>
          <h1>Interaction Policy Inspector</h1>
          <p>候选漏斗、动态问题评分与最终 Ranking；该路由不会出现在用户流程中。</p>
        </div>
        <a className="debug-back" href="/"><ArrowLeft size={17} /> 返回原型</a>
      </header>

      {!snapshot ? (
        <section className="debug-empty">
          <Database size={24} />
          <h2>还没有可查看的会话</h2>
          <p>先在普通原型完成至少一次位置选择，调试快照会保存在当前浏览器。</p>
        </section>
      ) : (
        <>
          <section className="debug-stats" aria-label="会话概要">
            <article><span>位置</span><strong>{snapshot.location_name}</strong></article>
            <article><span>Decision Intent</span><strong>{snapshot.decision_intent ?? "unknown"}</strong></article>
            <article><span>初始候选</span><strong>{snapshot.initial_count}</strong></article>
            <article><span>当前候选</span><strong>{snapshot.current_count}</strong></article>
            <article><span>停止原因</span><strong>{snapshot.stop_reason ?? "尚未停止"}</strong></article>
          </section>

          <section className="debug-section">
            <div className="section-heading"><Gauge size={19} /><h2>Supply</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              location_context: snapshot.location_context,
              recommendation_location_context:
                snapshot.recommendation_location_context,
              supply_snapshot: snapshot.supply_snapshot,
              invariants: snapshot.supply_snapshot_invariants,
              raw_poi_count: snapshot.recall?.raw_poi_count ?? 0,
              pipeline_input_count: snapshot.supply_snapshot?.rawSupplyCount ?? 0,
              dining_venue_valid_count: snapshot.candidate_quality.funnel?.dining_venue_valid_count ?? 0,
              meal_occasion_fit_count: snapshot.candidate_quality.funnel?.meal_occasion_fit_count ?? 0,
              quality_valid_count: snapshot.candidate_quality.funnel?.quality_valid_count ?? 0,
              final_usable_candidate_count: snapshot.candidate_quality.funnel?.final_usable_candidate_count ?? 0,
              unseen_usable_count: snapshot.agent_trace.at(-1)?.observe.candidate_summary.unseen_count ?? 0,
              expand_reason: [...snapshot.agent_trace].reverse().find((step) =>
                step.guardrail.final_action === "EXPAND_RECALL")?.guardrail.override_reason
                ?? [...snapshot.agent_trace].reverse().find((step) =>
                  step.decide.agent_action === "EXPAND_RECALL")?.decide.reason_code
                ?? null,
              expand_stage: snapshot.recommendation_session.expand_recall_count,
            }, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><MapPin size={19} /><h2>Spatial Recall</h2></div>
            {snapshot.spatial_recall
              ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
                target_radius: snapshot.spatial_recall.targetRadius,
                active_radius: snapshot.spatial_recall.activeRadius,
                requested_layer: snapshot.spatial_recall.requestedLayer,
                completed_layers: snapshot.spatial_recall.completedLayers,
                complete_500m: snapshot.spatial_recall.complete500m,
                complete_1km: snapshot.spatial_recall.complete1km,
                complete_2km: snapshot.spatial_recall.complete2km,
                complete_3km: snapshot.spatial_recall.complete3km,
                query_count: snapshot.spatial_recall.queryCount,
                successful_queries: snapshot.spatial_recall.successfulQueryCount,
                failed_queries: snapshot.spatial_recall.failedQueryCount,
                cache_hits: snapshot.spatial_recall.cacheHits,
                request_count: snapshot.spatial_recall.requestCount,
                max_query_count: snapshot.spatial_recall.maxSpatialQueryCount,
                query_centers: snapshot.spatial_recall.queryCenters,
              }, null, 2)}</pre>
              : <p className="debug-empty">暂无空间召回数据。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><Bug size={19} /><h2>INTERACTION COUNTERS</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              // Canonical count of questions actually rendered to the user.
              visible_question_count: snapshot.interaction_counters.visible_question_count,
              // Internal loop activity — NOT shown to the user.
              agent_decision_count: snapshot.interaction_counters.agent_decision_count,
              observe_count: snapshot.interaction_counters.observe_count,
              tool_call_count: snapshot.interaction_counters.tool_call_count,
              note: "visible_question_count = 用户真实被问次数；其余为 Agent 内部循环次数，二者彻底分开。",
            }, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>QUESTION SELECTION</h2></div>
            {snapshot.question_selection ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              action: snapshot.question_selection.action,
              selected_dimension: snapshot.question_selection.selected_dimension,
              override_reason: snapshot.question_selection.override_reason,
              has_strong_intent: snapshot.question_selection.has_strong_intent,
              // Every dimension the Agent could have asked, scored. worth_asking=false
              // rows show WHY a question was rejected (e.g. conflicts_with_known_cuisine_intent).
              candidates: snapshot.question_selection.candidates.map((candidate) => ({
                dimension: candidate.dimension,
                semantic_compatibility: candidate.semantic_compatibility,
                expected_ranking_impact: candidate.expected_ranking_impact,
                candidate_partition: candidate.candidate_partition_quality,
                ask_value: candidate.ask_value,
                worth_asking: candidate.worth_asking,
                reason: candidate.reason,
              })),
            }, null, 2)}</pre> : <p className="debug-empty">暂无问题选择解释（尚未产生 Agent 决策）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>FIRST ROUND PLANNER</h2></div>
            {snapshot.first_round_plan ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              entry_source: snapshot.first_round_plan.entry_source,
              candidate_count: snapshot.first_round_plan.candidate_count,
              known_dimensions: snapshot.first_round_plan.known_dimensions,
              prefilled_dimensions: snapshot.first_round_plan.prefilled_dimensions,
              explicit_any: snapshot.first_round_plan.explicit_any,
              ranking_runs: snapshot.first_round_plan.ranking_runs,
              selected_question: snapshot.first_round_plan.selected_question,
              evaluated_dimensions: snapshot.first_round_plan.evaluated_dimensions,
              skipped_dimensions: snapshot.first_round_plan.skipped_dimensions,
            }, null, 2)}</pre> : <p className="debug-empty">暂无首轮规划（尚未从首页进入）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>DECISION QUESTION</h2></div>
            {snapshot.decision_questions.length
              ? <pre className="debug-json" tabIndex={0}>{JSON.stringify(
                snapshot.decision_questions,
                null,
                2,
              )}</pre>
              : <p className="debug-empty">暂无动态决策问题。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>FIRST ROUND PREFERENCE</h2></div>
            {snapshot.first_round_preference ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              entry_source: snapshot.first_round_preference.entry_source,
              raw_expression: snapshot.first_round_preference.raw_expression,
              // What natural-language understood BEFORE the first round.
              known_before: snapshot.first_round_preference.known_before,
              // What the user picked on the single page (group:option → dimensions).
              selected: snapshot.first_round_preference.selected,
              // Dimensions the user actively deferred ("都可以/还没定") — NOT re-asked.
              explicit_any: snapshot.first_round_preference.explicit_any,
              // Dimensions still truly unknown — the Counterfactual Planner MAY ask.
              unknown_after: snapshot.first_round_preference.unknown_after,
              context_after: snapshot.first_round_preference.context_after.fields,
            }, null, 2)}</pre> : <p className="debug-empty">暂无首轮偏好（尚未进入首轮筛选）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>COUNTERFACTUAL QUESTION VALUE</h2></div>
            {snapshot.counterfactual_question_value ? (() => {
              const cf = snapshot.counterfactual_question_value;
              const nameList = (rows: Array<{ name: string }>) => rows.map((row) => row.name).join(" / ") || "（空）";
              return <pre className="debug-json" tabIndex={0}>{JSON.stringify({
                // FINAL decision from the counterfactual planner, and how it was
                // reconciled with the model/guardrail action.
                action: cf.action,
                selected_question: cf.selected_dimension ?? "none",
                reason: cf.reason,
                source_action: cf.source_action,
                outcome: cf.outcome,
                fallback_reason: cf.fallback_reason,
                ranking_runs: cf.ranking_runs,
                baseline_top3: nameList(cf.baseline_top3),
                // Per-dimension counterfactual value. For each candidate question we
                // simulated its representative answers through the REAL ranking
                // pipeline; expected_ranking_impact is derived from top1_change /
                // top3_jaccard / rank_movement — NOT from tuned dimension constants.
                candidate_questions: cf.evaluations.map((evaluation) => ({
                  dimension: evaluation.dimension,
                  question_value: evaluation.question_value,
                  worth_asking: evaluation.worth_asking,
                  reason: evaluation.reason,
                  expected_ranking_impact: evaluation.expected_ranking_impact,
                  answer_partition_quality: evaluation.answer_partition_quality,
                  interaction_cost: evaluation.interaction_cost,
                  semantic_compatibility: evaluation.semantic_compatibility,
                  answer_simulations: evaluation.answer_scenarios.map((scenario) => ({
                    answer: scenario.answer_label,
                    is_anchor: scenario.is_anchor,
                    candidate_count: scenario.candidate_count,
                    top3: nameList(scenario.top3),
                    top1_changed: scenario.top1_changed,
                    top3_jaccard: scenario.top3_jaccard,
                    top5_jaccard: scenario.top5_jaccard,
                    rank_movement: scenario.rank_movement,
                  })),
                })),
                // Dimensions rejected by the cheap V1 qualifier (before simulation)
                // or because their answers do not partition the candidates at all.
                rejected_before_simulation: cf.rejected,
              }, null, 2)}</pre>;
            })() : <p className="debug-empty">暂无反事实问题价值（尚未产生 Agent 决策）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>FEEDBACK DEMO DEBUG</h2></div>
            {snapshot.reject_reason_selection ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              current_restaurant: snapshot.reject_reason_selection.current_restaurant,
              current_feedback: snapshot.feedback_effect?.current_feedback ?? null,
              updated_preferences: snapshot.feedback_effect?.updated_preferences ?? null,
              recent_categories: snapshot.feedback_effect?.recent_categories ?? [],
              detected_attributes: snapshot.reject_reason_selection.detected_attributes,
              already_asked: snapshot.reject_reason_selection.already_asked,
              recent_feedback: snapshot.reject_reason_selection.recent_feedback,
              remaining_supply: snapshot.reject_reason_selection.remaining_supply,
              question: {
                title: snapshot.reject_reason_selection.title,
                subtitle: snapshot.reject_reason_selection.subtitle,
              },
              generation_pipeline: {
                generated_feedback_options:
                  snapshot.reject_reason_selection.generation_debug.generated_options,
                removed_by_asked_dimensions:
                  snapshot.reject_reason_selection.generation_debug.removed_by_asked_dimensions,
                removed_by_supply_validation:
                  snapshot.reject_reason_selection.generation_debug.removed_by_supply_validation,
                options_after_filter:
                  snapshot.reject_reason_selection.generation_debug.options_after_filter,
                backfilled_options:
                  snapshot.reject_reason_selection.generation_debug.backfilled_options,
                final_options:
                  snapshot.reject_reason_selection.generation_debug.final_options,
              },
              candidate_feedback_dimensions:
                snapshot.reject_reason_selection.candidate_dimensions,
              generated_feedback_dimensions:
                snapshot.feedback_effect?.generated_feedback_dimensions
                ?? snapshot.reject_reason_selection.selected_options.map((option) =>
                  option.dimension),
              selected_feedback_options:
                snapshot.feedback_effect?.selected_feedback_options
                ?? snapshot.reject_reason_selection.selected_options,
              next_action: snapshot.feedback_effect?.next_action
                ?? snapshot.reject_reason_selection.next_action,
              previous_top3: snapshot.feedback_effect?.ranking_before ?? [],
              new_top3: snapshot.feedback_effect?.ranking_after ?? [],
              recommendation_change_reason:
                snapshot.feedback_effect?.recommendation_change_reason ?? null,
            }, null, 2)}</pre> : <p className="debug-empty">暂无动态反馈问题（尚未产生推荐）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><Gauge size={19} /><h2>RESTAURANT SEMANTIC PROFILE</h2></div>
            {snapshot.restaurant_semantic_profiles ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              occasion: snapshot.restaurant_semantic_profiles.occasion,
              // Top-N item-side understanding + how it moved ranking. Answers
              // "why 早点 got pushed down at dinner": its dinner occasion_fit is low,
              // producing a semantic_conflict_penalty and/or a failed semantic guard.
              items: snapshot.restaurant_semantic_profiles.items.map((item) => ({
                rank: item.rank,
                poi_id: item.poi_id,
                name: item.name,
                semantic_profile: {
                  occasion_fit: item.occasion_fit,
                  goal_fit: item.goal_fit,
                  party_fit: item.party_fit,
                  scene_fit: item.scene_fit,
                  semantic_tags: item.semantic_tags,
                  confidence: item.fit_confidence,
                },
                ranking: {
                  base_score: item.base_score,
                  semantic_fit_adjustment: item.semantic_fit_adjustment,
                  semantic_conflict_penalty: item.semantic_conflict_penalty,
                  final_score: item.final_score,
                },
                guard: {
                  semantic_guard_pass: item.semantic_guard_pass,
                  reject_reason: item.guard_reject_reason,
                },
              })),
            }, null, 2)}</pre> : <p className="debug-empty">暂无餐厅语义画像（尚未产生排序）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><Gauge size={19} /><h2>SUPPLY UNDERSTANDING</h2></div>
            {snapshot.supply_understanding || snapshot.food_supply_rail.length
              ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              phase: snapshot.supply_understanding?.phase ?? null,
              raw_recall_count: snapshot.supply_understanding?.raw_recall_count ?? null,
              final_usable_count: snapshot.supply_understanding?.final_usable_count ?? null,
              within_1km_count: snapshot.supply_understanding?.within_1km_count ?? null,
              top_clusters: snapshot.supply_understanding?.top_clusters ?? [],
              confirmed_at: snapshot.supply_understanding?.confirmed_at ?? null,
              location_name: snapshot.supply_understanding?.location_name ?? null,
              meal_period_label: snapshot.supply_understanding?.meal_period_label ?? null,
              expanded_range: snapshot.supply_understanding?.expanded_range ?? null,
              sparse: snapshot.supply_understanding?.sparse ?? null,
              food_supply_rail: snapshot.food_supply_rail,
            }, null, 2)}</pre>
              : <p className="debug-empty">暂无供给聚合（附近餐厅尚未加载）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>AGENT SUPPLY CONTEXT</h2></div>
            {snapshot.agent_supply_context ? <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              supply_summary_sent_to_llm: snapshot.agent_supply_context.supply_summary_sent_to_llm
                ? {
                  final_usable_count: snapshot.agent_supply_context.supply_summary_sent_to_llm.final_usable_count,
                  top_clusters: snapshot.agent_supply_context.supply_summary_sent_to_llm.top_cuisine_clusters,
                  high_quality_clusters: snapshot.agent_supply_context.supply_summary_sent_to_llm.high_quality_clusters,
                  cuisine_distribution: snapshot.agent_supply_context.supply_summary_sent_to_llm.cuisine_distribution,
                }
                : null,
              supply_sensitive_question: snapshot.agent_supply_context.supply_sensitive_question,
              expected_ranking_impact: snapshot.agent_supply_context.expected_ranking_impact,
            }, null, 2)}</pre> : <p className="debug-empty">暂无 Agent 供给上下文（尚未产生提问决策）。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><ShieldCheck size={19} /><h2>Final Guard</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify(snapshot.final_guard, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>Agent Trace</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify(agentMetrics(snapshot), null, 2)}</pre>
            {(snapshot.agent_trace ?? []).length ? <div className="agent-trace-list">
              {(snapshot.agent_trace ?? []).map((step) => <article className="agent-trace-step" key={step.step}>
                <header>
                  <strong>STEP {step.step}</strong>
                  <span>{step.decide.policy_source} · {step.decide.latency_ms}ms</span>
                </header>
                <div className="agent-trace-phase">
                  <b>OBSERVE</b>
                  <pre tabIndex={0}>{JSON.stringify({
                    intent: step.observe.decision_intent,
                    time_context: step.observe.time_context,
                    meal_context: step.observe.meal_context,
                    location: step.observe.location,
                    user_context: step.observe.user_context,
                    hard_constraints: step.observe.hard_constraints,
                    soft_preferences: step.observe.soft_preferences,
                    negative_preferences: step.observe.negative_preferences,
                    candidate_summary: step.observe.candidate_summary,
                    recall_state: step.observe.recall_state,
                    question_history: step.observe.question_history,
                    reject_history: step.observe.reject_history,
                  }, null, 2)}</pre>
                </div>
                <div className="agent-trace-phase">
                  <b>AI DECIDE</b>
                  <pre tabIndex={0}>{JSON.stringify(step.decide, null, 2)}</pre>
                </div>
                <div className="agent-trace-phase">
                  <b>GUARDRAIL</b>
                  <pre tabIndex={0}>{JSON.stringify(step.guardrail, null, 2)}</pre>
                </div>
                {step.execute && <div className="agent-trace-phase">
                  <b>EXECUTE</b>
                  <pre tabIndex={0}>{JSON.stringify(step.execute, null, 2)}</pre>
                </div>}
                {step.tool && <div className="agent-trace-phase">
                  <b>TOOL RESULT</b>
                  <pre tabIndex={0}>{JSON.stringify(step.tool, null, 2)}</pre>
                </div>}
                {step.user && <div className="agent-trace-phase">
                  <b>USER</b>
                  <pre tabIndex={0}>{JSON.stringify(step.user, null, 2)}</pre>
                </div>}
                {step.state_update && <div className="agent-trace-phase">
                  <b>STATE UPDATE</b>
                  <pre tabIndex={0}>{JSON.stringify(step.state_update, null, 2)}</pre>
                </div>}
                {step.result && <div className="agent-trace-phase">
                  <b>RESULT</b>
                  <pre tabIndex={0}>{JSON.stringify(step.result, null, 2)}</pre>
                </div>}
                <details className="debug-details">
                  <summary>完整压缩 AgentState</summary>
                  <pre className="debug-json" tabIndex={0}>{JSON.stringify(step.observe, null, 2)}</pre>
                </details>
              </article>)}
            </div> : <p className="debug-muted">尚未产生 V6 Agent Decision。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><MapPin size={19} /><h2>Location</h2></div>
            <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>State</th><th>Permission</th><th>Source</th><th>POI Data</th><th>Generation</th><th>Recall</th></tr></thead>
              <tbody><tr>
                <td>{snapshot.location_diagnostic.location_state}</td>
                <td>{snapshot.location_diagnostic.permission_state}</td>
                <td>{snapshot.location_diagnostic.location_source ?? "none"}</td>
                <td>{snapshot.location_diagnostic.poi_data_state}</td>
                <td>{snapshot.location_diagnostic.request_generation}</td>
                <td>{snapshot.location_diagnostic.recall_count}</td>
              </tr></tbody>
            </table></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify({
              raw_wgs84: snapshot.location_diagnostic.raw_wgs84,
              final_gcj02: snapshot.location_diagnostic.final_gcj02,
              coordinate_conversion: snapshot.location_diagnostic.coordinate_conversion,
              geolocation_error: snapshot.location_diagnostic.geolocation_error,
              cache_key: snapshot.location_diagnostic.recommendation_cache_key,
              cache_hit: snapshot.location_diagnostic.cache_hit,
              cache_age_ms: snapshot.location_diagnostic.cache_age_ms,
            }, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><Database size={19} /><h2>Recall Coverage</h2></div>
            {snapshot.recall ? <>
              <div className="table-wrap" tabIndex={0}><table>
                <thead><tr><th>Seeds</th><th>Raw</th><th>Dedup</th><th>Valid</th><th>Max</th><th>P90</th><th>0–1km</th><th>1–2km</th><th>2–3km</th><th>Sectors</th><th>Complete</th></tr></thead>
                <tbody><tr>
                  <td>{snapshot.recall.seed_count}</td><td>{snapshot.recall.raw_poi_count}</td><td>{snapshot.recall.dedup_count}</td><td>{snapshot.recall.valid_count}</td>
                  <td>{snapshot.recall.max_distance}m</td><td>{snapshot.recall.distance_p90}m</td>
                  <td>{snapshot.recall.ring_0_1_count}</td><td>{snapshot.recall.ring_1_2_count}</td><td>{snapshot.recall.ring_2_3_count}</td>
                  <td>{Math.round(snapshot.recall.sector_coverage * 100)}%</td><td>{String(snapshot.recall.complete)}</td>
                </tr></tbody>
              </table></div>
            </> : <p className="debug-muted">尚未产生 Recall。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><Database size={19} /><h2>Meal Fit</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify(snapshot.meal_fit_distribution, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><ShieldCheck size={19} /><h2>Venue Quality</h2></div>
            {snapshot.candidate_quality.funnel ? <>
              <div className="table-wrap" tabIndex={0}><table>
                <thead><tr><th>Eligible</th><th>Venue</th><th>Meal Fit</th><th>Hard</th><th>Quality</th><th>Final Usable</th><th>Rating Threshold</th><th>Supply</th></tr></thead>
                <tbody><tr>
                  <td>{snapshot.candidate_quality.funnel.restaurant_eligible_count}</td>
                  <td>{snapshot.candidate_quality.funnel.dining_venue_valid_count}</td>
                  <td>{snapshot.candidate_quality.funnel.meal_fit_valid_count}</td>
                  <td>{snapshot.candidate_quality.funnel.hard_constraint_valid_count}</td>
                  <td>{snapshot.candidate_quality.funnel.quality_valid_count}</td>
                  <td>{snapshot.candidate_quality.funnel.final_usable_candidate_count}</td>
                  <td>{snapshot.candidate_quality.funnel.quality_rating_threshold?.toFixed(1) ?? "not applied"}</td>
                  <td>{snapshot.candidate_quality.funnel.supply_quality}</td>
                </tr></tbody>
              </table></div>
              <div className="table-wrap venue-quality-table" tabIndex={0}><table>
                <thead><tr>
                  <th>POI Name</th><th>POI Type</th><th>Normalized Category</th><th>Eligible</th>
                  <th>Venue Type</th><th>Dining Destination</th><th>Confidence</th><th>Venue Evidence</th>
                  <th>Meal Type</th><th>Meal Fit Gate</th><th>Rating</th><th>Quality Gate</th>
                  <th>Quality Reason</th><th>Base Score</th><th>Distance Score</th><th>Final Score</th>
                  <th>Final Guard</th><th>Final Guard Reject Reason</th>
                </tr></thead>
                <tbody>{snapshot.candidate_quality.diagnostics.map((item) => <tr className={item.final_guard_pass ? "" : "is-rejected"} key={item.restaurant_id}>
                  <td>{item.poi_name}</td>
                  <td className="debug-wrap-cell">{item.poi_type}</td>
                  <td>{item.normalized_category}</td>
                  <td>{String(item.restaurant_eligibility_pass)}</td>
                  <td>{item.venue_type}</td>
                  <td>{String(item.is_dining_destination)}</td>
                  <td>{score(item.dining_destination_confidence)}</td>
                  <td className="debug-wrap-cell">{item.venue_evidence.join(" · ") || "none"}</td>
                  <td>{item.meal_type}</td>
                  <td>{String(item.meal_fit_gate)}</td>
                  <td>{item.rating?.toFixed(1) ?? "unknown"}</td>
                  <td>{String(item.quality_gate)}</td>
                  <td>{item.quality_gate_reason}</td>
                  <td>{optionalScore(item.base_score)}</td>
                  <td>{optionalScore(item.distance_score)}</td>
                  <td>{optionalScore(item.final_score)}</td>
                  <td>{String(item.final_guard_pass)}</td>
                  <td className="debug-wrap-cell">{item.final_guard_reject_reason.join(" · ") || "none"}</td>
                </tr>)}</tbody>
              </table></div>
              <details className="debug-details">
                <summary>完整 Venue Quality Diagnostics</summary>
                <pre className="debug-json" tabIndex={0}>{JSON.stringify(snapshot.candidate_quality.diagnostics, null, 2)}</pre>
              </details>
            </> : <p className="debug-muted">尚未运行 Venue Quality Pipeline。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>Reject State</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify(rejectMetrics(snapshot), null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>Pool Isolation</h2></div>
            <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>Pool</th><th>Initial/Districts</th><th>Current/Restaurants</th><th>Eligibility/Cached</th></tr></thead>
              <tbody>
                <tr><td>Recommendation Pool</td><td>{snapshot.recommendation_pool.initial_count}</td><td>{snapshot.recommendation_pool.current_count}</td><td>rejected {snapshot.recommendation_pool.eligibility_rejected}</td></tr>
                <tr><td>Map Display Pool</td><td>{snapshot.map_display_pool.district_count}</td><td>{snapshot.map_display_pool.restaurant_count}</td><td>cached districts {snapshot.map_display_pool.cached_district_count}</td></tr>
              </tbody>
            </table></div>
          </section>

          <section className="debug-section">
            <div className="section-heading"><Database size={19} /><h2>Understanding</h2></div>
            {snapshot.raw_free_text ? <>
              <p className="debug-raw-input">{snapshot.raw_free_text}</p>
              <pre className="debug-json" tabIndex={0}>{JSON.stringify(snapshot.understanding, null, 2)}</pre>
            </> : <p className="debug-muted">本轮未使用自由输入。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><Clock3 size={19} /><h2>Meal Occasion</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify(snapshot.meal_occasion, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><Database size={19} /><h2>Free Text Parse Raw</h2></div>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify(snapshot.free_text_parse, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><Gauge size={19} /><h2>V2 Policy State</h2></div>
            <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>Action</th><th>Dimension</th><th>下一问题</th><th>来源</th><th>Fallback</th></tr></thead>
              <tbody><tr>
                <td>{snapshot.latest_policy?.action ?? "none"}</td>
                <td>{snapshot.latest_policy?.dimension ?? "none"}</td>
                <td>{snapshot.latest_policy?.question ?? "none"}</td>
                <td>{snapshot.latest_policy?.policy_source ?? "none"}</td>
                <td>{snapshot.latest_policy?.fallback_reason ?? "none"}</td>
              </tr></tbody>
            </table></div>
          </section>

          <section className="debug-section">
            <div className="section-heading"><Database size={19} /><h2>User Context</h2></div>
            <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>Dimension</th><th>Value</th><th>Source</th><th>Confidence</th></tr></thead>
              <tbody>{Object.entries(snapshot.user_context.fields).map(([dimension, field]) => <tr key={dimension}>
                <td>{dimension}</td><td>{field.value === null ? "unknown" : JSON.stringify(field.value)}</td><td>{field.source ?? "none"}</td><td>{score(field.confidence)}</td>
              </tr>)}</tbody>
            </table></div>
          </section>

          <section className="debug-section">
            <div className="section-heading"><Gauge size={19} /><h2>Context Ranking Effects</h2></div>
            <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>Weight</th><th>Base</th><th>Delta</th><th>Final</th></tr></thead>
              <tbody>{(["rating", "distance", "price"] as const).map((weight) => <tr key={weight}>
                <td>{weight}</td><td>{score(snapshot.context_strategy.base_weights[weight])}</td><td>{score(snapshot.context_strategy.weight_delta[weight])}</td><td>{score(snapshot.context_strategy.final_weights[weight])}</td>
              </tr>)}</tbody>
            </table></div>
            <p className="debug-muted">Question budget: {snapshot.context_strategy.question_budget} · Decision cost sensitivity: {score(snapshot.context_strategy.decision_cost_sensitivity)} · Applied effects: {snapshot.context_strategy.applied_effects.length}</p>
            <pre className="debug-json" tabIndex={0}>{JSON.stringify(snapshot.context_strategy.applied_effects, null, 2)}</pre>
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>候选漏斗</h2></div>
            {snapshot.funnel.length ? (
              <div className="table-wrap" tabIndex={0}><table>
                <thead><tr><th>顺序</th><th>问题</th><th>回答</th><th>Before</th><th>After</th><th>Shrink</th></tr></thead>
                <tbody>{snapshot.funnel.map((step) => <tr key={step.order}>
                  <td>{step.order}</td><td>{step.question}</td><td>{step.answer}</td><td>{step.before}</td><td>{step.after}</td><td>{(step.shrink_rate * 100).toFixed(1)}%</td>
                </tr>)}</tbody>
              </table></div>
            ) : <p className="debug-muted">尚未回答问题。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><Gauge size={19} /><h2>QuestionScore</h2></div>
            <div className="debug-question-list">
              {snapshot.questions.map((entry) => (
                <article className="debug-question" key={entry.order}>
                  <div><span>第 {entry.order} 问 · {entry.policy_source ?? "interaction_v1"} · {entry.action}</span><strong>{selectedDimension(entry)} · {entry.selected?.interaction_type ?? "none"} · {score(entry.selected?.score ?? 0)}</strong></div>
                  {entry.selected && <p className="debug-muted">Question: {entry.selected.label} · Options: {entry.selected.options.map((option) => `${option.label}=${option.id}`).join(" | ")} · Latency: {entry.latency_ms ?? 0}ms</p>}
                  {(entry.model_reason || entry.fallback_reason) && <p className="debug-muted">{entry.model_reason ?? `Fallback：${entry.fallback_reason}`}</p>}
                  {entry.input_summary && <details className="debug-details"><summary>DeepSeek input summary</summary><pre className="debug-json" tabIndex={0}>{JSON.stringify(entry.input_summary, null, 2)}</pre></details>}
                  <div className="table-wrap" tabIndex={0}><table>
                    <thead><tr><th>问题</th><th>总分</th><th>IG</th><th>覆盖</th><th>选项惩罚</th><th>认知成本</th><th>已问惩罚</th></tr></thead>
                    <tbody>{entry.all_scores.map((question) => <tr className={question.type === selectedDimension(entry) ? "is-selected" : ""} key={question.type}>
                      <td>{question.type}</td><td>{score(question.score)}</td><td>{score(question.score_components.information_gain)}</td><td>{score(question.score_components.field_coverage)}</td><td>{score(question.score_components.option_count_penalty)}</td><td>{score(question.score_components.cognitive_cost)}</td><td>{score(question.score_components.asked_penalty)}</td>
                    </tr>)}</tbody>
                  </table></div>
                </article>
              ))}
            </div>
          </section>

          <section className="debug-section">
            <div className="section-heading"><GitBranch size={19} /><h2>Question History</h2></div>
            {snapshot.question_history.length ? <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>Order</th><th>Action</th><th>Dimension</th><th>Interaction</th><th>Question</th><th>Answer</th></tr></thead>
              <tbody>{snapshot.question_history.map((entry) => <tr key={entry.order}>
                <td>{entry.order}</td><td>{entry.action}</td><td>{entry.dimension ?? entry.type ?? "none"}</td><td>{entry.interaction_type ?? "none"}</td><td>{entry.label}</td><td>{entry.answer ?? "pending"}</td>
              </tr>)}</tbody>
            </table></div> : <p className="debug-muted">本轮没有提问。</p>}
          </section>

          <section className="debug-section">
            <div className="section-heading"><Database size={19} /><h2>Ranking Score</h2></div>
            {snapshot.ranking.length ? <div className="table-wrap" tabIndex={0}><table>
              <thead><tr><th>Rank</th><th>餐厅</th><th>Total</th><th>Context</th><th>Meal</th><th>Semantic</th><th>Constraint</th><th>Rating</th><th>Distance</th><th>Price</th><th>Confidence</th></tr></thead>
              <tbody>{snapshot.ranking.map((item) => <tr key={item.restaurant.id}>
                <td>{item.rank}</td><td>{item.restaurant.name}</td><td>{score(item.score.total)}</td><td>{score("context_adjustment" in item.score ? item.score.context_adjustment : 0)}</td><td>{score("meal_intent_adjustment" in item.score ? item.score.meal_intent_adjustment : 0)}</td><td>{score("semantic_adjustment" in item.score ? item.score.semantic_adjustment : 0)}</td><td>{score("constraint_adjustment" in item.score ? item.score.constraint_adjustment : 0)}</td><td>{score(item.score.rating)}</td><td>{score(item.score.distance)}</td><td>{score(item.score.price_match)}</td><td>{score(item.score.data_confidence)}</td>
              </tr>)}</tbody>
            </table></div> : <p className="debug-muted">StopPolicy 尚未产出推荐。</p>}
            <details className="debug-details">
              <summary>Base Top100 / Diversity Contributions</summary>
              <pre className="debug-json" tabIndex={0}>{JSON.stringify({
                base_top100: snapshot.base_ranking.map((item) => ({
                  id: item.restaurant.id,
                  name: item.restaurant.name,
                  category: item.restaurant.specific_category,
                  total: item.score.total,
                  semantic: item.score.semantic_adjustment,
                  rating: item.score.rating,
                  distance: item.score.distance,
                  price: item.score.price_match,
                })),
                diversity_rerank: snapshot.recommendation_session.contributions,
              }, null, 2)}</pre>
            </details>
          </section>
          <footer className="debug-footer">更新于 {new Date(snapshot.updated_at).toLocaleString("zh-CN")} · {snapshot.source}</footer>
        </>
      )}
    </main>
  );
}
