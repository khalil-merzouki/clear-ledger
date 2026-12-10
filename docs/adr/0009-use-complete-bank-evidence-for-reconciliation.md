# Base reconciliation decisions on complete bank evidence

Evaluate eligibility and uniqueness after a complete bank sync batch so the order of the provider's pages cannot pick a winner. Compare exact timestamps when available and calendar dates for day-level bank evidence. Route contradictory or earlier evidence and payments against failed or rejected deposits to review. A late transfer can still qualify while a deposit remains open.

Report missing or pending funds as actionable after three merchant business days from creation or at the existing claim deadline for a pre-confirmed deposit, provided a successful sync covers the relevant period. Show inadequate bank coverage separately so an outage does not create missing-funds cases. Credible conflicting booked evidence is actionable as soon as it is detected.

A known reference with conflicting booked facts warrants review. A mistyped reference warrants immediate review when it identifies a single plausible deposit and the receiving account, currency, amount, and booking window corroborate it. Keep credits with a blank reference searchable and include them as possible evidence when a deposit reaches its deadline.
