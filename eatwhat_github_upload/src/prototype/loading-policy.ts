export const MIN_LOADING_MS = 850;
export const LOADING_CYCLE_MS = 5_000;
/** Decision transitions stay visible briefly without becoming fake waiting. */
export const EXPLORE_STAGE_MS = 900;

export type LoadingPhase = "arriving" | "converging" | "ready" | "extended";

export function loadingPhase(elapsedMs: number): LoadingPhase {
  if (elapsedMs < 1_500) return "arriving";
  if (elapsedMs < 3_500) return "converging";
  if (elapsedMs <= LOADING_CYCLE_MS) return "ready";
  return "extended";
}

export function minimumLoadingDelay(elapsedMs: number, floorMs: number = MIN_LOADING_MS): number {
  return Math.max(0, floorMs - elapsedMs);
}

export async function waitForMinimumLoading(
  startedAt: number,
  now = () => performance.now(),
  floorMs: number = MIN_LOADING_MS,
): Promise<void> {
  const remaining = minimumLoadingDelay(now() - startedAt, floorMs);
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}
