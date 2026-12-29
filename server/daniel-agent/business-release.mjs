import { COMBINED_SCOPE } from './schools-policy.mjs';
import { DRAFT_CONTRACT, contentHash } from './recovery-policy.mjs';

// NULL preserves normal operation. An installed but empty roster closes the
// lane. Re-read contact and intro identity before spending any drafting budget.
export async function releaseMembers(sql, settings) {
  if (settings.business_release == null) return null;
  if (settings.outreach_scope !== COMBINED_SCOPE || settings.required_draft_contract !== DRAFT_CONTRACT) return [];
  return sql`SELECT c.id, lower(c.email) AS email, m.id AS intro_id, m.status, m.thread_key,
      entry->>'content_hash' AS content_hash
    FROM jsonb_each(${JSON.stringify(settings.business_release)}::jsonb) AS r(key,entry)
    JOIN daniel_sales.contacts c ON c.id::text=r.key
    JOIN daniel_sales.accounts a ON c.account_id=a.id
    JOIN daniel_sales.messages m ON m.contact_id=c.id AND m.id::text=entry->>'intro_id'
    JOIN daniel_sales.opportunities o ON o.id=m.opportunity_id AND o.account_id=a.id
    WHERE a.id::text=entry->>'account_id' AND lower(c.email)=entry->>'email'
      AND a.outreach_campaign='business-2027'
      AND daniel_sales.campaign_eligible('schools_and_corporate',a.outreach_campaign,a.segment)
      AND m.kind='intro' AND m.direction='outbound'
      AND m.ai_metadata->>'generation_contract'=${DRAFT_CONTRACT}
      AND m.ai_metadata#>'{research_review,approved}'='true'::jsonb
      AND m.ai_metadata#>>'{research_review,content_hash}'=entry->>'content_hash'
      AND encode(sha256(convert_to(m.subject || chr(10) || m.body,'UTF8')),'hex')=entry->>'content_hash'
      AND o.stage NOT IN ('won','lost','do_not_contact','replied')
      AND NOT EXISTS (SELECT 1 FROM daniel_sales.contacts peer WHERE peer.account_id=a.id
        AND (peer.replied_at IS NOT NULL OR peer.suppressed_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM daniel_sales.suppressions x WHERE x.email=lower(peer.email))
          OR EXISTS (SELECT 1 FROM daniel_sales.messages inbound
                     WHERE inbound.contact_id=peer.id AND inbound.direction='inbound')))`;
}

export function releasedMessage(members, message, recipient) {
  if (members === null) return true;
  const member = members.find(row => row.id === message.contact_id);
  if (!member || (recipient !== undefined && member.email !== recipient.toLowerCase())) return false;
  if (message.kind === 'intro')
    return member.intro_id === message.id && member.content_hash === contentHash(message);
  return message.kind === 'followup' && member.status === 'sent' &&
    !!member.thread_key && member.thread_key === message.thread_key;
}
