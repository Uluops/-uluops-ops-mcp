/**
 * validate_run tool
 *
 * Preview what save_run would do without modifying the database.
 */

import { runSummaryError, RUN_MAP_CONTRACT, RUN_TOKEN_CONTRACT } from './run-input-contract.js';
import { z } from 'zod';
import type { OpsClient } from '@uluops/ops-sdk';
import { OPS_MCP_WRITER_STAMP } from '../config/version.js';
import { appendWriterStamp } from '@uluops/ops-sdk';
import {
  ArtifactListSchema,
  AgentResultSchema,
  RecommendationSchema,
  type McpServerToolRegistration,
} from '../types/index.js';
import {
  SaveAnalysisRecordSchema,
  SaveAnalysisSummarySchema,
} from '../types/run-schemas.js';
import { createToolHandler } from '../utils/tool-handler.js';
import { agentAttributionWarnings } from './agent-attribution-warnings.js';
import { analysisNameWarnings } from './analysis-name-warnings.js';
import { runArtifactWarnings } from './run-artifact-warnings.js';
import { wouldRejectNotice } from './analysis-rejection-notice.js';

// The save-path variants: no stricter than the server's save schemas (spec §3.5).
const AnalysisRecordSchema = SaveAnalysisRecordSchema;
const AnalysisSummarySchema = SaveAnalysisSummarySchema;

export const ValidateRunInputSchema = z.object({
  project: z.string().min(1).max(200).describe('Project name'),
  workflow_type: z
    .string()
    .min(1)
    .max(100)
    .describe('Workflow type (e.g., post-implementation, ship)'),
  // .min(1) as save_run — the preview refuses what the write refuses (T2).
  agents: z.array(AgentResultSchema).min(1).describe('Array of agent results — at least one'),
  // .default([]) matches save_run EXACTLY (tool-sweep T2): a preview stricter
  // than the write it models rejects payloads the real call accepts, and
  // teaches callers to skip validation.
  recommendations: z.array(RecommendationSchema).default([]).describe('Array of issues/recommendations'),
  // Analysis-records preview (API v1.4.1+). Optional; mirrors save_run shape
  // so a dry-run can preview analysis persistence alongside recommendations.
  // v0.36.0 (spec §4.2, D51, D56). writer: your own name@version stamp; ops-mcp and the SDK append theirs.
  writer: z.string().min(1).max(150).optional().describe('Your own writer stamp (e.g. pdl-executor@2.3.0). ops-mcp appends ops-mcp@<version> and the SDK ops-sdk@<version>'),
  purpose: z.enum(['organic', 'validation']).optional().describe('validation = a benchmark run; absent = organic'),
  artifacts: ArtifactListSchema.optional().describe('Run-level artifacts, each pasted from `ulu artifact describe`: the default for every instance with stage_role "review" that declares none (an agent without stage_role gets none)'),
  analysis_records: z.array(AnalysisRecordSchema).max(100).optional().describe('Structured analysis records to preview (mirrors save_run shape)'),
  analysis_summary: z.union([
    AnalysisSummarySchema,
    z.array(AnalysisSummarySchema).max(20),
  ], { error: runSummaryError }).optional().describe('Analysis summary to preview — single object or per-agent array'),
  // X4-9: the run-level definition fields, so the preview can run the copied-version check
  // before the write (review 2026-10-04: until then the worst case — a wrong version — was
  // visible only after save_run, when it is permanent). Local only: the SDK's runs.validate
  // forwards project/workflowType/agents/recommendations/analysis_* and nothing else
  // (ops-sdk 6.14.0 operations/runs.js), so these never reach the API.
  definition_type: z.string().max(20).optional().describe('Definition type, as you will send it to save_run (used only for the attribution warnings)'),
  definition_name: z.string().max(100).optional().describe('Definition name, as you will send it to save_run (used only for the attribution warnings)'),
  definition_version: z.string().max(50).optional().describe('Definition version, as you will send it to save_run (used only for the attribution warnings)'),
});

export type ValidateRunInput = z.infer<typeof ValidateRunInputSchema>;

/**
 * Register validate_run tool
 */
export function registerValidateRunTool(
  server: McpServerToolRegistration,
  opsClient: OpsClient
): void {
  server.tool(
    'validate_run',
    'Preview what save_run would do without modifying the database. Returns (camelCase) wouldCreate, wouldUpdate, wouldRegress, wouldCreateAnalysisRecords, wouldCreateAnalysisSummaries, and validationErrors. Accepts the same shape as save_run including optional analysis_records and analysis_summary so the dry-run faithfully reflects the full set of side effects. Preview here before save_run: a `warnings` block names agents whose version attribution would be lost, while it can still be fixed — a saved run cannot be relabelled. wouldReject[] (camelCase response key) lists the agents whose analysis a save of this payload would reject (same shape as save_run\'s analysisWrite.rejected[]), and a notice block names them: fix those entries before saving. Artifacts (what each agent reviewed): paste each object exactly as `ulu artifact describe <path> --kind <kind>` printed it, BEFORE the agent starts; never write repo, path or hash yourself and never compute a hash. If you cannot run that command, omit artifacts entirely rather than invent one; writer and purpose are optional too.' + RUN_MAP_CONTRACT + RUN_TOKEN_CONTRACT,
    ValidateRunInputSchema.shape,
    // `_skipClientValidation`, as save_run / update_run / preview_update_run
    // pass: the tool schema above is the client-side contract and the server
    // is authoritative. Without it the SDK's own validateSaveRunInput ran here
    // only — it enforces agents.min(1), which save_run skips — so validate_run
    // refused `agents: []` while the identical save_run was accepted, the T2
    // parity break again for a second field (consumer-validate run #13).
    createToolHandler(
      ValidateRunInputSchema,
      (n, scope) => opsClient.runs.validate(n, { _skipClientValidation: true, ...scope }),
      {
        toolName: 'validate_run',
        responseWarnings: (input) => [...agentAttributionWarnings(input, 'preview'), ...analysisNameWarnings(input, 'preview'), ...runArtifactWarnings(input, 'preview')],
        // R3 review F4: the prediction gets its own block, as save_run's rejection does.
        responseNotices: wouldRejectNotice,
        // D56: the stamp save_run would send, so preview.artifacts.writer is what the save stores.
        preProcess: (input) => ({ ...input, writer: appendWriterStamp(input.writer, OPS_MCP_WRITER_STAMP) }),
      }
    )
  );
}
