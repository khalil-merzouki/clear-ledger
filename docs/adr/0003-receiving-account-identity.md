# Stable receiving account and routing rule identities

Superseded by [ADR 0005](0005-currency-based-receiving-accounts.md), which retains stable receiving account identities and changes destination selection.

An IBAN, BIC/SWIFT, and currency identify the receiving instructions managed by an admin. Earlier deposits must retain their original instructions. Replacing the details of an existing receiving account would make it harder to distinguish a bank-account change from a display-label correction.

Keep those bank fields fixed after registration. To change the receiving destination, the admin creates a replacement account and explicitly changes the default or creates a replacement rule. A rule keeps its original currency and target while its conditions, priority, and active status can change. Accounts and rules are deactivated rather than deleted.

This leaves the replacement decisions visible and attributable. When deposit creation is added, it will still need to store the instructions selected for each deposit.
