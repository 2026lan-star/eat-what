import type { IncomingMessage, ServerResponse } from "node:http";
import { handlePrototypeRequest } from "../server/prototype-api.ts";

export const config = {
  maxDuration: 30,
};

export default async function handler(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  await handlePrototypeRequest(request, response);
}
