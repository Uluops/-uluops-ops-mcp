/**
 * get_run tool
 *
 * Get a run by UUID.
 */

import { z } from 'zod';
import type { OpsClient } from '@uluops/ops-sdk';
import type { McpServerToolRegistration } from '../types/index.js';
import { createToolHandler } from '../utils/tool-handler.js';
import { toolGuid } from '../utils/tool-schema.js';

export const GetRunInputSchema = z.object({
  run_id: toolGuid().describe('Run UUID'),
});

export type GetRunInput = z.infer<typeof GetRunInputSchema>;

/**
 * Register get_run tool
 */
export function registerGetRunTool(
  server: McpServerToolRegistration,
  opsClient: OpsClient
): void {
  server.tool(
    'get_run',
    'Get a run by UUID. The run carries actor-scoped editCapabilities when supported (what update_run would accept from you; camelCase API request keys); absence means unknown, and writes recheck policy.',
    GetRunInputSchema.shape,
    createToolHandler(GetRunInputSchema, (n, scope) =>
      opsClient.runs.get(n['runId'] as string, scope),
      { toolName: 'get_run' }
    )
  );
}
