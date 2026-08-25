export type AnalyticsPayload = Record<string, unknown> & {
  session_click_count: number;
};

const EVENT_STORAGE_KEY = "today-eat-events-v2";

export function createAnalytics(sessionId: string) {
  return function track(event: string, payload: AnalyticsPayload): void {
    const record = {
      event,
      session_id: sessionId,
      occurred_at: new Date().toISOString(),
      ...payload,
    };
    try {
      const previous = JSON.parse(localStorage.getItem(EVENT_STORAGE_KEY) ?? "[]") as unknown[];
      localStorage.setItem(EVENT_STORAGE_KEY, JSON.stringify([...previous.slice(-199), record]));
    } catch {
      // Storage may be unavailable in private mode; server delivery still proceeds.
    }
    void fetch("/api/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(record),
      keepalive: true,
    }).catch(() => undefined);
  };
}
