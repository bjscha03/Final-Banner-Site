import fs from "node:fs/promises";
import { database } from "./db.mjs";
export const MIGRATION_FILES = Object.freeze([
  "001_sales_agent.sql", "002_complete_agent.sql", "003_autonomous.sql",
  "004_reply_safety.sql", "005_team_offer.sql", "006_isolated_recovery.sql",
  "007_prospecting_only_ramp.sql", "008_schools_campaign.sql", "009_wave1_owner_review.sql",
  "010_demand_calendar.sql", "011_runtime_grants.sql", "012_schools_and_corporate.sql",
  "013_business_release.sql", "014_dispatch_every_day.sql",
]);
export function statements(source) {
  const out = [];
  let current = "",
    single = false,
    dollar = false,
    line = false;
  for (let i = 0; i < source.length; i++) {
    let c = source[i],
      next = source[i + 1];
    if (line) {
      if (c === "\n") line = false;
      current += c;
      continue;
    }
    if (!single && !dollar && c === "-" && next === "-") {
      line = true;
      current += c;
      continue;
    }
    if (!single && c === "$" && next === "$") {
      dollar = !dollar;
      current += "$$";
      i++;
      continue;
    }
    if (!dollar && c === "'") {
      if (single && next === "'") {
        current += "''";
        i++;
        continue;
      }
      single = !single;
    }
    if (c === ";" && !single && !dollar) {
      if (current.trim()) out.push(current);
      current = "";
    } else current += c;
  }
  if (current.trim()) out.push(current);
  return out;
}
export async function migrate(sql) {
  for (const f of MIGRATION_FILES) {
    const source = await fs.readFile(new URL("./migrations/" + f, import.meta.url), "utf8");
    await sql.transaction(statements(source).map((s) => sql(s)));
  }
}
if (process.argv[1]?.endsWith("/migrate.mjs")) {
  await migrate(database());
  console.log("Daniel migrations applied to dedicated database");
}
