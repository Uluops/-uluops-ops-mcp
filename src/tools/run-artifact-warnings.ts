/**
 * Warning for run-level `artifacts` that no agent instance will receive
 * (consumer-validate run #18, wittgenstein CGC-5).
 *
 * ops-api attaches the run-level artifact list only to instances whose `stage_role` is
 * `review`; an instance with no `stage_role` gets none, and nothing in the response says
 * so. `stage_role` has no default here or on the server, so a caller that follows the
 * description's "default for every review instance" and omits it records a run whose
 * artifacts reached no one. Warn only — never refuse, never fill a role: which agent
 * reviewed is the caller's fact, not ours to guess.
 */

type Moment = 'saved' | 'preview';

export interface RunArtifactWarningInput {
  artifacts?: ReadonlyArray<unknown> | undefined;
  agents: ReadonlyArray<{ stage_role?: string | undefined }>;
}

/** The warning, or `[]`: nothing without run-level artifacts, nothing when some agent is a review instance. */
export function runArtifactWarnings(input: RunArtifactWarningInput, moment: Moment = 'saved'): string[] {
  if (input.artifacts === undefined || input.artifacts.length === 0) return [];
  if (input.agents.some((a) => a.stage_role === 'review')) return [];
  const tail = moment === 'saved'
    ? 'The run is recorded as sent; do not re-save it. Tell the user, and attach artifacts per agent (agents[].artifacts, update_run with agent_id) if they should be recorded.'
    : 'Set stage_role "review" on the agents that reviewed these artifacts, or give each agent its own artifacts, before calling save_run.';
  return [
    'Run-level artifacts were sent but no agent has stage_role "review". The server attaches run-level artifacts only to review instances ' +
    `(there is no default stage_role), so no agent instance received them. ${tail}`,
  ];
}
