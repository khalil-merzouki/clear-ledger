# Start investigations with a deterministic evidence review

Schedule a read-only investigation for each actionable exception. The initial evidence review can produce a structured finding directly and calls a full agent with authorized tools when additional investigation could help. The operator can review and resolve the case independently of AI availability.

Automatic reconsideration follows material evidence changes. Treat repeated evidence as one version, allow one investigation in flight per exception, and give authorized operators a separate quota for explicit reruns. Keep the evidence version, trigger, and tool history with each investigation result.

Use the minimum merchant-scoped evidence for each case. Findings cite the evidence records and their versions and identify insufficient or contradictory evidence. Authorized deposit reviewers can read findings. Supervisors and admins can inspect detailed evidence and tool history and request reruns.

Start with three automatic full-agent runs and one operator-requested full-agent run per exception per rolling 24 hours, with a shared merchant cap of 50. Allow up to eight tool calls and 60 seconds per run. When the automatic budget is exhausted, retain the latest evidence for reconsideration when capacity returns.
