/**
 * SDK Error Mapper Tests
 *
 * Tests for credential redaction, error type mapping, and structured responses.
 * The mapper now preserves error context while only redacting actual credential values.
 */

import { ZodError } from 'zod';
import { describe, it, expect } from 'vitest';
import { mapSdkErrorToMcp, mapZodErrorToMcp } from '../client/sdk-error-mapper.js';
import {
  NotFoundError,
  RateLimitError,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  ConflictError,
  UnprocessableError,
  NetworkError,
  TimeoutError,
  createErrorFromStatus,
  ClientRefusedError,
  InputValidationError,
} from '@uluops/ops-sdk/errors';
import { OpsApiError } from '@uluops/ops-sdk/errors';

function getErrorText(result: { content: Array<{ text: string }> }): string {
  return JSON.parse(result.content[0].text).error;
}

function getErrorPayload(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0].text);
}

describe('SDK Error Mapper', () => {
  describe('credential redaction', () => {
    it('should redact actual api_key values', () => {
      const error = new Error('Failed with api_key=sk_12345abcdef');
      const result = mapSdkErrorToMcp(error);
      expect(result.isError).toBe(true);
      expect(getErrorText(result)).toContain('[REDACTED]');
      expect(getErrorText(result)).not.toContain('sk_12345');
    });

    it('should redact bearer tokens', () => {
      const error = new Error('Auth failed: bearer abc123tokenvalue');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('[REDACTED]');
      expect(getErrorText(result)).not.toContain('abc123token');
    });

    it('should redact authorization headers', () => {
      const error = new Error('authorization: Bearer eyJ0eXAi.something');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('[REDACTED]');
      expect(getErrorText(result)).not.toContain('eyJ0eXAi');
    });

    it('should redact ulr_ API keys', () => {
      const error = new Error('Invalid key: ulr_abc123def456ghi789jkl012mno');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('[REDACTED]');
      expect(getErrorText(result)).not.toContain('ulr_abc123');
    });

    it('should redact stack traces', () => {
      const error = new Error('at Object.handler (/src/tools/query.ts:42:15)');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('[REDACTED]');
    });

    it('should NOT redact messages that merely mention field names', () => {
      // "password" as a field name, not a credential value
      const error = new Error('password mismatch for user admin');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('password mismatch for user admin');
    });

    it('should NOT redact messages mentioning "secret" without values', () => {
      const error = new Error('Client secret is invalid');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Client secret is invalid');
    });

    it('should NOT redact messages mentioning "apiKey" without actual key values', () => {
      const error = new Error('Invalid apiKey format');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Invalid apiKey format');
    });

    it('should redact token assignments with values', () => {
      const error = new Error('token = eyJhbGciOiJIUzI1NiJ9.abc.def');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).not.toContain('eyJhbGci');
    });

    it('should NOT sanitize safe error messages', () => {
      const error = new Error('Project not found: my-project');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Project not found: my-project');
    });

    it('should truncate long error messages at 1000 chars', () => {
      const longMessage = 'A'.repeat(1200);
      const error = new Error(longMessage);
      const result = mapSdkErrorToMcp(error);
      const text = getErrorText(result);
      expect(text.length).toBeLessThan(1100);
      expect(text).toContain('... (truncated)');
    });
  });

  describe('SDK error type mapping', () => {
    it('should map NotFoundError with original message', () => {
      const error = new NotFoundError('Issue', 'abc');
      const result = mapSdkErrorToMcp(error);
      expect(result.isError).toBe(true);
      expect(getErrorText(result)).toContain('not found');
    });

    it('should map RateLimitError with retry info', () => {
      const error = new RateLimitError('Too many requests');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('Rate limit exceeded');
      const payload = getErrorPayload(result);
      expect(payload.status).toBe(429);
    });

    it('should map RateLimitError with retryAfter seconds', () => {
      const error = new RateLimitError(undefined, 30);
      const result = mapSdkErrorToMcp(error);
      const payload = getErrorPayload(result);
      expect(payload.retry_after_seconds).toBe(30);
      expect(getErrorText(result)).toContain('30 seconds');
    });

    it('should map ValidationError preserving message', () => {
      const error = new ValidationError('Invalid field value');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Invalid field value');
    });

    it('should map ValidationError preserving apiKey field name context', () => {
      const error = new ValidationError('Invalid apiKey format');
      const result = mapSdkErrorToMcp(error);
      // Should preserve the message — "apiKey" is a field name, not a credential
      expect(getErrorText(result)).toBe('Invalid apiKey format');
    });

    it('should map UnauthorizedError to actionable auth message', () => {
      const error = new UnauthorizedError('Bad credentials');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Authentication required. Verify ULUOPS_API_KEY is set to a valid ulr_* key. Manage keys at https://app.uluops.ai/settings/api-keys.');
      expect(getErrorPayload(result).status).toBe(401);
    });

    it('should map ForbiddenError preserving original message', () => {
      const error = new ForbiddenError('Insufficient permissions');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Insufficient permissions');
      expect(getErrorPayload(result).status).toBe(403);
    });

    it('ForbiddenError suggestion points at id/org/scope, not a subscription tier', () => {
      // Regression: 403 is access/scope; genuine tier limits are 402. A 403 whose
      // suggestion blames a subscription tier misdirects debugging toward a paywall
      // that is not the cause (e.g. an unresolvable/foreign id from the tracker).
      const error = new ForbiddenError('Access denied');
      const suggestion = getErrorPayload(mapSdkErrorToMcp(error)).suggestion as string;
      expect(suggestion.toLowerCase()).not.toContain('subscription tier');
      expect(suggestion.toLowerCase()).toMatch(/id|org|scope|permission/);
    });

    it('TIER_REQUIRED 403 emits the upgrade remedy, not the generic access-denied copy (N1)', () => {
      // Simulates what sdk-core >=0.17 produces (ForbiddenError retaining the
      // API's code/details) — assigned post-construction so the test also runs
      // against an older pinned SDK whose constructor drops them.
      const error = new ForbiddenError('This feature requires plus tier or higher.');
      Object.assign(error as unknown as Record<string, unknown>, {
        code: 'TIER_REQUIRED',
        details: {
          required: 'plus',
          current: 'free',
          feature: 'tracker.agentReliability',
          upgradeUrl: 'https://registry.uluops.ai/orgs/acme/settings/billing?source=api',
        },
      });
      const payload = getErrorPayload(mapSdkErrorToMcp(error));
      expect(payload['status']).toBe(403);
      expect(payload['required_tier']).toBe('plus');
      expect(payload['current_tier']).toBe('free');
      expect(payload['upgrade_url']).toBe(
        'https://registry.uluops.ai/orgs/acme/settings/billing?source=api&source=mcp',
      );
      expect((payload['suggestion'] as string)).toContain('subscription-tier limit');
    });

    it('ROLE_REQUIRED 403 names whose job the operation is', () => {
      const error = new ForbiddenError('Requires admin role');
      Object.assign(error as unknown as Record<string, unknown>, {
        code: 'ROLE_REQUIRED',
        details: { required: 'admin' },
      });
      const payload = getErrorPayload(mapSdkErrorToMcp(error));
      expect(payload['status']).toBe(403);
      expect(payload['required_role']).toBe('admin');
      expect((payload['suggestion'] as string)).toContain('UluOps runtime');
    });

    it('INSUFFICIENT_SCOPE 403 names the scope fix, not the id/org audit (T20)', () => {
      const error = new ForbiddenError('This API key is read-only. Use a key with write scope.');
      Object.assign(error as unknown as Record<string, unknown>, { code: 'INSUFFICIENT_SCOPE' });
      const payload = getErrorPayload(mapSdkErrorToMcp(error, 'save_run'));
      expect(payload['status']).toBe(403);
      expect(payload['code']).toBe('INSUFFICIENT_SCOPE');
      const suggestion = payload['suggestion'] as string;
      expect(suggestion).toContain('write scope');
      expect(suggestion).toContain('--scope write');
      expect(suggestion.toLowerCase()).not.toContain('verify the id');
    });

    it('UNDO_WINDOW_EXPIRED 403 says the change is too old and names update_status (T20)', () => {
      const error = new ForbiddenError('Can only undo changes within 24 hours');
      Object.assign(error as unknown as Record<string, unknown>, {
        code: 'UNDO_WINDOW_EXPIRED',
        details: { windowHours: 24 },
      });
      const payload = getErrorPayload(mapSdkErrorToMcp(error, 'undo_issue_status'));
      expect(payload['status']).toBe(403);
      expect(payload['window_hours']).toBe(24);
      const suggestion = payload['suggestion'] as string;
      expect(suggestion).toContain('update_status');
      expect(suggestion.toLowerCase()).not.toContain('key permissions');
    });

    it('passes the API cause code through on any branch (T20)', () => {
      const error = new ForbiddenError('Cannot change your own role');
      Object.assign(error as unknown as Record<string, unknown>, { code: 'SELF_ROLE_CHANGE' });
      expect(getErrorPayload(mapSdkErrorToMcp(error))['code']).toBe('SELF_ROLE_CHANGE');
    });

    // The real class, through ops-sdk (sdk-core 0.24.0). `name` lets a test vary the name to show
    // the branch keys on it and nothing else.
    function clientRefused(message: string, name = 'ClientRefusedError'): ValidationError {
      const e = new ClientRefusedError(message, { field: 'endpoint' });
      if (name !== 'ClientRefusedError') e.name = name;
      return e;
    }

    it('ClientRefusedError says nothing was sent, not that the API rejected it (sdk-core run #7)', () => {
      const payload = getErrorPayload(
        mapSdkErrorToMcp(clientRefused('Invalid path argument: dot segments (. or ..) are not allowed'), 'get_run'),
      );
      expect(payload['error']).toBe('Invalid path argument: dot segments (. or ..) are not allowed');
      expect(payload['error_type']).toBe('ClientRefusedError');
      expect(payload['code']).toBe('CLIENT_REFUSED');
      expect(payload['status']).toBe(400);
      expect(payload['applied']).toBe(false);
      expect(payload['tool']).toBe('get_run');
      expect(payload['suggestion']).toContain('Nothing was sent');
      expect(payload['suggestion']).not.toContain('tool schema');
      expect(payload).not.toHaveProperty('request_id');
    });

    it('ClientRefusedError is recognised by name, whatever the code (sdk-core copy split)', () => {
      const e = clientRefused('Invalid path argument: malformed percent-encoding');
      Object.defineProperty(e, 'code', { value: undefined });
      const payload = getErrorPayload(mapSdkErrorToMcp(e));
      expect(payload['error_type']).toBe('ClientRefusedError');
      expect(payload['suggestion']).toContain('Nothing was sent');
    });

    it('ops-sdk 8.0.0 InputValidationError: never sent, field_errors kept, argument wording', () => {
      const e = new InputValidationError('Invalid save run: agents: Too small', [
        { code: 'too_small', path: ['agents'], message: 'Too small' },
        { code: 'invalid_type', path: ['project'], message: 'Required' },
      ] as never);
      expect(e.name).toBe('ClientRefusedError');
      const payload = getErrorPayload(mapSdkErrorToMcp(e, 'save_run'));
      expect(payload['error_type']).toBe('ClientRefusedError');
      expect(payload['applied']).toBe(false);
      expect(payload['error']).toBe('Invalid save run: agents: Too small: project: Required');
      expect(payload['field_errors']).toEqual([
        { path: 'agents', message: 'Too small' },
        { path: 'project', message: 'Required' },
      ]);
      expect(payload['suggestion']).toContain('client-side checks refused');
      expect(payload['suggestion']).not.toContain('request path');
    });

    it('a path refusal (no Zod issues) keeps the path wording and no field_errors', () => {
      const payload = getErrorPayload(mapSdkErrorToMcp(new ClientRefusedError('Invalid path argument: dot segments (. or ..) are not allowed')));
      expect(payload['suggestion']).toContain('request path');
      expect(payload).not.toHaveProperty('field_errors');
    });

    it('a SERVER response carrying code CLIENT_REFUSED is not reported as never sent (review of ef0b862)', () => {
      // createErrorFromStatus keeps the server's code; a 409 on a write may have landed.
      for (const status of [400, 409, 422, 500]) {
        const e = createErrorFromStatus(status, 'conflict', 'CLIENT_REFUSED', undefined, 'req-1');
        const payload = getErrorPayload(mapSdkErrorToMcp(e, 'update_run'));
        expect({ status, type: payload['error_type'] }).not.toEqual({ status, type: 'ClientRefusedError' });
        expect(payload['applied']).toBeUndefined();
        expect(payload['suggestion']).not.toEqual(expect.stringContaining('Nothing was sent'));
      }
    });

    it('ClientRefusedError wins over the field_errors and reason paths of the validation branch', () => {
      const withErrors = clientRefused('Invalid path argument: dot segments (. or ..) are not allowed');
      Object.defineProperty(withErrors, 'details', { value: { reason: 'same_org', errors: [{ path: 'x', message: 'y' }] } });
      const payload = getErrorPayload(mapSdkErrorToMcp(withErrors, 'rehome_project'));
      expect(payload['error_type']).toBe('ClientRefusedError');
      expect(payload['suggestion']).toContain('Nothing was sent');
      expect(payload).not.toHaveProperty('field_errors');
      expect(payload).not.toHaveProperty('reason');
    });

    it('ClientRefusedError message is redacted like every other branch', () => {
      const key = 'ulr_' + 'Ab9_'.repeat(8);
      const payload = getErrorPayload(mapSdkErrorToMcp(clientRefused(`Invalid path argument near ${key}`)));
      expect(payload['error']).not.toContain(key);
      expect(payload['error']).toContain('[REDACTED]');
    });

    it('control: an API 400 keeps the API-rejection wording', () => {
      const payload = getErrorPayload(mapSdkErrorToMcp(new ValidationError('Validation failed', undefined, 'req-1')));
      expect(payload['error_type']).toBe('ValidationError');
      expect(payload['code']).toBe('VALIDATION_ERROR');
      expect(payload['suggestion']).toContain('tool schema');
      expect(payload).not.toHaveProperty('applied');
    });

    it('InputValidationError gets the standard envelope — status, tool, no SDK-speak (T27)', () => {
      // Name-matched branch: construct a plain Error with the SDK's name and
      // Zod-issue payload, as the SDK's client-side validators produce.
      const error = new Error('Invalid days parameter');
      error.name = 'InputValidationError';
      Object.assign(error as unknown as Record<string, unknown>, {
        errors: [{ path: ['days'], message: 'Number must be greater than 0' }],
      });
      const payload = getErrorPayload(mapSdkErrorToMcp(error, 'get_velocity'));
      expect(payload['status']).toBe(400);
      expect(payload['error_type']).toBe('InputValidationError');
      expect(payload['tool']).toBe('get_velocity');
      expect(payload['field_errors']).toEqual([{ path: 'days', message: 'Number must be greater than 0' }]);
      expect(payload['error']).toContain('days: Number must be greater than 0');
      expect((payload['suggestion'] as string)).not.toContain('SDK');
      expect((payload['suggestion'] as string)).toContain('input schema');
    });

    it('InputValidationError does not repeat fields the SDK message already carries (run #13)', () => {
      // The SDK's validators write the formatted issue into the message
      // ("Invalid save run: agents: Too small: ..."); the mapper used to
      // append every field again, printing each one twice.
      const line = 'agents: Too small: expected array to have >=1 items';
      const error = new Error(`Invalid save run: ${line}`);
      error.name = 'InputValidationError';
      Object.assign(error as unknown as Record<string, unknown>, {
        errors: [{ path: ['agents'], message: 'Too small: expected array to have >=1 items' }],
      });
      const payload = getErrorPayload(mapSdkErrorToMcp(error, 'validate_run'));
      const text = payload['error'] as string;
      expect(text.split(line)).toHaveLength(2); // exactly one occurrence
      expect(text).toBe(`Invalid save run: ${line}`);
      expect(payload['field_errors']).toEqual([{ path: 'agents', message: 'Too small: expected array to have >=1 items' }]);
    });

    it('InputValidationError still appends a field the SDK message omits', () => {
      const error = new Error('Invalid save run: agents: Too small');
      error.name = 'InputValidationError';
      Object.assign(error as unknown as Record<string, unknown>, {
        errors: [
          { path: ['agents'], message: 'Too small' },
          { path: ['project'], message: 'Required' },
        ],
      });
      const text = getErrorPayload(mapSdkErrorToMcp(error))['error'] as string;
      expect(text).toBe('Invalid save run: agents: Too small: project: Required');
    });

    it('should map ConflictError preserving message', () => {
      const error = new ConflictError('Resource already exists');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Resource already exists');
    });

    it('should forward nextAvailable from ConflictError details', () => {
      const error = new ConflictError('Definition already exists', { nextAvailable: '1.0.3' });
      const result = mapSdkErrorToMcp(error);
      const payload = getErrorPayload(result);
      expect(payload.nextAvailable).toBe('1.0.3');
      expect(payload.status).toBe(409);
    });

    it('should attach a name-collision suggestion when details.reason=name_collision (F4)', () => {
      const error = new ConflictError('A project with this name already exists', { reason: 'name_collision', name: 'dup' });
      const suggestion = getErrorPayload(mapSdkErrorToMcp(error)).suggestion as string;
      expect(suggestion.toLowerCase()).toContain('name');
      expect(suggestion.toLowerCase()).not.toContain('modified concurrently');
    });

    it('should attach an idempotency suggestion when details.reason=idempotency_reuse (F4)', () => {
      const error = new ConflictError('idempotency_key reused with a different payload', { reason: 'idempotency_reuse' });
      const suggestion = getErrorPayload(mapSdkErrorToMcp(error)).suggestion as string;
      expect(suggestion.toLowerCase()).toContain('idempotency_key');
    });

    it('should fall back to a multi-cause conflict suggestion when no reason is present (F4)', () => {
      // Regression (heidegger run #9, OBTRUSIVE-2): a single-cause fallback
      // ("modified concurrently. Refresh and retry.") misdirects at untagged
      // conflict sites — idempotency reuse and tombstone conflicts are not
      // resolved by refreshing. The fallback must say the cause is unspecified
      // and enumerate the cause families instead of asserting one.
      const error = new ConflictError('Resource conflict');
      const suggestion = getErrorPayload(mapSdkErrorToMcp(error)).suggestion as string;
      expect(suggestion.toLowerCase()).toContain('did not specify a cause');
      expect(suggestion.toLowerCase()).toContain('concurrent modification');
      expect(suggestion.toLowerCase()).toContain('idempotency_key');
      expect(suggestion.toLowerCase()).toContain('soft-deleted');
      expect(suggestion.toLowerCase()).not.toContain('modified concurrently. refresh and retry');
    });

    it('should map UnprocessableError preserving message', () => {
      const error = new UnprocessableError('Cannot process entity');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Cannot process entity');
    });

    it('should map NetworkError with SDK message', () => {
      const error = new NetworkError('Failed to connect to http://localhost:3100: Verify the API server is running');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('Failed to connect');
    });

    it('should map TimeoutError with SDK message', () => {
      const error = new TimeoutError(30000);
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('timed out');
    });

    it('should map generic OpsApiError redacting actual credentials', () => {
      const error = new OpsApiError(500, 'Server error with api_key=sk_leaked_value');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toContain('[REDACTED]');
      expect(getErrorText(result)).not.toContain('sk_leaked');
    });

    it('should map generic OpsApiError preserving safe context', () => {
      const error = new OpsApiError(500, 'Server error with api-key field missing');
      const result = mapSdkErrorToMcp(error);
      // "api-key" as a field name reference (no value) should be preserved
      expect(getErrorText(result)).toBe('Server error with api-key field missing');
    });

    it('should map generic OpsApiError with safe content', () => {
      const error = new OpsApiError(500, 'Internal server error');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorText(result)).toBe('Internal server error');
    });

    it('should include status codes in error payload', () => {
      const error = new OpsApiError(422, 'Validation failed');
      const result = mapSdkErrorToMcp(error);
      expect(getErrorPayload(result).status).toBe(422);
    });

    it('should handle unknown error types', () => {
      const result = mapSdkErrorToMcp('string error');
      expect(result.isError).toBe(true);
      expect(getErrorText(result)).toBe('An unexpected error occurred');
    });
  });

  describe('402 Subscription Required tier-gating', () => {
    it('should map well-formed 402 with definitions, currentTier, upgradeUrl', () => {
      const error = new OpsApiError(402, 'Subscription required', undefined, {
        definitions: [
          { name: 'advanced-validator', requiredTier: 'pro' },
          { name: 'enterprise-only-tool', requiredTier: 'enterprise' },
        ],
        currentTier: 'free',
        upgradeUrl: 'https://uluops.ai/upgrade',
      });
      const result = mapSdkErrorToMcp(error);
      const payload = getErrorPayload(result);

      expect(result.isError).toBe(true);
      expect(payload.status).toBe(402);
      expect(payload.current_tier).toBe('free');
      expect(payload.rejected_definitions).toEqual([
        { name: 'advanced-validator', requiredTier: 'pro' },
        { name: 'enterprise-only-tool', requiredTier: 'enterprise' },
      ]);
      expect(payload.upgrade_url).toBe('https://uluops.ai/upgrade?source=mcp');

      const text = getErrorText(result);
      expect(text).toContain('Subscription required');
      expect(text).toContain('advanced-validator (requires pro)');
      expect(text).toContain('enterprise-only-tool (requires enterprise)');
      expect(text).toContain('Your current tier: free');
      expect(text).toContain('Upgrade: https://uluops.ai/upgrade?source=mcp');
    });

    it('should append ?source=mcp when upgradeUrl has no query params', () => {
      const error = new OpsApiError(402, 'Subscription required', undefined, {
        upgradeUrl: 'https://uluops.ai/pricing',
      });
      const payload = getErrorPayload(mapSdkErrorToMcp(error));
      expect(payload.upgrade_url).toBe('https://uluops.ai/pricing?source=mcp');
    });

    it('should append &source=mcp when upgradeUrl already has query params', () => {
      const error = new OpsApiError(402, 'Subscription required', undefined, {
        upgradeUrl: 'https://uluops.ai/pricing?ref=signup',
      });
      const payload = getErrorPayload(mapSdkErrorToMcp(error));
      expect(payload.upgrade_url).toBe('https://uluops.ai/pricing?ref=signup&source=mcp');
    });

    it('should degrade gracefully when details is missing', () => {
      const error = new OpsApiError(402, 'Subscription required');
      const result = mapSdkErrorToMcp(error);
      const payload = getErrorPayload(result);

      expect(payload.status).toBe(402);
      expect(payload.current_tier).toBeUndefined();
      expect(payload.rejected_definitions).toBeUndefined();
      expect(payload.upgrade_url).toBeUndefined();
      expect(getErrorText(result)).toContain('above-tier definitions');
    });

    it('should tolerate malformed definitions shape without crashing', () => {
      const error = new OpsApiError(402, 'Subscription required', undefined, {
        definitions: [
          { name: 'partial' },
          { requiredTier: 'pro' },
          { unrelated: 'field' },
        ],
        currentTier: 'free',
      });
      const text = getErrorText(mapSdkErrorToMcp(error));
      expect(text).toContain('partial (requires unknown)');
      expect(text).toContain('unknown (requires pro)');
      expect(text).toContain('unknown (requires unknown)');
    });

    it('should ignore non-array definitions and non-string fields', () => {
      const error = new OpsApiError(402, 'Subscription required', undefined, {
        definitions: 'not-an-array',
        currentTier: 42,
        upgradeUrl: { not: 'a string' },
      });
      const result = mapSdkErrorToMcp(error);
      const payload = getErrorPayload(result);

      expect(payload.status).toBe(402);
      expect(payload.current_tier).toBeUndefined();
      expect(payload.upgrade_url).toBeUndefined();
      expect(payload.rejected_definitions).toBeUndefined();
      expect(getErrorText(result)).toContain('above-tier definitions');
    });

    it('should redact credentials in 402 message text via sanitizeErrorMessage path', () => {
      // 402 path doesn't pass through sanitizeErrorMessage today, but verify the
      // structured message itself doesn't echo arbitrary error.message content
      const error = new OpsApiError(
        402,
        'Subscription required: api_key=ulr_should_not_appear',
        undefined,
        { currentTier: 'free' },
      );
      const text = getErrorText(mapSdkErrorToMcp(error));
      // The 402 branch builds a structured message and does not include error.message
      expect(text).not.toContain('ulr_should_not_appear');
      expect(text).not.toContain('api_key=');
    });
  });

  describe('402 project-limit (org cap)', () => {
    it('renders a distinct project-cap message with counts and a source-tagged upgrade url', () => {
      const error = new OpsApiError(
        402,
        'Organization has reached its project limit (3). Upgrade your plan to create more projects.',
        'PROJECT_LIMIT',
        {
          currentCount: 3,
          limit: 3,
          limitType: 'project',
          upgradeUrl: 'https://registry.uluops.ai/orgs/acme/settings/billing?source=api',
        },
      );
      const result = mapSdkErrorToMcp(error);
      const payload = getErrorPayload(result);
      const text = getErrorText(result);
      expect(text).toContain('Project limit reached');
      expect(text).toContain('3 of 3 projects');
      expect(text).toContain('source=mcp');
      expect(text).not.toContain('Subscription required');
      expect(payload.status).toBe(402);
      expect(payload.limit_type).toBe('project');
      expect(payload.current_count).toBe(3);
      expect(payload.project_limit).toBe(3);
      expect(payload.upgrade_url).toContain('source=mcp');
    });

    it('degrades gracefully when a PROJECT_LIMIT 402 carries no details', () => {
      const error = new OpsApiError(402, 'Project limit reached', 'PROJECT_LIMIT');
      const result = mapSdkErrorToMcp(error);
      const text = getErrorText(result);
      expect(text).toContain('Project limit reached');
      expect(text).not.toContain('Upgrade:');
      expect(text).not.toContain('Subscription required');
    });
  });

  describe('Zod error mapping', () => {
    // Fixtures carry `issues`, the field both zod majors have; zod 4 dropped zod 3's `.errors` alias.
    it('maps a hand-built zod 4 ZodError, which is not instanceof Error', () => {
      const built = new ZodError([{ code: 'custom', path: ['project'], message: 'Required' }]);
      expect(built instanceof Error).toBe(false);
      expect(getErrorText(mapZodErrorToMcp(built))).toContain('project: Required');
    });

    it('should map ZodError with field details', () => {
      const error = Object.assign(new Error('Validation'), {
        issues: [
          { path: ['project'], message: 'Required' },
          { path: ['limit'], message: 'Expected number' },
        ],
      });
      const result = mapZodErrorToMcp(error);
      expect(result.isError).toBe(true);
      expect(getErrorText(result)).toContain('project: Required');
      expect(getErrorText(result)).toContain('limit: Expected number');
    });

    it('should show ALL Zod errors, not just first 3', () => {
      const error = Object.assign(new Error('Validation'), {
        issues: [
          { path: ['a'], message: 'err1' },
          { path: ['b'], message: 'err2' },
          { path: ['c'], message: 'err3' },
          { path: ['d'], message: 'err4' },
        ],
      });
      const result = mapZodErrorToMcp(error);
      const text = getErrorText(result);
      expect(text).toContain('4 errors');
      expect(text).toContain('a: err1');
      expect(text).toContain('d: err4');
    });

    it('should include error count in message', () => {
      const error = Object.assign(new Error('Validation'), {
        issues: [
          { path: ['x'], message: 'bad' },
        ],
      });
      const result = mapZodErrorToMcp(error);
      expect(getErrorText(result)).toContain('1 error');
    });

    it('should include status 400 in Zod error payload', () => {
      const error = Object.assign(new Error('Validation'), {
        issues: [{ path: ['x'], message: 'bad' }],
      });
      const result = mapZodErrorToMcp(error);
      expect(getErrorPayload(result).status).toBe(400);
    });

    it('should handle non-Error input gracefully', () => {
      const result = mapZodErrorToMcp('not an error');
      expect(getErrorText(result)).toBe('Invalid input parameters');
    });
  });

  describe('org routing (spec D3/S6, D4, D14) — terminal refusals never solicit the org-less retry', () => {
    it('INSUFFICIENT_ORG_ROLE: API body verbatim, terminal, applied:false, and NOT the generic "verify the org context"', () => {
      const error = new ForbiddenError('Not applied. You are `viewer` in `acme`; this write requires `publisher`. Do not retry without `org` — an org-less retry would act on your personal org, not acme.');
      Object.assign(error as unknown as Record<string, unknown>, { code: 'INSUFFICIENT_ORG_ROLE', details: { currentRole: 'viewer', requiredRole: 'publisher', orgSlug: 'acme', applied: false } });
      const p = getErrorPayload(mapSdkErrorToMcp(error, 'save_run'));
      expect(p.status).toBe(403);
      expect(p.code).toBe('INSUFFICIENT_ORG_ROLE');
      expect(p.terminal).toBe(true);
      expect(p.applied).toBe(false);
      expect(p.org).toBe('acme');
      expect(p.error).toMatch(/^Not applied\./);
      const s = p.suggestion as string;
      expect(s).toMatch(/do NOT retry this call without `org`/);
      expect(s.toLowerCase()).not.toContain('verify the id');
      expect(s.toLowerCase()).not.toContain('verify the org context');
    });

    it('ORG_ACCESS_DENIED: terminal, forbids the org-less retry, does not suggest switching org', () => {
      const error = new ForbiddenError('You are not a member of this organization');
      Object.assign(error as unknown as Record<string, unknown>, { code: 'ORG_ACCESS_DENIED' });
      const p = getErrorPayload(mapSdkErrorToMcp(error, 'save_run'));
      expect(p.terminal).toBe(true);
      expect(p.applied).toBe(false);
      expect(p.suggestion as string).toMatch(/Do NOT retry without `org`/);
      expect((p.suggestion as string).toLowerCase()).not.toContain('verify the org context');
    });

    it('ORG_NOT_FOUND (404) and ORG_SUSPENDED (403): terminal, not applied, forbid the org-less retry (2.1.1, run #187 A6)', () => {
      const nf = new NotFoundError('Organization not found');
      Object.assign(nf as unknown as Record<string, unknown>, { code: 'ORG_NOT_FOUND' });
      const p1 = getErrorPayload(mapSdkErrorToMcp(nf, 'save_run'));
      expect(p1.status).toBe(404);
      expect(p1.terminal).toBe(true);
      expect(p1.applied).toBe(false);
      expect(p1.suggestion as string).toMatch(/Do NOT retry without `org`/);
      const su = new ForbiddenError('This organization is suspended');
      Object.assign(su as unknown as Record<string, unknown>, { code: 'ORG_SUSPENDED' });
      const p2 = getErrorPayload(mapSdkErrorToMcp(su, 'save_run'));
      expect(p2.status).toBe(403);
      expect(p2.terminal).toBe(true);
      expect(p2.applied).toBe(false);
      expect((p2.suggestion as string).toLowerCase()).not.toContain('verify the org context');
      // CONTROL: a plain 404 on a run keeps the generic, non-terminal remedy
      const plain = getErrorPayload(mapSdkErrorToMcp(new NotFoundError('Run not found'), 'get_run'));
      expect(plain.terminal).toBeUndefined();
    });

    it('PROJECT_REHOMED (410): the ONE refusal that names the org to pass, and forbids the fork', () => {
      const error = new OpsApiError(410, 'Project has been re-homed', 'PROJECT_REHOMED', { project_id: 'p1', target_org: { id: 'o2', slug: 'ulu-labs' } });
      const p = getErrorPayload(mapSdkErrorToMcp(error, 'save_run'));
      expect(p.status).toBe(410);
      expect(p.code).toBe('PROJECT_REHOMED');
      expect(p.terminal).toBe(true);
      expect(p.target_org).toBe('ulu-labs');
      expect(p.suggestion as string).toContain("org: 'ulu-labs'");
      expect(p.suggestion as string).toMatch(/Do not create a new project/);
    });

    it('CONTROL: a plain 403 with no code still gets the generic text (the new branches are code-keyed)', () => {
      const p = getErrorPayload(mapSdkErrorToMcp(new ForbiddenError('Access denied'), 'save_run'));
      expect(p.terminal).toBeUndefined();
      expect(p.suggestion as string).toContain('verify the id(s)');
    });
  });
});


