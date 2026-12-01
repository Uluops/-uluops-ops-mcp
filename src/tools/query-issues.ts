import { DiscoveryPageShape, useDiscoveryPage } from '../utils/discovery-page.js';
/**
 * query_issues tool
 *
 * Query issues with flexible filtering.
 */

import { z } from 'zod';
import type { OpsClient } from '@uluops/ops-sdk';
import {
  IssueStatusFilterSchema,
  PriorityFilterSchema,
  FailureDomainSchema,
  SeveritySchema,
  type McpServerToolRegistration,
} from '../types/index.js';
import { createToolHandler } from '../utils/tool-handler.js';
import { toolInteger } from '../utils/tool-schema.js';

export const QueryIssuesInputSchema = z.object({
  ...DiscoveryPageShape,
  sort_by: z.enum(['createdAt', 'priority']).optional(),
  sort_order: z.enum(['asc', 'desc']).optional(),
  project: z.string().min(1),
  offset: toolInteger().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  workflow_type: z.string().optional(),
  status: IssueStatusFilterSchema.default('open'),
  priority: PriorityFilterSchema.default('all'),
  agent: z.string().optional(),
  min_times_seen: toolInteger().positive().optional(),
  include_resolved: z.boolean().default(false).describe('Lifts the API\'s default exclusion of completed, wontfix and false-positive issues, but this tool always sends a status and the status alone decides the rows, so it changes nothing here. To read resolved issues set status to "all", "completed", "wontfix" or "false-positive".'),
  classified: z.boolean().optional(),
  failure_domain: FailureDomainSchema.optional(),
  failure_mode: z.string().optional(),
  severity: SeveritySchema.optional(),
  limit: toolInteger().positive().max(100).default(50),
});

export type QueryIssuesInput = z.infer<typeof QueryIssuesInputSchema>;

/**
 * Register query_issues tool
 */
export function registerQueryIssuesTool(
  server: McpServerToolRegistration,
  opsClient: OpsClient
): void {
  server.tool(
    'query_issues',
    'Query issues by project, workflow, status, priority, agent, or persistence.',
    QueryIssuesInputSchema.shape,
    createToolHandler(QueryIssuesInputSchema, (n, scope) => {
      const project = n.project as string;
      const query: Record<string, unknown> = {};
      for (const key of [
        'status', 'priority', 'severity', 'failureDomain', 'failureMode', 'agent',
        'includeResolved', 'minTimesSeen', 'limit', 'offset', 'dateStart', 'dateEnd',
        'workflowType', 'classified',
      ]) {
        if (n[key] !== undefined) query[key] = n[key];
      }
      if (useDiscoveryPage(n)) {
        return opsClient.discovery.queryIssues(project, n, scope);
      }
      return opsClient.projects.listIssues(project, query, scope);
    }, { toolName: 'query_issues' })
  );
}
