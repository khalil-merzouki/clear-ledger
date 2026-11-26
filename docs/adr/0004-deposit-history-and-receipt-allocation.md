# Preserve deposit and receipt history

A merchant needs to see when a customer made several payment attempts. A late transfer can still arrive against an earlier reference. Rewriting a failed deposit would obscure those facts even if newer instructions were correct.

Create a new deposit for a replacement. Keep the failed deposit, its reason, its transfer reference, and its original bank instructions. Reuse the merchant order and customer references through an explicit link. A late receipt against a closed deposit stays in reconciliation review.

Use PostgreSQL to decide state and receipt allocation in short transactions. Unique constraints prevent a duplicate merchant request, replacement, or receipt allocation. Proof scanning, assessment, and receipt matching use BullMQ. Workers recheck the latest state when they commit decisions. SSE only tells clients when to refresh.
