import { environment, mode } from "../../server/daniel-agent/config.mjs";
import { runWatchdog } from "../../server/daniel-agent/watchdog.mjs";
export default async function (_, context) {
  const env = environment(context);
  if (mode(env) !== "live") return;
  await runWatchdog(env);
}
export const config = { schedule: "*/30 * * * *" };