describe('F20 idempotency refusals', () => {
  it.each(['UNSUPPORTED_CONTRACT', 'IDEMPOTENCY_CONTRACT_MISMATCH', 'IDEMPOTENCY_PAYLOAD_MISMATCH'])('preserves %s and prevents blind resubmission', code => {
    const error = Object.assign(new Error('Submission refused'), { code });
    const payload = getErrorPayload(mapSdkErrorToMcp(error, 'save_run'));
    expect(payload).toMatchObject({ code, terminal: true, applied: false, applicationState: 'not_applied' });
    expect(payload.suggestion).not.toContain('drop');
  });
});

describe('F16 recovery context', () => {
  it.each(['averageScore', 'allGatesPassed'])('explains finalized %s without org advice', field => {
    const error = new ForbiddenError(`Cannot rewrite ${field} on a finalized run`, 'f16-request', 'FINALIZED_RUN_FIELD_IMMUTABLE', {
      immutableField: field, applicationState: 'not_applied',
    });
    const payload = getErrorPayload(mapSdkErrorToMcp(error, 'update_run'));
    expect(payload).toMatchObject({ code: 'FINALIZED_RUN_FIELD_IMMUTABLE', immutableField: field, applicationState: 'not_applied', request_id: 'f16-request' });
    expect(payload.suggestion).toContain('telemetry');
    expect(payload.suggestion).not.toContain('org');
  });

  it('uses the foreign-key blocker instead of collision and idempotency advice', () => {
    const error = new ConflictError('Cannot delete referenced record', { reason: 'foreign_key_constraint' });
    const payload = getErrorPayload(mapSdkErrorToMcp(error, 'delete_run'));
    expect(payload.suggestion).toContain('referenced');
    expect(payload.suggestion).not.toContain('idempotency_key');
  });

  it('keeps field paths once when the API message already includes them', () => {
    const error = new ValidationError('Validation failed: name: Required', { errors: [{ path: 'name', message: 'Required' }] });
    const payload = getErrorPayload(mapSdkErrorToMcp(error, 'save_run'));
    expect((payload.error as string).match(/name: Required/g)).toHaveLength(1);
    expect(payload.field_errors).toEqual([{ path: 'name', message: 'Required' }]);
  });
});
