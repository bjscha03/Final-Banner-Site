export const SCHOOLS_CAMPAIGN = 'schools-2027';
export function schoolCampaignAccount(account = {}) {
  return account.outreach_campaign === SCHOOLS_CAMPAIGN && String(account.segment || '').trim().toLowerCase() === 'education';
}
export function campaignAllowed(settings = {}, account = {}) {
  return settings.outreach_scope !== 'schools_only' || schoolCampaignAccount(account);
}
export function schoolIntroductionsEnabled(settings = {}) {
  return settings.outreach_scope === 'schools_only' && settings.schools_intro_enabled === true;
}
export async function contactCampaignAllowed(sql, contactId, settings) {
  if (settings.outreach_scope !== 'schools_only') return true;
  const [account] = await sql`SELECT a.segment,a.outreach_campaign FROM daniel_sales.accounts a JOIN daniel_sales.contacts c ON c.account_id=a.id WHERE c.id=${contactId}`;
  return campaignAllowed(settings, account);
}
