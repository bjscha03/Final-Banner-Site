// Expansion latitude (Brandon's standing principle, Dec 24, 2026):
// expand intentionally on evidence. When a campaign, segment, or region is
// verifiably working — reply / positive / escalation / order metrics at or
// above the floors below — scale it, including geographic expansion state by
// state up to national, without waiting for a separate approval each time.
// Every expansion decision is logged (daniel_sales.expansion_log) with the
// metric that justified it and surfaces in the weekly scorecard. The inverse
// holds: what is not working gets rested or killed, not defended.

export const EXPANSION_FLOORS = Object.freeze({
  minSends: 40,          // no verdicts on thin samples
  replyRate: 0.03,       // replies / sends
  positiveRate: 0.01,    // positive replies / sends
  escalationRate: 0.005, // escalations to Brandon / sends
});

// metrics: { sends, replies, positive, escalations, orders }
// Returns { decision: 'scale' | 'hold' | 'rest', metric, value, floor } —
// the metric named is the one that justified the decision, for the log.
export function expansionDecision(metrics = {}) {
  const sends = Number(metrics.sends || 0);
  const rate = n => (sends > 0 ? Number(n || 0) / sends : 0);
  if (sends < EXPANSION_FLOORS.minSends)
    return { decision: 'hold', metric: 'sends', value: sends, floor: EXPANSION_FLOORS.minSends };
  const replyRate = rate(metrics.replies);
  const positiveRate = rate(metrics.positive);
  const escalationRate = rate(metrics.escalations);
  if (replyRate >= EXPANSION_FLOORS.replyRate &&
      (positiveRate >= EXPANSION_FLOORS.positiveRate || escalationRate >= EXPANSION_FLOORS.escalationRate)) {
    const metric = positiveRate >= EXPANSION_FLOORS.positiveRate ? 'positiveRate' : 'escalationRate';
    return { decision: 'scale', metric, value: metric === 'positiveRate' ? positiveRate : escalationRate, floor: EXPANSION_FLOORS[metric] };
  }
  if (replyRate < EXPANSION_FLOORS.replyRate / 2)
    return { decision: 'rest', metric: 'replyRate', value: replyRate, floor: EXPANSION_FLOORS.replyRate };
  return { decision: 'hold', metric: 'replyRate', value: replyRate, floor: EXPANSION_FLOORS.replyRate };
}
