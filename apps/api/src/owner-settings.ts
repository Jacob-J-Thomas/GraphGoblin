/**
 * A stored owner setting that the current contract refuses. A value saved before the key was
 * validated (or edited by hand) must never surface as a server error: requests that need it get a
 * 422 naming the key and how to repair it, and validation reports it as an issue, so the owner can
 * fix or remove the setting through the API without touching the store.
 */
export class OwnerSettingsInvalidError extends Error {
  readonly code = 'SETTINGS_INVALID';
  constructor(
    readonly key: string,
    detail: string,
  ) {
    super(
      `Settings key "${key}" does not hold a valid value (${detail}). Save a valid value with PUT /settings, or remove it with DELETE /settings/${key} to use the defaults.`,
    );
    this.name = 'OwnerSettingsInvalidError';
  }
}

/** The first schema problem, as `path: message`, bounded for a problem detail. */
export function firstIssue(issues: readonly { path: PropertyKey[]; message: string }[]): string {
  const issue = issues[0];
  if (!issue) return 'invalid value';
  const path = issue.path.map(String).join('.');
  return (path ? `${path}: ` : '') + issue.message.slice(0, 200);
}
