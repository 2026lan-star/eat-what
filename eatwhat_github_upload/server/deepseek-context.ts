import {
  buildIntentUnderstanding,
  mergeParsedContextValues,
  normalizeUnderstandingResult,
  parseContextLocally,
  parsedValuesToPatches,
  validateParsedContextValues,
  type FreeTextParseRequest,
  type FreeTextParseResponse,
} from "../src/prototype/free-text.ts";
import { isUserContext } from "../src/prototype/user-context.ts";
import {
  USER_INTENT_PARSER_SYSTEM_PROMPT,
  userIntentParserPrompt,
} from "./prompts/user-intent-parser.ts";

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const DEFAULT_MODEL = "deepseek-v4-flash";
const TIMEOUT_MS = 5_000;

type DeepSeekBody = {
  choices?: Array<{
    finish_reason?: string;
    message?: { content?: string | null };
  }>;
};

type ModelParse = {
  patches?: unknown;
  context?: unknown;
  hard_constraints?: unknown;
  soft_preferences?: unknown;
  negative_preferences?: unknown;
  unsupported_preferences?: unknown;
  evidence?: unknown;
  reason?: string;
};

function modelNormalizationWarnings(parsed: ModelParse): string[] {
  return [
    "context",
    "hard_constraints",
    "soft_preferences",
    "negative_preferences",
    "unsupported_preferences",
    "evidence",
  ].flatMap((field) => {
    const value = parsed[field as keyof ModelParse];
    const valid = field === "context"
      ? Boolean(value && typeof value === "object" && !Array.isArray(value))
      : Array.isArray(value);
    return valid ? [] : [`deepseek_${field}_missing_or_invalid`];
  });
}

function fallback(input: FreeTextParseRequest, reason: string, startedAt: number): FreeTextParseResponse {
  const values = parseContextLocally(input.text);
  const understanding = buildIntentUnderstanding(input.text, values);
  return normalizeUnderstandingResult({
    patches: parsedValuesToPatches(values, input.current_time),
    understanding,
    policy_source: "fallback_local",
    fallback_reason: reason,
    latency_ms: Date.now() - startedAt,
    raw_text_length: input.text.length,
    local_parse: values,
    deepseek_parse: [],
    merged_parse: values,
    parse_conflicts: [],
    deepseek_raw_response: null,
    deepseek_normalized: [],
    merged_understanding: understanding,
    normalize_warnings: [],
    parse_error: reason,
    ui_fallback_used: false,
  }, {
    text: input.text,
    current_time: input.current_time,
    parse_error: reason,
    ui_fallback_used: false,
  });
}

export async function parseFreeTextContext(input: FreeTextParseRequest): Promise<FreeTextParseResponse> {
  const startedAt = Date.now();
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) return fallback(input, "deepseek_not_configured", startedAt);
  const model = process.env.DEEPSEEK_MODEL ?? DEFAULT_MODEL;

  try {
    const response = await fetch(DEEPSEEK_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content: USER_INTENT_PARSER_SYSTEM_PROMPT,
          },
          { role: "user", content: userIntentParserPrompt(input) },
        ],
        response_format: { type: "json_object" },
        thinking: { type: "disabled" },
        temperature: 0,
        max_tokens: 700,
        stream: false,
      }),
    });
    if (!response.ok) return fallback(input, `deepseek_http_${response.status}`, startedAt);
    const body = await response.json() as DeepSeekBody;
    const choice = body.choices?.[0];
    if (choice?.finish_reason === "length") return fallback(input, "deepseek_truncated", startedAt);
    const content = choice?.message?.content?.trim();
    if (!content) return fallback(input, "deepseek_empty_content", startedAt);
    let parsed: ModelParse;
    try {
      parsed = JSON.parse(content) as ModelParse;
    } catch {
      return fallback(input, "deepseek_invalid_json", startedAt);
    }
    const values = validateParsedContextValues(parsed.patches);
    const normalizeWarnings = modelNormalizationWarnings(parsed);
    if (!values) return fallback(input, "deepseek_schema_invalid", startedAt);
    const initialUnderstanding = buildIntentUnderstanding(input.text, values);
    const hasNegativeCuisine = initialUnderstanding.negative_preferences.some((signal) =>
      signal.dimension === "cuisine_preference");
    const deepseekValues = values.filter((value) =>
      !(hasNegativeCuisine && value.dimension === "cuisine_preference"));
    const localValues = parseContextLocally(input.text);
    const merged = mergeParsedContextValues({
      local: localValues,
      deepseek: deepseekValues,
    });
    const understanding = buildIntentUnderstanding(input.text, merged.values);
    return normalizeUnderstandingResult({
      patches: parsedValuesToPatches(merged.values, input.current_time),
      understanding,
      policy_source: "deepseek",
      reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 160) : undefined,
      latency_ms: Date.now() - startedAt,
      raw_text_length: input.text.length,
      local_parse: localValues,
      deepseek_parse: deepseekValues,
      merged_parse: merged.values,
      parse_conflicts: merged.conflicts,
      deepseek_raw_response: process.env.NODE_ENV === "production"
        ? null
        : content,
      deepseek_normalized: deepseekValues,
      merged_understanding: understanding,
      normalize_warnings: normalizeWarnings,
      parse_error: null,
      ui_fallback_used: false,
    }, {
      text: input.text,
      current_time: input.current_time,
    });
  } catch (error) {
    const reason = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
      ? "deepseek_timeout"
      : "deepseek_request_failed";
    return fallback(input, reason, startedAt);
  }
}

export function isFreeTextParseRequest(value: unknown): value is FreeTextParseRequest {
  if (!value || typeof value !== "object") return false;
  const input = value as Partial<FreeTextParseRequest>;
  return typeof input.text === "string"
    && input.text.trim().length >= 2
    && input.text.length <= 500
    && typeof input.current_time === "string"
    && !Number.isNaN(Date.parse(input.current_time))
    && typeof input.timezone === "string"
    && input.timezone.length <= 80
    && isUserContext(input.user_context);
}
