import { normalizeEmail } from './operations.mjs';

export function officialHost(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port)
      return u.hostname.replace(/^www\./, '');
  } catch { /* Not a usable official HTTPS website. */ }
  return null;
}

// This only authorizes looking for proof. An address must also be published
// on the official site and independently qualified for business inquiries.
export function businessInbox(value, website, { allowSchedule = false } = {}) {
  const email = normalizeEmail(value);
  if (!email) return null;
  if (allowSchedule && email.startsWith('schedule@'))
    return email.slice('schedule@'.length) === officialHost(website) ? email : null;
  return /^(info|hello|contact|marketing|operations|office|corporate|admin|general|sales|main|enquiries|inquiries|business|team)[a-z0-9._+-]*@/.test(email)
    ? email : null;
}

// Compare complete address tokens, never substrings or inferred variants.
export function inboxPublished(text, email) {
  const value = String(text || '').toLowerCase();
  const target = normalizeEmail(email);
  if (!target) return false;
  for (let pos = value.indexOf(target); pos >= 0; pos = value.indexOf(target, pos + 1)) {
    const end = pos + target.length;
    const longerLocalPart = /[a-z0-9!#$%&*+/=?^_{|}~.@-]/.test(value[pos - 1] || '');
    const longerDomain = /[a-z0-9_@-]/.test(value[end] || '') ||
      (value[end] === '.' && /[a-z0-9_*-]/.test(value[end + 1] || ''));
    if (!longerLocalPart && !longerDomain) return true;
  }
  return false;
}

export function mailtoText(_tag, value) {
  // Only the literal primary recipient is evidence. Ignore subject, cc and
  // body fields and reject ambiguous links with more than one recipient.
  try {
    const address = decodeURIComponent(value).replace(/&#(?:64|x40);|&commat;/gi,'@').trim();
    return /[\s,;?&#]/.test(address) || !normalizeEmail(address) ? ' ' : ' ' + address + ' ';
  } catch { return ' '; }
}
