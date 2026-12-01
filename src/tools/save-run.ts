/**
 * save_run tool
 *
 * Save a run — the findings a definition produced — with automatic correlation.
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
  ValidationSummarySchema,
  type McpServerToolRegistration,
} from '../types/index.js';
import {
  SaveAnalysisRecordSchema,
  SaveAnalysisSummarySchema,
} from '../types/run-schemas.js';
import { createToolHandler } from '../utils/tool-handler.js';
import { agentAttributionWarnings } from './agent-attribution-warnings.js';
import { analysisRejectionNotice } from './analysis-rejection-notice.js';
import { analysisNameWarnings } from './analysis-name-warnings.js';
import { runArtifactWarnings } from './run-artifact-warnings.js';
import { toolGuid } from '../utils/tool-schema.js';
import { API_RAW_MARKDOWN_MAX_CHARS } from '../config/message-limits.js';

// The save-path variants: no stricter than the server's save schemas (spec §3.5).
const AnalysisRecordSchema = SaveAnalysisRecordSchema;
const AnalysisSummarySchema = SaveAnalysisSummarySchema;

export const SaveRunInputSchema = z.object({
  project: z.string().min(1).describe('Project name'),
  workflow_type: z.string().min(1).describe('Workflow type (e.g., post-implementation, ship)'),
  timestamp: z.string().optional().describe('ISO 8601 timestamp. When omitted none is sent and the API stamps the run itself, so a retry of identical input derives the same idempotency key.'),
  // .min(1): a run records at least one agent's result. The API refuses an
  // empty array (ops-uluops-api SaveRunSchema, 2026-09-23); saying so here
  // turns the round-trip 400 into an immediate, named refusal. Until then this
  // schema and the API both omitted the bound while the SDK's client
  // validator — which this tool skips — enforced it, so save_run persisted
  // agent-less runs (and auto-created the named project).
  // .max(100) / .max(500) mirror the API's SaveRunSchema, so an over-limit run is refused
  // here by name instead of as a round-trip 400 (2026-10-25 length audit).
  agents: z.array(AgentResultSchema).min(1).max(100).describe('Array of agent results — at least one, at most 100'),
  recommendations: z
    .array(RecommendationSchema)
    .max(500)
    .default([])
    .describe('Array of issues/recommendations (at most 500)'),
  summary: ValidationSummarySchema.optional().describe('Summary statistics for the run'),
  raw_markdown: z.string().max(API_RAW_MARKDOWN_MAX_CHARS).nullish().describe('Raw markdown report content (at most 500,000 chars)'),
  idempotency_contract: z.enum(['legacy-v1', 'report-v2']).optional().describe('Omission keeps legacy-v1, which excludes report text from comparison. report-v2 compares exact report bytes and requires server capability support. Reusing a key with another contract or payload conflicts; use a new key only for an intentional new submission.'),
  idempotency_key: z.string().max(100).optional().describe('Key for duplicate prevention. When omitted, a content-derived key is used (sha256 of the payload), so a byte-identical retry returns the original run with deduplicated:true instead of creating a second one. The key covers the outgoing body including the writer stamp, which carries the ops-mcp and ops-sdk versions, so a retry that crosses an upgrade of either derives a different key and can write a second run: pass an explicit key when a retry may span one. Pass explicit distinct keys to deliberately save identical payloads twice.'),
  definition_type: z.string().max(20).optional().describe('Definition type (agent, command, workflow, pipeline)'),
  definition_name: z.string().max(100).optional().describe('Definition name'),
  definition_version: z.string().max(50).optional().describe('Definition version'),
  definition_hash: z.string().max(64).optional().describe('SHA-256 content hash of the definition'),
  definition_id: toolGuid().optional().describe('Registry definition UUID for direct identity linkage'),
  // v0.36.0 (spec §4.2, D51, D56). writer: your own name@version stamp; ops-mcp and the SDK append theirs.
  writer: z.string().min(1).max(150).optional().describe('Your own writer stamp (e.g. pdl-executor@2.3.0). ops-mcp appends ops-mcp@<version> and the SDK ops-sdk@<version>'),
  purpose: z.enum(['organic', 'validation']).optional().describe('validation = a benchmark run; absent = organic'),
  artifacts: ArtifactListSchema.optional().describe('Run-level artifacts, each pasted from `ulu artifact describe`: the default for every instance with stage_role "review" that declares none (an agent without stage_role gets none)'),
  analysis_records: z.array(AnalysisRecordSchema).max(100).optional().describe('Structured analysis records (v1.4.0)'),
  analysis_summary: z.union([
    AnalysisSummarySchema,
    z.array(AnalysisSummarySchema).max(20),
  ], { error: runSummaryError }).optional().describe('Analysis summary — single object or per-agent array (v1.8.0). For pipelines, pass an array with one entry per agent.'),
});

export type SaveRunInput = z.infer<typeof SaveRunInputSchema>;

/**
 * Register save_run tool
 */
export function registerSaveRunTool(
  server: McpServerToolRegistration,
  opsClient: OpsClient
): void {
  server.tool(
    'save_run',
    'Save a run — the findings a definition (agent, workflow or pipeline) produced against a project. Auto-increments run number per project. Detects regressions and persistent issues. A project that does not exist is CREATED under the name given — check the spelling with list_projects first; a typo becomes a new project. Each agent\'s definition_version must be that agent\'s own, spliced from agent-metrics output; omit it when unknown, never copy the run\'s or look one up. Attribution cannot be changed after saving, so preview with validate_run first; a `warnings` block in the response names agents whose attribution was lost. Invalid analysis does not fail the save: the server keeps the run and rejects that one agent\'s analysis as a unit, listed in analysisWrite.rejected[] (camelCase response key) with the issues, and a notice block says so. The run is saved — do not call save_run again (that creates a second run); repair with update_run on this run, sending each rejected agent\'s complete records and summary. Artifacts (what each agent reviewed): paste each object exactly as `ulu artifact describe <path> --kind <kind>` printed it, BEFORE the agent starts; never write repo, path or hash yourself and never compute a hash. If you cannot run that command, omit artifacts entirely rather than invent one; writer and purpose are optional too.' + RUN_MAP_CONTRACT + RUN_TOKEN_CONTRACT,
    SaveRunInputSchema.shape,
    createToolHandler(
      SaveRunInputSchema,
      (n, scope) => opsClient.runs.save(n, { _skipClientValidation: true, ...scope }),
      {
        toolName: 'save_run',
        // X4-9: warn, never refuse or fill.
        responseWarnings: (input) => [...agentAttributionWarnings(input, 'saved'), ...analysisNameWarnings(input, 'saved'), ...runArtifactWarnings(input)],
        // R3: a 201 can carry rejected analysis; say so in its own block (spec §3.5).
        responseNotices: analysisRejectionNotice,
        preProcess: (input) => ({
          ...input,
          // No `timestamp` default: the SDK derives the default idempotency key from the outgoing
          // body, so a per-call "now" made every retry of identical input a new key and a second
          // run. ops-api stamps a missing timestamp itself (run-repository.ts `data.timestamp ?? new Date()`).
          // D56: this layer's stamp; the SDK appends ops-sdk@<version> after it.
          writer: appendWriterStamp(input.writer, OPS_MCP_WRITER_STAMP),
        }),
      }
    )
  );
}
