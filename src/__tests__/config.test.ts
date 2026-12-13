/**
 * Configuration Tests
 *
 * Tests for configuration loading and validation.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadConfig, validateConfig } from '../config/index.js';

describe('config', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    // Clear relevant env vars
    delete process.env.ULUOPS_BASE_URL;
    delete process.env.ULUOPS_API_KEY;
    delete process.env.ULUOPS_TRACKER_TIMEOUT;
    delete process.env.ULUOPS_TRACKER_RETRIES;
    delete process.env.ULUOPS_BASE_URL;
    delete process.env.ULUOPS_API_KEY;
    delete process.env.LOG_LEVEL;
    delete process.env.ENABLE_FILE_LOGGING;
    delete process.env.LOG_DIR;
    delete process.env.VERBOSE_LOGGING;
    delete process.env.LOG_PERFORMANCE_METRICS;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('loadConfig', () => {
    it('should pass through ULUOPS_BASE_URL when explicitly set', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';

      const { config } = loadConfig();

      expect(config.api.baseUrl).toBe('https://api.example.com');
    });

    it('should leave baseUrl undefined when ULUOPS_BASE_URL is unset (SDK resolves default)', () => {
      const { config } = loadConfig();
      expect(config.api.baseUrl).toBeUndefined();
    });

    it('should use default timeout if not specified', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';

      const { config } = loadConfig();

      expect(config.api.timeout).toBe(30000);
    });

    it('should parse custom timeout from env', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ULUOPS_TRACKER_TIMEOUT = '60000';

      const { config } = loadConfig();

      expect(config.api.timeout).toBe(60000);
    });

    it('should parse retries from env', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ULUOPS_TRACKER_RETRIES = '5';

      const { config } = loadConfig();

      expect(config.api.retries).toBe(5);
    });

    it('should use default retries if not specified', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';

      const { config } = loadConfig();

      expect(config.api.retries).toBe(3);
    });

    it('should load API key from env', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ULUOPS_API_KEY = 'secret-key';

      const { config } = loadConfig();

      expect(config.api.apiKey).toBe('secret-key');
    });

    it('should load security config with defaults', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';

      const { config } = loadConfig();

      expect(config.security.logLevel).toBe('info');
      expect(config.security.enableLogging).toBe(false);
      expect(config.security.verboseLogging).toBe(false);
      expect(config.security.logPerformanceMetrics).toBe(false);
    });

    it('should parse log level from env', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.LOG_LEVEL = 'debug';

      const { config } = loadConfig();

      expect(config.security.logLevel).toBe('debug');
    });

    it('should use default log level if invalid', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.LOG_LEVEL = 'invalid';

      const { config } = loadConfig();

      expect(config.security.logLevel).toBe('info');
    });

    it('should parse enable logging from env', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ENABLE_FILE_LOGGING = 'true';

      const { config } = loadConfig();

      expect(config.security.enableLogging).toBe(true);
    });

    it('should parse enable logging with "1" value', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ENABLE_FILE_LOGGING = '1';

      const { config } = loadConfig();

      expect(config.security.enableLogging).toBe(true);
    });

    it('should load log directory from env', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.LOG_DIR = '/var/log/tracker';

      const { config } = loadConfig();

      expect(config.security.logDir).toBe('/var/log/tracker');
    });

    it('should return no warnings', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ULUOPS_API_KEY = 'my-key';

      const { warnings } = loadConfig();

      expect(warnings).toHaveLength(0);
    });

  });

  describe('validateConfig', () => {
    it('should pass for valid config', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ULUOPS_API_KEY = 'ulr_test_api_key_for_unit_tests';

      const { config } = loadConfig();

      expect(() => validateConfig(config)).not.toThrow();
    });

    it('should throw when ULUOPS_API_KEY is missing the ulr_ prefix', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ULUOPS_API_KEY = 'wrong_prefix_abcdef1234567890';

      const { config } = loadConfig();

      expect(() => validateConfig(config)).toThrow(/must start with "ulr_"/);
    });

    it('should throw when ULUOPS_API_KEY is too short', () => {
      process.env.ULUOPS_BASE_URL = 'https://api.example.com';
      process.env.ULUOPS_API_KEY = 'ulr_short';

      const { config } = loadConfig();

      expect(() => validateConfig(config)).toThrow(/must start with "ulr_"/);
    });

    it('should throw for invalid URL format', () => {
      const config = {
        api: {
          baseUrl: 'not-a-valid-url',
          timeout: 30000,
          retries: 3,
        },
        security: {
          logLevel: 'info' as const,
          enableLogging: false,
          verboseLogging: true,
          logPerformanceMetrics: true,
        },
      };

      expect(() => validateConfig(config)).toThrow('Invalid API URL');
    });

    it('should throw for zero timeout', () => {
      const config = {
        api: {
          baseUrl: 'https://api.example.com',
          apiKey: 'ulr_test_api_key_for_unit_tests',
          timeout: 0,
          retries: 3,
        },
        security: {
          logLevel: 'info' as const,
          enableLogging: false,
          verboseLogging: true,
          logPerformanceMetrics: true,
        },
      };

      expect(() => validateConfig(config)).toThrow('ULUOPS_TRACKER_TIMEOUT must be a positive number');
    });

    it('should throw for negative timeout', () => {
      const config = {
        api: {
          baseUrl: 'https://api.example.com',
          apiKey: 'ulr_test_api_key_for_unit_tests',
          timeout: -1000,
          retries: 3,
        },
        security: {
          logLevel: 'info' as const,
          enableLogging: false,
          verboseLogging: true,
          logPerformanceMetrics: true,
        },
      };

      expect(() => validateConfig(config)).toThrow('ULUOPS_TRACKER_TIMEOUT must be a positive number');
    });

    it.each([2_147_483_648, Number.NaN, Number.POSITIVE_INFINITY])('should throw for timeout %s (setTimeout would run it as 1 ms)', (timeout) => {
      const config = {
        api: { baseUrl: 'https://api.example.com', apiKey: 'ulr_test_api_key_for_unit_tests', timeout, retries: 3 },
        security: { logLevel: 'info' as const, enableLogging: false, verboseLogging: true, logPerformanceMetrics: true },
      };
      expect(() => validateConfig(config)).toThrow('ULUOPS_TRACKER_TIMEOUT must be a positive number of milliseconds, at most 2147483647');
    });

    it('should accept the largest timeout setTimeout honours', () => {
      const config = {
        api: { baseUrl: 'https://api.example.com', apiKey: 'ulr_test_api_key_for_unit_tests', timeout: 2_147_483_647, retries: 3 },
        security: { logLevel: 'info' as const, enableLogging: false, verboseLogging: true, logPerformanceMetrics: true },
      };
      expect(() => validateConfig(config)).not.toThrow();
    });

    it('should throw for negative retries', () => {
      const config = {
        api: {
          baseUrl: 'https://api.example.com',
          apiKey: 'ulr_test_api_key_for_unit_tests',
          timeout: 30000,
          retries: -1,
        },
        security: {
          logLevel: 'info' as const,
          enableLogging: false,
          verboseLogging: true,
          logPerformanceMetrics: true,
        },
      };

      expect(() => validateConfig(config)).toThrow('ULUOPS_TRACKER_RETRIES must be a non-negative number');
    });

    it('should throw for missing API key', () => {
      const config = {
        api: {
          baseUrl: 'https://api.example.com',
          timeout: 30000,
          retries: 3,
        },
        security: {
          logLevel: 'info' as const,
          enableLogging: false,
          verboseLogging: true,
          logPerformanceMetrics: true,
        },
      };

      expect(() => validateConfig(config)).toThrow('API key is required');
    });

    it('should throw for empty API key', () => {
      const config = {
        api: {
          baseUrl: 'https://api.example.com',
          apiKey: '',
          timeout: 30000,
          retries: 3,
        },
        security: {
          logLevel: 'info' as const,
          enableLogging: false,
          verboseLogging: true,
          logPerformanceMetrics: true,
        },
      };

      expect(() => validateConfig(config)).toThrow('API key is required');
    });

    it('should allow zero retries', () => {
      const config = {
        api: {
          baseUrl: 'https://api.example.com',
          apiKey: 'ulr_test_api_key_for_unit_tests',
          timeout: 30000,
          retries: 0,
        },
        security: {
          logLevel: 'info' as const,
          enableLogging: false,
          verboseLogging: true,
          logPerformanceMetrics: true,
        },
      };

      expect(() => validateConfig(config)).not.toThrow();
    });
  });
});
