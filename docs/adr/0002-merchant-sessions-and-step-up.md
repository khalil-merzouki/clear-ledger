# Merchant sessions and fresh verification

ClearLedger accounts belong to one merchant and use a globally unique work email. Team administrators can manage their own merchant's users. Sensitive changes require the signed-in user to verify their identity again.

The NestJS API stores opaque sessions and one-time challenges in PostgreSQL. For sensitive operations, passkey or email verification creates a single-use grant scoped to the requested operation, its target, and the current session. The API checks permissions again and consumes the grant in the same transaction as the change. Merchant-level locking protects the last active administrator during concurrent role and status changes.

Password sign-in requires a six-digit email code. Passkey sign-in starts with the work email and requires user verification. Password recovery clears all sessions and passkeys. A signed-in password change rotates the current session, revokes other sessions, and preserves passkeys.
