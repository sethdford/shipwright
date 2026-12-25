/** Other agents have no session. They show the token that the operator set for them, or stay out. */
import { presentedToken, tokenMatches } from "./request-guard.js";

const AGENT_ROUTES: Readonly<Record<string, string>> = {
  "/a2a": "POST",
  "/.well-known/agent.json": "GET",
  "/.well-known/agent-card.json": "GET",
};

/** Whether the request is one that agents may make, with the token for agents. */
export function isAgentCall(
  req: Request,
  token = process.env.SHIPWRIGHT_A2A_ACCEPT_TOKEN?.trim() ?? "",
): boolean {
  const { pathname } = new URL(req.url);
  const known = Object.hasOwn(AGENT_ROUTES, pathname) && AGENT_ROUTES[pathname] === req.method;
  return known && tokenMatches(token, presentedToken(req));
}
