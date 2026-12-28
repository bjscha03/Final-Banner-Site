export const SCHOOLS_CAMPAIGN = 'schools-2027';
export const BUSINESS_CAMPAIGN = 'business-2027';
export const COMBINED_SCOPE = 'schools_and_corporate';
export const BUSINESS_SEGMENTS = Object.freeze([
  'restaurant franchisee', 'retail chain', 'property management',
  'contractor', 'event organization', 'corporate team',
]);
export const reviewedScopes = Object.freeze(['schools_only', COMBINED_SCOPE]);
export function schoolCampaignAccount(account = {}) {
  return account.outreach_campaign === SCHOOLS_CAMPAIGN && String(account.segment || '').trim().toLowerCase() === 'education';
}
export function businessCampaignAccount(account = {}) {
  return account.outreach_campaign === BUSINESS_CAMPAIGN &&
    BUSINESS_SEGMENTS.includes(String(account.segment || '').trim().toLowerCase());
}
export function campaignAllowed(settings = {}, account = {}) {
  const scope = settings.outreach_scope;
  if (scope === 'all' || scope === undefined) return true;
  if (!reviewedScopes.includes(scope)) return false;
  return schoolCampaignAccount(account) || (scope === COMBINED_SCOPE && businessCampaignAccount(account));
}
export function schoolIntroductionsEnabled(settings = {}) {
  return reviewedScopes.includes(settings.outreach_scope) && settings.schools_intro_enabled === true;
}
// In combined mode the school-specific switch must never activate business outreach.
export function introEnabledForAccount(settings, account) {
  return campaignAllowed(settings,account) && (settings.auto_prospect === true ||
    (schoolIntroductionsEnabled(settings) && schoolCampaignAccount(account)));
}
export async function contactCampaign(sql, contactId, settings) {
  if (settings.outreach_scope === undefined || settings.outreach_scope === 'all') return {};
  const [account] = await sql`SELECT a.segment,a.outreach_campaign FROM daniel_sales.accounts a JOIN daniel_sales.contacts c ON c.account_id=a.id WHERE c.id=${contactId}`;
  return account || {};
}
export async function contactCampaignAllowed(sql, contactId, settings) {
  return campaignAllowed(settings, await contactCampaign(sql,contactId,settings));
}
