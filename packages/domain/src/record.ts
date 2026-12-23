/**
 * Whether a value is a non-null object other than an array, read as a string-keyed record. Any
 * such object passes, including a Date and one made with Object.create(null).
 *
 * Internal to this package: index.ts does not re-export it.
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
