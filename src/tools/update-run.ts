/**
 * update_run tool
 *
 * Enrich a run post-hoc within its recorded-field policy.
 * Supports identification by run_id OR (project + run_number).
 */

import { runSummaryError, RUN_MAP_CONTRACT } from './run-input-contract.js';
import { z } from 'zod';
import type { OpsClient } from '@uluops/ops-sdk';
import type { McpServerToolRegistration } from '../types/index.js';
import { createToolHandler, mapContextData } from '../utils/tool-handler.js';
import { AgentInstanceFields, ArtifactListSchema, RecommendationSchema } from '../types/schemas.js';
import {
  AnalysisRecordBaseSchema,
  AnalysisSummaryBaseSchema,
} from '../types/run-schemas.js';
import { toolInteger, toolGuid } from '../utils/tool-schema.js';
import { API_RAW_MARKDOWN_MAX_CHARS } from '../config/message-limits.js';

const AgentUpdateSchema = z.object({
  name: z.string().min(1),
  score: z.number().min(0).max(100).optional(),
  decision: z
    .string()
    .optional()
    .describe('Agent decision (e.g., PASS, FAIL, CLEAR, BEWITCHED, VITAL)'),
  input_tokens: toolInteger().nonnegative().optional(),
  output_tokens: toolInteger().nonnegative().optional(),
  cache_creation_tokens: toolInteger().nonnegative().optional(),
  cache_read_tokens: toolInteger().nonnegative().optional(),
  cached_input_tokens: toolInteger().nonnegative().optional(),
  reasoning_output_tokens: toolInteger().nonnegative().optional(),
  thinking_tokens: toolInteger().nonnegative().optional(),
  tool_tokens: toolInteger().nonnegative().optional(),
  total_effective_tokens: toolInteger().nonnegative().optional(),
  duration_ms: toolInteger().nonnegative().optional(),
  model: z.string().optional(),
  harness: z.string().max(32).optional().describe('Execution harness (e.g., claude-code, codex)'),
  agent_id: z
    .string()
    .max(50)
    .optional()
    .describe('Harness transcript/agent provenance id (e.g., from agent-metrics extract)'),
  // v0.36.0 (spec §4.2, D29, D55). Any of these makes the entry address its instance by
  // agent_id alone, so agent_id is then required; each is set once; artifacts append.
  ...AgentInstanceFields,
});

// agent_name moved into AnalysisRecordBaseSchema, so save_run and validate_run inherit it
// instead of update_run being the only tool that could attribute a record to its agent.
const AnalysisRecordSchema = AnalysisRecordBaseSchema;

export const AnalysisSummarySchema = AnalysisSummaryBaseSchema.extend({
  agent_name: z.string().max(100).optional().describe('Agent name — overrides run-level default'),
});

export const UpdateRunInputSchema = z.object({
  project: z.string().min(1),
  run_id: toolGuid().optional(),
  run_number: toolInteger().positive().optional(),
  agents: z.array(AgentUpdateSchema).optional(),
  all_gates_passed: z.boolean().optional().describe('Fill an unrecorded result or echo its identical value; recorded false and true cannot be rewritten.'),
  average_score: z.number().min(0).max(100).optional().describe('Fill an unrecorded score or echo its identical value; recorded zero is immutable too.'),
  // The API accepts 500,000 (run-transformers.ts UpdateRun schemas); 100,000 here refused
  // valid updates (2026-10-25 length audit).
  raw_markdown: z.string().max(API_RAW_MARKDOWN_MAX_CHARS).optional(),
  recommendations: z.array(RecommendationSchema).optional().describe('Array of issues/recommendations to correlate with this run'),
  artifacts: ArtifactListSchema.optional().describe('Run-level artifacts to APPEND, each pasted from `ulu artifact describe`. Stored artifacts are never altered or removed'),
  analysis_records: z.array(AnalysisRecordSchema).max(100).optional().describe('Structured analysis records — PER-AGENT REPLACE (API 1a): for each agent named in this array, that agent\'s entire live record set is superseded and these rows written; agents not named are untouched, and nothing here can remove another agent\'s rows. Omitting a record an agent previously had retires it — send every record that agent should keep, and use preview_update_run first when unsure. Leaves analysis_summary untouched. agent_name/record_id matching is case- and accent-insensitive.'),
  analysis_summary: z.union([
    AnalysisSummarySchema,
    z.array(AnalysisSummarySchema).max(20),
  ], { error: runSummaryError }).optional().describe('Analysis summary — single object or per-agent array. PER-AGENT REPLACE, and summaries have no mode: each named agent\'s live summary rows are superseded by its entries here; agents not named are untouched. Leaves analysis_records untouched. agent_name matching is case- and accent-insensitive.'),
  record_write_mode: z.enum(['replace', 'merge']).optional().describe('Records-only write mode (API 1b; default replace). replace: each named agent\'s FULL record set is superseded by the payload\'s — omission retires. merge: upsert on (agent_name, record_id) — matched records are superseded (prior duplicates collapse to one, visible in analysisWrite.supersededRecords), unmatched keys are pure appends, and NOTHING is retired; merge cannot remove anything, and there is no delete endpoint. Summaries are unaffected (always per-agent replace). Sending this without analysis_records is an error. NOTE: past the 100-records-per-call cap, replace can no longer restate a merged agent\'s full set.'),
});

