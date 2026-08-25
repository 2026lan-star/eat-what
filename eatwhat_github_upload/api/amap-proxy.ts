import type { IncomingMessage, ServerResponse } from "node:http";
import { handlePrototypeRequest } from "../server/prototype-api.ts";

export const config = {
  maxDuration: 15,
};

export default async function handler(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const base = `http://${request.headers.host ?? "localhost"}`;
  const incoming = new URL(request.url ?? "/", base);
  const rawPath = incoming.searchParams.get("amap_path") ?? "";
  incoming.searchParams.delete("amap_path");
  const cleanPath = rawPath.replace(/^\/+/, "");
  request.url = `/_AMapService/${cleanPath}${incoming.search}`;
  await handlePrototypeRequest(request, response);
}
