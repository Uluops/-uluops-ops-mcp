/**
 * Main Entry Point Tests
 *
 * Tests for src/index.ts startup sequence, error handlers, and configuration.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MESSAGE_LIMITS } from '../config/message-limits.js';

// Store original process.on (binding required for proper restoration)
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalOn = process.on;

describe('Main Entry Point', () => {
  const mockConfig = {
    api: {
      baseUrl: 'http://localhost:3001/api',
      apiKey: 'ulr_test-api-key-for-unit-tests',
      timeout: 30000,
      retries: 3,
    },
    security: {
      logLevel: 'info',
      enableLogging: false,
      verboseLogging: false,
      logPerformanceMetrics: false,
      logDir: '/tmp/logs',
    },
  };

  let processOnHandlers: Map<string, (...args: unknown[]) => void>;
  let mockLoggerInstance: {
    info: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    debug: ReturnType<typeof vi.fn>;
  };
  let mockServerInstance: {
    connect: ReturnType<typeof vi.fn>;
    tool: ReturnType<typeof vi.fn>;
    resource: ReturnType<typeof vi.fn>;
  };
  // Shared mocks for failure-mode injection. Per-test failure cases override
  // these (mockRejectedValueOnce / mockImplementationOnce) rather than
  // re-doMock'ing the same module, which races the beforeEach doMock
  // (last-write-wins is nondeterministic → the no-op mock sometimes won and
  // main() resolved instead of rejecting). See PRA-FRA flaky-test fix.
  let mockServerCreate: ReturnType<typeof vi.fn>;
  let mockValidateConfig: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();

    // Capture process.on handlers
    processOnHandlers = new Map();
    process.on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      processOnHandlers.set(event, handler);
      return process;
    }) as typeof process.on;

    // Mock process.exit using spyOn for type safety
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    // Create fresh mock instances
    mockLoggerInstance = {
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    };

    mockServerInstance = {
      connect: vi.fn().mockResolvedValue(undefined),
      tool: vi.fn(),
      registerResource: vi.fn(),
    };

    mockServerCreate = vi.fn().mockResolvedValue(mockServerInstance);
    mockValidateConfig = vi.fn();

    // Setup mocks before importing index.js
    vi.doMock('../config/index.js', () => ({
      loadConfig: vi.fn().mockReturnValue({ config: mockConfig, warnings: [] }),
      validateConfig: mockValidateConfig,
      apiKeyFingerprint: vi.fn().mockReturnValue('ulr_…tsts'),
    }));

    vi.doMock('../utils/logger.js', () => ({
      createLogger: vi.fn().mockReturnValue(mockLoggerInstance),
    }));

    vi.doMock('@uluops/ops-sdk', () => ({
      OpsClient: vi.fn().mockImplementation(() => ({
        projects: { listIssues: vi.fn() },
        issues: { search: vi.fn() },
        runs: { save: vi.fn() },
        analytics: { getByMetric: vi.fn() },
        taxonomy: { get: vi.fn() },
      })),
    }));

    vi.doMock('mcp-secure-server', () => ({
      SecureMcpServer: {
        create: mockServerCreate,
      },
    }));

    vi.doMock('@modelcontextprotocol/sdk/server/stdio.js', () => ({
      StdioServerTransport: vi.fn().mockImplementation(() => ({})),
    }));

    vi.doMock('../tools/index.js', () => ({
      registerAllTools: vi.fn(),
    }));

    vi.doMock('../resources/index.js', () => ({
      registerAllResources: vi.fn(),
    }));
  });

  afterEach(() => {
    // Restore original process.on (process.exit restored by vi.restoreAllMocks)
    process.on = originalOn;
    vi.restoreAllMocks();
  });

  describe('ULUOPS_ALLOW_DESTRUCTIVE boot handling (spec v0.2.0 D1)', () => {
    const api = mockConfig.api as Record<string, unknown>;
    afterEach(() => { delete api['destructive']; });
    const destructiveWarned = (): boolean =>
      mockLoggerInstance.warn.mock.calls.some((c) => String(c[0]).includes('ULUOPS_ALLOW_DESTRUCTIVE is not set'));

    it('unset (default): warns at boot and says how to disable; the mode is in the start record', async () => {
      api['destructive'] = 'default';
      const { main } = await import('../index.js');
      await main();
      expect(destructiveWarned()).toBe(true);
      expect(mockLoggerInstance.info).toHaveBeenCalledWith(
        'Starting @uluops/ops-mcp server',
        expect.objectContaining({ destructive: 'default' }),
      );
    });

    it('control: explicitly armed or disarmed does not warn', async () => {
      for (const m of ['armed', 'disarmed']) {
        mockLoggerInstance.warn.mockClear();
        api['destructive'] = m;
        vi.resetModules();
        const { main } = await import('../index.js');
        await main();
        expect(destructiveWarned(), m).toBe(false);
      }
    });

    it('the mode reaches the gate', async () => {
      api['destructive'] = 'disarmed';
      const { main } = await import('../index.js');
      await main();
      const { getDestructiveMode } = await import('../utils/destructive-gate.js');
      expect(getDestructiveMode()).toBe('disarmed');
    });
  });

  describe('an unresolvable workspace org default is a WARN at boot (consumer-validate run #18, dx #4)', () => {
    const slugWarned = (): boolean =>
      mockLoggerInstance.warn.mock.calls.some((c) => String(c[0]).includes('default org could not be resolved'));
    const withRealResolver = (): void => {
      vi.doMock('@uluops/ops-sdk', async () => ({
        ...(await vi.importActual<Record<string, unknown>>('@uluops/ops-sdk')),
        OpsClient: vi.fn().mockImplementation(() => ({})),
      }));
    };
    afterEach(() => { delete process.env['ULUOPS_ORG_SLUG']; });

    it('an invalid ULUOPS_ORG_SLUG warns, names the cause, and boot continues', async () => {
      process.env['ULUOPS_ORG_SLUG'] = 'Bad Slug!';
      withRealResolver();
      const { main } = await import('../index.js');
      await main();
      expect(slugWarned()).toBe(true);
      const msg = String(mockLoggerInstance.warn.mock.calls.find((c) => String(c[0]).includes('default org could not be resolved'))?.[0]);
      expect(msg).toContain('ULUOPS_ORG_SLUG');
      expect(mockServerInstance.connect).toHaveBeenCalled();
    });

    it('control: a valid slug does not warn', async () => {
      process.env['ULUOPS_ORG_SLUG'] = 'ulu-labs';
      withRealResolver();
      const { main } = await import('../index.js');
      await main();
      expect(slugWarned()).toBe(false);
    });
  });

  describe('main() function', () => {
    it('should execute full startup sequence', async () => {
      const { main } = await import('../index.js');
      const { loadConfig, validateConfig } = await import('../config/index.js');
      const { createLogger } = await import('../utils/logger.js');
      const { OpsClient } = await import('@uluops/ops-sdk');
      const { SecureMcpServer } = await import('mcp-secure-server');
      const { registerAllTools } = await import('../tools/index.js');
      const { registerAllResources } = await import('../resources/index.js');

      await main();

      // Verify configuration was loaded and validated
      expect(loadConfig).toHaveBeenCalled();
      expect(validateConfig).toHaveBeenCalledWith(mockConfig);

      // Verify logger was created
      expect(createLogger).toHaveBeenCalledWith({
        level: 'info',
        enableFileLogging: false,
        logDir: '/tmp/logs',
      });

      // Verify SDK client was created
      expect(OpsClient).toHaveBeenCalledWith({
        baseUrl: 'http://localhost:3001/api',
        apiKey: 'ulr_test-api-key-for-unit-tests',
        timeout: 30000,
        retries: 3,
      });

      // Verify MCP server was created
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(SecureMcpServer.create).toHaveBeenCalled();

      // Verify tools and resources were registered
      expect(registerAllTools).toHaveBeenCalled();
      expect(registerAllResources).toHaveBeenCalled();

      // Verify server connected
      expect(mockServerInstance.connect).toHaveBeenCalled();
    });

    it('should log startup and ready messages', async () => {
      const { main } = await import('../index.js');

      await main();

      expect(mockLoggerInstance.info).toHaveBeenCalledWith(
        'Starting @uluops/ops-mcp server',
        expect.objectContaining({
          apiUrl: 'http://localhost:3001/api',
        })
      );

      // The tool inventory is DERIVED from recorded registrations (the
      // hand-maintained grouping drifted to 48/51 before being removed).
      // registerAllTools is MOCKED here, so the recorded list is legitimately
      // empty — assert the derived shape only; the real-name coverage lives in
      // the registration/integration tests, where registration actually runs.
      expect(mockLoggerInstance.info).toHaveBeenCalledWith(
        'MCP server connected and ready',
        expect.objectContaining({
          toolCount: expect.any(Number),
          tools: expect.any(Array),
          resources: expect.any(Array),
        })
      );
    });

    it('should throw when config validation fails', async () => {
      mockValidateConfig.mockImplementationOnce(() => {
        throw new Error('Invalid config');
      });

      const { main } = await import('../index.js');
      await expect(main()).rejects.toThrow('Invalid config');
    });

    it('should throw when server creation fails', async () => {
      mockServerCreate.mockRejectedValueOnce(new Error('Server creation failed'));

      const { main } = await import('../index.js');
      await expect(main()).rejects.toThrow('Server creation failed');
    });

    it('should throw when server connection fails', async () => {
      mockServerInstance.connect.mockRejectedValueOnce(
        new Error('Connection failed')
      );

      const { main } = await import('../index.js');
      await expect(main()).rejects.toThrow('Connection failed');
    });
  });

  describe('Signal Handlers', () => {
    it('should register SIGINT handler', async () => {
      const { main } = await import('../index.js');
      await main();

      expect(processOnHandlers.has('SIGINT')).toBe(true);
    });

    it('should register SIGTERM handler', async () => {
      const { main } = await import('../index.js');
      await main();

      expect(processOnHandlers.has('SIGTERM')).toBe(true);
    });

    it('should exit gracefully on SIGINT', async () => {
      const { main } = await import('../index.js');
      await main();

      const sigintHandler = processOnHandlers.get('SIGINT');
      expect(sigintHandler).toBeDefined();

      if (sigintHandler) {
        sigintHandler();
      }

      expect(mockLoggerInstance.info).toHaveBeenCalledWith(
        'Received SIGINT, shutting down gracefully'
      );
      // eslint-disable-next-line @typescript-eslint/unbound-method -- mocked process.exit is tested
      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(0);
    });

    it('should exit gracefully on SIGTERM', async () => {
      const { main } = await import('../index.js');
      await main();

      const sigtermHandler = processOnHandlers.get('SIGTERM');
      expect(sigtermHandler).toBeDefined();

      if (sigtermHandler) {
        sigtermHandler();
      }

      expect(mockLoggerInstance.info).toHaveBeenCalledWith(
        'Received SIGTERM, shutting down gracefully'
      );
      // eslint-disable-next-line @typescript-eslint/unbound-method -- mocked process.exit is tested
      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(0);
    });
  });

  describe('Error Handlers', () => {
    it('should register uncaughtException handler', async () => {
      const { main } = await import('../index.js');
      await main();

      expect(processOnHandlers.has('uncaughtException')).toBe(true);
    });

    it('should register unhandledRejection handler', async () => {
      const { main } = await import('../index.js');
      await main();

      expect(processOnHandlers.has('unhandledRejection')).toBe(true);
    });

    it('should log and exit on uncaughtException', async () => {
      const { main } = await import('../index.js');
      await main();

      const handler = processOnHandlers.get('uncaughtException');
      expect(handler).toBeDefined();

      if (handler) {
        const error = new Error('Test uncaught exception');
        handler(error);
      }

      expect(mockLoggerInstance.error).toHaveBeenCalledWith('Uncaught exception', {
        error: 'Test uncaught exception',
        stack: expect.any(String),
      });
      // eslint-disable-next-line @typescript-eslint/unbound-method -- mocked process.exit is tested
      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(1);
    });

    it('should log and exit on unhandledRejection', async () => {
      const { main } = await import('../index.js');
      await main();

      const handler = processOnHandlers.get('unhandledRejection');
      expect(handler).toBeDefined();

      if (handler) {
        handler('Promise rejection reason');
      }

      expect(mockLoggerInstance.error).toHaveBeenCalledWith('Unhandled rejection', {
        reason: 'Promise rejection reason',
      });
      // eslint-disable-next-line @typescript-eslint/unbound-method -- mocked process.exit is tested
      expect(vi.mocked(process.exit)).toHaveBeenCalledWith(1);
    });
  });

  describe('MCP Server Configuration', () => {
    it('should create server with correct security settings', async () => {
      const { main } = await import('../index.js');
      const { SecureMcpServer } = await import('mcp-secure-server');

      await main();

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(SecureMcpServer.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '@uluops/ops-mcp',
        }),
        expect.objectContaining({
          toolPoliciesPath: expect.stringMatching(/tool-policies\.json$/),
          securityLevel: 'basic',
          maxRequestsPerMinute: 120,
          ...MESSAGE_LIMITS,
          burstThreshold: 15,
          burstWindowMs: 5000,
          automationDetection: { enabled: false },
        })
      );
    });

    it('should configure default write policy', async () => {
      const { main } = await import('../index.js');
      const { SecureMcpServer } = await import('mcp-secure-server');

      await main();

      // eslint-disable-next-line @typescript-eslint/unbound-method
      const [, options] = vi.mocked(SecureMcpServer.create).mock.calls[0];
      expect(options.defaultPolicy).toEqual({
        allowWrites: true,
        allowNetwork: true,
      });
    });

    it('should configure resource policy for validation scheme', async () => {
      const { main } = await import('../index.js');
      const { SecureMcpServer } = await import('mcp-secure-server');

      await main();

      // eslint-disable-next-line @typescript-eslint/unbound-method
      const [, options] = vi.mocked(SecureMcpServer.create).mock.calls[0];
      expect(options.resourcePolicy).toEqual({
        allowedSchemes: ['validation'],
      });
    });
  });

  describe('Module Exports', () => {
    it('should export main function', async () => {
      const module = await import('../index.js');
      expect(module.main).toBeDefined();
      expect(typeof module.main).toBe('function');
    });
  });
});

describe('Tool Registry Integration', () => {
  it('should export toolRegistry from config', async () => {
    const { toolRegistry } = await import('../config/tool-registry.js');
    expect(toolRegistry).toBeDefined();
    expect(Array.isArray(toolRegistry)).toBe(true);
  });

  it('should have 55 tools registered', async () => {
    const { toolRegistry } = await import('../config/tool-registry.js');
    expect(toolRegistry.length).toBe(55);
  });
});
