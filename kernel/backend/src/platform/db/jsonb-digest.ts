import { sql, type SQLWrapper } from "drizzle-orm";

/** PostgreSQL's own normal form of a `jsonb` value, hashed, so equal values have equal digests. */
export const jsonbDigest = (value: SQLWrapper) =>
	sql<string>`encode(sha256(convert_to((${value})::text, 'UTF8')), 'hex')`;
