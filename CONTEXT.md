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

**Bank receipt**  
A record of an incoming bank transfer used for reconciliation. The MVP uses simulated receipts.

**Reconciliation**  
The process of matching a bank receipt to a deposit using its reference, receiving account, amount, and currency.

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
