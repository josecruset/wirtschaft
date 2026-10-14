# Versioned migrations

No business-schema migrations exist in issue #3. `db/schema.sql` remains an unexecuted draft; review and Prisma integration belong to issue #4.

The runner creates only `_wirtschaft_migrations` bookkeeping. Reviewed files will use `0001_description.sql`, ascending order, immutable SHA-256 checksums, and no transaction control. A transaction-scoped advisory lock serializes runs; all pending SQL and bookkeeping commit atomically. Failure rolls back. Removed, altered or out-of-order applied migrations fail closed. SQL is trusted repository code, never API/formula input. There is no reset or automatic down migration; later migrations need an explicit compatibility/rollback plan.
