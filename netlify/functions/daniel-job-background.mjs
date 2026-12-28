import { runIntroJob } from "../../server/daniel-agent/intro-jobs.mjs";
import { database } from "../../server/daniel-agent/db.mjs";
import { testCheckout } from "../../server/daniel-agent/gmail-test.mjs";
import { runWorker } from "../../server/daniel-agent/worker.mjs";
import { environment, allowedHost } from "../../server/daniel-agent/config.mjs";
import { secureEqual } from "../../server/daniel-agent/auth.mjs";
import { uuid } from "../../server/daniel-agent/validation.mjs";
export default async function (request, context) {
  const env = environment(context);
  if (
    !allowedHost(request, env) ||
    request.method !== "POST" ||
    !env.DANIEL_CRON_SECRET ||
    !secureEqual(
      request.headers.get("authorization"),
      "Bearer " + env.DANIEL_CRON_SECRET,
    )
  )
    return;
  const body = await request.json();
  if (body.action === "dashboard-intro") {
    await runIntroJob(database(env),env,uuid(body.runId));
    return;
  }
  if (body.action !== undefined) return;
  await runWorker(env, { runId: uuid(body.runId), gmailTest: body.gmailTest === true, discover: body.discover === true, sendReport: body.sendReport === true, testNow: body.testNow,
    promoSql: body.gmailTest === true ? testCheckout(env) : undefined });
}
export const config = {
  path: "/api/internal/daniel-agent/job",
  background: true,
};