export type UpdateRunInput = z.infer<typeof UpdateRunInputSchema>;

export function registerUpdateRunTool(
  server: McpServerToolRegistration,
  opsClient: OpsClient
): void {
  server.tool(
    'update_run',
    'Enrich run telemetry, findings and analysis post-hoc. Read editCapabilities from get_run, get_latest_run or get_run_details first when available (camelCase API request keys; absence means unknown; writes recheck policy). Run identity and timestamp are immutable. Once averageScore or allGatesPassed is recorded, changing or clearing it is refused with FINALIZED_RUN_FIELD_IMMUTABLE; identical values may be echoed, including zero and false. Agent enrichment follows existing agent update restrictions. Also supports adding recommendations/issues, and PER-AGENT analysis writes after initial save — replace (default) or merge, via record_write_mode; writes supersede only the agents named in the payload and cannot remove another agent\'s rows (there is no delete endpoint). Analysis-bearing responses include the analysisWrite echo (a camelCase response key: superseded/created counts — supersededRecords 0 on an enrichment that expected to replace means the named agents had no live rows). Preview analysis writes with preview_update_run; metadata and quality edits are not previewed. Identify run by either run_id OR (project + run_number). Artifacts APPEND (run-level or to the instance an agent entry names by agent_id), pasted from `ulu artifact describe`, never invented. If an agent entry\'s agent_id matches no instance in the run, the entry is applied to the run\'s `unmatched` placeholder and the response carries a `warnings` block naming it: re-check the agent_id. Exception: an entry that carries BOTH stage_role and spawn_ordinal and names no existing instance CREATES a new agent instance (no warning), so a mistyped agent_id on such an entry adds an instance instead of landing on the placeholder. If an analysis-bearing update_run fails with AnalysisEchoMismatchError, the update was ALREADY APPLIED (server and SDK disagree about analysis-write semantics; the write did not fail): do not retry, which re-applies it; re-read the run (get_run_analysis).' + RUN_MAP_CONTRACT,
    UpdateRunInputSchema.shape,
    createToolHandler(UpdateRunInputSchema, async (n, scope) => {
      // With-echo variants (F17): the §3.9 echo's counts are the success
      // path's only view of what the write superseded. Additive response:
      // run fields unchanged, `analysisWrite` beside them on
      // analysis-bearing updates only (the server emits no echo otherwise).
      const runId = n['runId'];
      const result = typeof runId === 'string'
        ? await opsClient.runs.updateByIdWithEcho(runId, n, { _skipClientValidation: true, ...scope })
        : await opsClient.runs.updateWithEcho(n, { _skipClientValidation: true, ...scope });
      // D64 warnings (v0.36.0): an entry whose agent_id matched no instance was applied to the
      // run's `unmatched` placeholder. Returned beside the run, like analysisWrite, only when present.
      return mapContextData(result, data => ({
        ...data.run,
        ...(data.analysisWrite && { analysisWrite: data.analysisWrite }),
        // Read defensively: an ops-sdk before 7.4.0 returns no `warnings` key at all.
        ...(((data as { warnings?: unknown[] }).warnings ?? []).length > 0 && { warnings: (data as { warnings: unknown[] }).warnings }),
      }));
    }, { toolName: 'update_run' })
  );
}
