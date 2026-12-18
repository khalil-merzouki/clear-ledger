# Reserve paid AI cost in PostgreSQL before execution

Use one shared US$20 budget per UTC calendar month for all paid AI features. In one short PostgreSQL transaction, reserve a conservative upper bound for the execution cost and claim the applicable workspace quota and concurrency slot. PostgreSQL gives all workers the same admission decision, and a shared pool lets eligible features draw on available capacity as demand changes.

Apply the admission rules to paid reconciliation investigations and proof assessment first. Keep the per-exception investigation limits in [ADR 0011](0011-stage-reconciliation-investigations.md) as additional checks. Registered workspace daily quotas reset at midnight UTC. Demo resets and guest conversion preserve consumed allowances, and settlement applies to the month that funded the reservation.

Record provider-reported usage when available. If a timeout or interrupted execution leaves a call's usage uncertain, count the upper-bound cost for that call and release the amount reserved for unstarted calls. A call that may have reached the provider consumes the execution allowance and requires an explicit retry. This favors staying within the spending limit when provider usage is incomplete.
