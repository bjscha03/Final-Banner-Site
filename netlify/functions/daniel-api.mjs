import { handler } from "../../server/daniel-agent/api.mjs";
import unsubscribe from "./daniel-unsubscribe.mjs";

// Netlify can route this public link through the API wildcard. Only the
// exact signed opt-out endpoint may use its own handler without a CRM session.
export default function danielApi(request, context) {
  if (new URL(request.url).pathname === "/api/daniel/unsubscribe") {
    return unsubscribe(request, context);
  }
  return handler(request, context);
}

export const config = {
  path: ["/daniel", "/daniel/", "/api/daniel/*"],
  rateLimit: {
    action: "rate_limit",
    aggregateBy: "ip",
    windowSize: 60,
    windowLimit: 180,
  },
};
