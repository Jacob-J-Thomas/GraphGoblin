import type { HarnessPreflight, HarnessReadinessState } from '@graphgoblin/contracts';
import { withoutDiagnosticLogRecords } from './diagnostic-log.js';

/** The no-turn readiness check does not establish loaded plugin/tool health. */
export const CODEX_PLUGIN_OBSERVABILITY_NOTICE =
  'Loaded plugin tools are not verified by this check. Inspect codex plugin list --json and codex mcp list --json in the worker directory; neither proves every enabled plugin loaded. Verify the expected tool in the worker before relying on it.';

/**
 * Classify bounded CLI diagnostics ephemerally; never return executable output to a client. A
 * diagnostic log record, such as an MCP server transport's sign-in failure, is not evidence.
 */
export function cliFailureState(output: string): HarnessReadinessState {
  const text = withoutDiagnosticLogRecords(output);
  // Version components and arbitrary numbers are not HTTP status evidence.
  const match =
    /\bHTTP(?:\/[\d.]+)?\s+([45]\d\d)\b|\bstatus(?:_code)?["']?\s*[:=]\s*([45]\d\d)\b|\bAPI Error:\s*([45]\d\d)\b/i.exec(
      text,
    );
  const status = Number(match?.[1] ?? match?.[2] ?? match?.[3]);
  if (
    /unknown (option|argument)|unexpected argument|unrecognized (option|argument)|unsupported (option|flag)/i.test(
      text,
    )
  )
    return 'cli-incompatible';
  // A returned HTTP/API status is stronger evidence than incidental diagnostic wording.
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'quota';
  if (status >= 500 && status <= 599) return 'transport';
  // Connection evidence takes precedence over auth words in server/refresh diagnostics.
  if (
    /\beconn\w*\b|\benotfound\b|\betimedout\b|\beai_again\b|network|failed to connect|connection failed|stream disconnected|overloaded|temporarily unavailable/i.test(
      text,
    )
  )
    return 'transport';
  if (/quota|usage[_ ]limit|rate[_ ]limit|too many requests/i.test(text)) return 'quota';
  if (
    /not logged in|unauthori[sz]ed|authentication|authenticat|login required|token (has )?expired|invalid api key|please run \/login/i.test(
      text,
    )
  )
    return 'auth';
  return 'unknown';
}

/** The product name in user-facing text: `Claude`, `Codex`, otherwise the capitalised id. */
export function harnessDisplayName(harness: string): string {
  if (harness === 'claude') return 'Claude';
  if (harness === 'codex') return 'Codex';
  return harness.charAt(0).toUpperCase() + harness.slice(1);
}

/** One sentence saying what the no-turn check found, used when no more specific detail is known. */
export function readinessDetail(harness: string, state: HarnessReadinessState): string {
  const name = harnessDisplayName(harness);
  if (harness === 'ollama') {
    if (state === 'ready')
      return 'Ollama service metadata probe passed; model execution and memory requirements are not tested.';
    if (state === 'auth') return 'Ollama service rejected access.';
    if (state === 'quota') return 'Ollama service usage limit reached.';
    if (state === 'transport') return 'Ollama service is unavailable.';
    return 'Ollama service readiness could not be confirmed.';
  }
  switch (state) {
    case 'ready':
      return `${name} CLI version, required options and sign-in passed; account model access is not tested.`;
    case 'cli-missing':
      return `${name} CLI was not found.`;
    case 'cli-incompatible':
      return `${name} CLI lacks a required capability.`;
    case 'auth':
      return `${name} sign-in is missing or invalid.`;
    case 'quota':
      return `${name} account usage limit reached.`;
    case 'transport':
      return `${name} reported a connection or provider service error.`;
    case 'unknown':
      return `${name} readiness could not be confirmed.`;
  }
}

/** The one next step for a failed state; each ends with retrying preflight, the check that clears it. */
export function readinessAction(
  harness: string,
  state: Exclude<HarnessReadinessState, 'ready'>,
): string {
  const name = harnessDisplayName(harness);
  if (harness === 'ollama') {
    if (state === 'auth')
      return 'Configure service access outside GraphGoblin, then retry preflight.';
    if (state === 'quota')
      return 'Wait for the service usage limit to reset, then retry preflight.';
    return 'Check the Ollama connection URL and service, then retry preflight.';
  }
  switch (state) {
    case 'cli-missing':
      return `Install the ${name} CLI or set ${harness === 'claude' || harness === 'codex' ? `GG_${harness.toUpperCase()}_BINARY` : 'its binary path'}, then retry preflight.`;
    case 'cli-incompatible':
      return `Update the ${name} CLI, then retry preflight.`;
    case 'auth':
      return `Run ${harness === 'claude' ? 'claude auth login' : harness === 'codex' ? 'codex login' : `the ${name} login command`}, then retry preflight.`;
    case 'quota':
      return 'Wait for the usage limit to reset, then retry preflight.';
    case 'transport':
      return "Check the network connection and the provider's service status, then retry preflight.";
    case 'unknown':
      return `Check that the ${name} CLI starts and responds, then retry preflight.`;
  }
}

/** Problem text: one detail sentence (the given one, or the state's) and one action, never repeated. */
export function readinessMessage(
  harness: string,
  state: HarnessReadinessState,
  detail = readinessDetail(harness, state),
): string {
  return state === 'ready' ? detail : `${detail} ${readinessAction(harness, state)}`;
}

export function readinessFailure(
  harness: string,
  state: Exclude<HarnessReadinessState, 'ready'>,
  detail?: string,
): HarnessPreflight {
  return {
    state,
    ok: false,
    problems: [readinessMessage(harness, state, detail)],
  };
}

/**
 * Readiness states whose turn refusal moves a step to its next fallback entry (#906): a missing or
 * incompatible CLI, a sign-in problem or exhausted quota. A transport or unknown state is not one.
 */
export const FALLBACK_READINESS_STATES: ReadonlySet<HarnessReadinessState> = new Set([
  'cli-missing',
  'cli-incompatible',
  'auth',
  'quota',
]);

/**
 * Which unready entries of a step's harness chain still block admission. With no ready entry,
 * every unready one does. Otherwise an entry before the first ready one is attempted first and
 * blocks unless its state would fall back; entries after it are backups that run only if it fails.
 */
export function blockingReadiness(
  entries: readonly { ready: boolean; state?: HarnessReadinessState | undefined }[],
): boolean[] {
  const first = entries.findIndex((entry) => entry.ready);
  return entries.map(
    (entry, index) =>
      !entry.ready &&
      (first < 0 ||
        (index < first &&
          !(entry.state !== undefined && FALLBACK_READINESS_STATES.has(entry.state)))),
  );
}
