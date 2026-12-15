# ClearLedger

ClearLedger is the merchant backoffice for reviewing bank-transfer deposits and resolving exceptions.

## Language

**Deposit**  
A merchant's request for a customer to pay an expected amount in a specified currency. It carries a transfer reference and receiving instructions.

**Replacement deposit**  
A separate deposit opened after an earlier deposit fails. The failed deposit retains its transfer reference, original payment instructions, and failure reason.

**Customer reference**  
An opaque merchant-assigned identifier that links a customer's deposits within that merchant. The merchant maintains the customer record.

**Deposit update**  
The newest event in a deposit's activity history, whether caused by a merchant user, the Merchant API, or automated processing.

**Deposit updater**  
The actor recorded for the newest deposit event, shown as a person's name or email, Merchant API, proof assessment bot, or System.

**Customer trust level**  
The merchant's assessment of a customer, supplied for a specific deposit and recorded for proof policy.

**Payment proof**  
Customer-submitted evidence about a transfer, such as a receipt. _Avoid_ bank receipt.

**Pre-confirmation**  
Provisional acceptance following eligible proof review, before bank reconciliation.

**Deposit approval**\
The merchant's decision to accept a deposit. Approval can follow verified bank evidence or an authorized operator decision.

**Bank receipt**  
A record of an incoming bank transfer used as reconciliation evidence. Simulated receipts represent synthetic transfers.

**Imported bank transaction**\
A transaction reported by a bank for a receiving account, which may have no known deposit. It can provide evidence of an incoming transfer or a reversal.

**Unmatched bank transaction**\
An imported credit with no active reconciliation allocation and no recorded disposition. It can remain available for review without an open exception.

**Bank coverage**\
The period for which a completed bank sync supplies transaction evidence for a receiving account.

**Reconciliation**  
The process of establishing which incoming transfer funded a deposit. The reconciliation outcome is recorded independently of deposit approval.

**Reconciliation allocation**\
The link assigning a booked incoming transfer to a deposit. Each deposit and each bank transaction can have at most one active allocation.

**Awaiting funds**\
A reconciliation status for a deposit within its payment window whose receiving account has sufficient bank coverage and whose available evidence shows no actionable discrepancy.

**Evidence unavailable**\
A reconciliation status for a deposit whose bank feed lacks the coverage needed to determine whether funds arrived.

**Actionable reconciliation exception**\
A reconciliation case requiring investigation because the available bank evidence raises a discrepancy, or because sufficiently current bank evidence shows no eligible booked credit when the payment window ends.

**Reconciliation reversal**\
An authorized operator's decision to end an active allocation and record the reason. A bank reversal concerns the underlying transfer and can trigger review of the allocation.

**Late-payment disposition**\
The operator's recorded decision about a credit received against a failed or rejected deposit, such as a refund handled outside ClearLedger.

**Reconciliation investigation**\
A review of the evidence for an actionable reconciliation exception. It records findings and recommends a next action for operator review.

**Claim**  
A recovery case for a pre-confirmed deposit still unreconciled after the claim window. The deposit has the `to-claim` status.

**Receiving account**  
The merchant bank account designated to receive deposits in a particular currency. A merchant can have one current receiving account per currency. _Avoid_ user account.

**Plaid Sandbox account**\
A synthetic bank account held in a Plaid Sandbox Item. It can represent a ClearLedger receiving account for reconciliation tests when the two accounts have matching identities.

**Deposit currency**\
The currency in which a customer is asked to pay the deposit's expected amount.

**Receiving account currency**\
The currency associated with a receiving account. It can differ from the deposit currency when the EUR fallback account is used.

**EUR fallback account**\
The merchant's current EUR receiving account, used for supported deposit currencies with no current receiving account of their own.

**Merchant**  
A business that uses ClearLedger to manage its own deposits, team, and receiving accounts. Its records and permissions form one tenant boundary.

**Merchant user**  
A person invited to one merchant with one role. A merchant user can be pending, active, or disabled. _Avoid_ customer.

**Activation invitation**  
A time-limited invitation to a pending merchant user to set their initial password and activate their account. A replacement invitation supersedes the previous invitation.

**Active administrator**  
An active merchant user with the admin role. Each provisioned merchant must retain at least one active administrator once its first administrator activates.

**Fresh verification**  
Proof that the signed-in user approved one specific sensitive operation. It expires and is single-use. _Avoid_ sign-in code when referring to verification of a sensitive operation.

### AI usage governance

**Paid AI execution**\
A run of a ClearLedger feature that can incur a charge from an AI provider. Usage is attributed to the responsible workspace and feature.

**Global AI budget**\
The shared US$20 monthly spending limit for paid AI executions across ClearLedger.

**AI cost reservation**\
An amount set aside from the global AI budget to cover the estimated cost of an admitted AI execution.

**Workspace AI quota**\
The usage allowance that applies to a guest or registered workspace. The global AI budget takes precedence over that allowance.

**Platform administrator**\
An operator with authority to manage AI quotas and monitor AI usage across ClearLedger workspaces.
