import { environment, allowedHost } from "../../server/daniel-agent/config.mjs";
import { database } from "../../server/daniel-agent/db.mjs";
import { normalizeAddress, verifyUnsubscribeToken } from "../../server/daniel-agent/unsubscribe.mjs";
import { suppress } from "../../server/daniel-agent/store.mjs";

// Public one-click unsubscribe endpoint. GET renders a confirmation page
// (link scanners and preview fetches must never suppress anyone); POST —
// including the RFC 8058 one-click POST from mail clients — suppresses the
// address immediately and permanently via the shared suppression path.
function page(title, inner, status = 200) {
  return new Response(
    '<!doctype html><html><head><meta charset="utf-8"><title>' + title + ' — Banners On The Fly</title></head>' +
    '<body style="font-family:Arial,sans-serif;color:#172d63;max-width:560px;margin:48px auto;padding:0 20px">' +
    '<h1 style="font-size:22px">' + title + '</h1>' + inner +
    '<p style="font-size:12px;color:#64748b;margin-top:32px">Banners On The Fly · PO Box 368, Crestwood, KY 40014</p></body></html>',
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } },
  );
}
export default async function (request, context) {
  const env = environment(context);
  if (!allowedHost(request, env))
    return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const email = normalizeAddress(url.searchParams.get("e") || "");
  const token = url.searchParams.get("t") || "";
  if (!email || !verifyUnsubscribeToken(email, token, env))
    return page("This unsubscribe link is not valid", "<p>We could not verify this link. To stop outreach, reply to any of our emails with the word unsubscribe and we will remove you immediately.</p>", 400);
  if (request.method === "GET")
    return page("Unsubscribe from Banners On The Fly outreach",
      "<p>Confirm that <strong>" + email.replace(/</g, "&lt;") + "</strong> should stop receiving outreach emails from Banners On The Fly. This is permanent and applies to every campaign.</p>" +
      '<form method="POST" action="' + url.pathname + '?e=' + encodeURIComponent(email) + '&amp;t=' + encodeURIComponent(token) + '"><button type="submit" style="background:#172d63;color:#fff;border:0;padding:12px 20px;font-size:15px;cursor:pointer">Unsubscribe me</button></form>');
  if (request.method === "POST") {
    try {
      await suppress(database(env), email, "Unsubscribed via one-click unsubscribe link", "unsubscribe-link");
    } catch {
      return page("Something went wrong", "<p>We could not process that just now. Reply to any of our emails with the word unsubscribe and we will remove you immediately.</p>", 500);
    }
    return page("You are unsubscribed", "<p><strong>" + email.replace(/</g, "&lt;") + "</strong> has been removed from all Banners On The Fly outreach, permanently. Any queued follow-ups to this address have been cancelled. We're sorry to have bothered you.</p>");
  }
  return new Response("Method not allowed", { status: 405 });
}
export const config = { path: "/api/daniel/unsubscribe" };
