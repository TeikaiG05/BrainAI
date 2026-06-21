'use strict';

/**
 * @module config
 * @description Configuration loader for BrainAI.
 *
 * Resolves and merges configuration from multiple sources with the following
 * precedence (highest → lowest):
 *
 * 1. `.brainai.config.json` in the project root
 * 2. `"brainai"` key inside the project's `package.json`
 * 3. Built-in {@link DEFAULT_CONFIG}
 *
 * The merge is recursive (deep), so partial overrides work naturally without
 * losing nested defaults.
 */

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Default Configuration
// ---------------------------------------------------------------------------

/**
 * Default configuration values used when no project-level overrides exist.
 *
 * @type {BrainAIConfig}
 */
const DEFAULT_CONFIG = {
  /** Directory (relative to project root) where generated output is stored */
  output: '.brain',

  /** Output format(s) to generate */
  format: ['markdown', 'json'],

  /** Skip files larger than this threshold (bytes). Default: 1 MB */
  maxFileSize: 1024 * 1024,

  /** Abort scanning after this many files to prevent runaway traversals */
  maxFiles: 10000,

  /** Additional glob patterns to ignore (merged with built-in ignores) */
  ignore: [],

  /** Explicit include patterns — files matching these bypass ignore rules */
  include: [],

  /** Maximum directory depth to traverse (Infinity = no limit) */
  depth: Infinity,

  /** Enable verbose / debug logging */
  verbose: false,

  /** File-watcher settings */
  watch: {
    /** Debounce interval in milliseconds for rapid file changes */
    debounce: 300,
    /** Keep the Node process alive while watching */
    persistent: true,
  },

  /** Source-code analysis toggles and limits */
  analysis: {
    /** Extract function declarations / expressions */
    extractFunctions: true,
    /** Extract class declarations */
    extractClasses: true,
    /** Extract import statements */
    extractImports: true,
    /** Extract export statements */
    extractExports: true,
    /** Cap the number of functions recorded per file */
    maxFunctionsPerFile: 50,
    /** Lines of surrounding context to capture around declarations */
    maxLinesPreview: 5,
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Deep-merge `source` into `target`, returning a new object.
 *
 * - Arrays in `source` **replace** those in `target` (they are not concatenated).
 * - Plain objects are merged recursively.
 * - Primitive values in `source` override those in `target`.
 *
 * Neither `target` nor `source` is mutated.
 *
 * @private
 * @param {Object} target
 * @param {Object} source
 * @returns {Object} merged result
 */
function deepMerge(target, source) {
  const result = { ...target };

  for (const key of Object.keys(source)) {
    const srcVal = source[key];
    const tgtVal = target[key];

    if (
      srcVal !== null &&
      typeof srcVal === 'object' &&
      !Array.isArray(srcVal) &&
      tgtVal !== null &&
      typeof tgtVal === 'object' &&
      !Array.isArray(tgtVal)
    ) {
      // Recurse into nested plain objects
      result[key] = deepMerge(tgtVal, srcVal);
    } else {
      result[key] = srcVal;
    }
  }

  return result;
}

/**
 * Attempt to read and parse a JSON file.
 *
 * @private
 * @param {string} filePath — absolute path to a JSON file
 * @returns {Object|null} parsed JSON, or `null` on any failure
 */
function readJsonFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    // File doesn't exist, is unreadable, or contains invalid JSON
    return null;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Return a deep copy of the default configuration.
 *
 * This is useful when callers want to start from a clean slate and apply their
 * own overrides without affecting the shared default object.
 *
 * @returns {BrainAIConfig} fresh copy of {@link DEFAULT_CONFIG}
 */
function getDefaultConfig() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

/**
 * Load the BrainAI configuration for a project.
 *
 * Resolution order:
 * 1. Read `.brainai.config.json` in `projectRoot`.
 * 2. If that file does not exist, look for a `"brainai"` key inside
 *    `projectRoot/package.json`.
 * 3. Deep-merge whichever overrides were found into the built-in defaults.
 *
 * If neither override source is found the function returns the defaults —
 * it never throws.
 *
 * @param {string} projectRoot — absolute path to the project root directory
 * @returns {BrainAIConfig} fully resolved configuration object
 * @throws {TypeError} if `projectRoot` is not a non-empty string
 *
 * @example
 *   const config = loadConfig('/home/user/my-project');
 *   console.log(config.maxFileSize); // 1048576 (default, unless overridden)
 */
function loadConfig(projectRoot, configPath) {
  if (!projectRoot || typeof projectRoot !== 'string') {
    throw new TypeError('projectRoot must be a non-empty string');
  }

  const defaults = getDefaultConfig();
  let overrides = null;

  // ── 1. Try explicit config path if provided ──────────────────────────
  if (configPath) {
    const resolvedPath = path.resolve(projectRoot, configPath);
    overrides = readJsonFile(resolvedPath);
  }

  // ── 2. Try .brainai.config.json ──────────────────────────────────────
  if (!overrides) {
    const configFilePath = path.join(projectRoot, '.brainai.config.json');
    overrides = readJsonFile(configFilePath);
  }

  // ── 3. Fallback to package.json "brainai" key ────────────────────────
  if (!overrides) {
    const packageJsonPath = path.join(projectRoot, 'package.json');
    const packageJson = readJsonFile(packageJsonPath);

    if (packageJson && packageJson.brainai && typeof packageJson.brainai === 'object') {
      overrides = packageJson.brainai;
    }
  }

  // ── 4. Return merged configuration ───────────────────────────────────
  if (overrides) {
    const merged = deepMerge(defaults, overrides);
    // In case the user specified formats (plural) instead of format (singular)
    if (merged.formats && !merged.format) {
      merged.format = merged.formats;
    }
    return merged;
  }

  return defaults;
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  DEFAULT_CONFIG,
  getDefaultConfig,
  loadConfig,
};
