/**
 * @file src/generator/jsonGen.js
 * @description JSON brain file generator for BrainAI.
 *
 * Generates the `.brain/brain.json` file — a machine-readable representation
 * of the scanned codebase that tools and scripts can consume programmatically.
 *
 * The output schema provides:
 *   - Project metadata (name, version, type, language, frameworks)
 *   - Aggregate stats (files, LOC, breakdowns by language & category)
 *   - Complete file tree with per-file metadata
 *   - Dependency inventory (production + development)
 *   - Symbol table (functions, classes, exports)
 *   - Import/dependency graph
 *
 * The exported function is **pure** — it accepts a scanResult and returns
 * a plain JavaScript object. Serialization to JSON is the caller's concern.
 *
 * @module generator/jsonGen
 */

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/** BrainAI schema version stamped into every generated object. */
let SCHEMA_VERSION = '1.0.0';
try {
  const pkg = require('../../package.json');
  SCHEMA_VERSION = pkg.version || SCHEMA_VERSION;
} catch (_err) {}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Normalize a file path to forward slashes and strip leading `./`.
 *
 * @param {string} filePath
 * @returns {string}
 */
function normalizePath(filePath) {
  if (!filePath) return '';
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Safely extract a value from an object, returning a fallback if missing.
 *
 * @param {object} obj
 * @param {string} key
 * @param {*} fallback
 * @returns {*}
 */
function safeGet(obj, key, fallback) {
  if (!obj || obj[key] === undefined || obj[key] === null) return fallback;
  return obj[key];
}

/**
 * Ensure a value is an array. Wraps non-array values in a single-element
 * array; returns `[]` for null/undefined.
 *
 * @param {*} value
 * @returns {Array}
 */
function ensureArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  return [value];
}

// ─────────────────────────────────────────────────────────────────────────────
// Section builders
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build the `project` block from scanResult metadata.
 *
 * @param {object} project — raw project metadata from the scanner
 * @returns {object}
 */
function buildProjectBlock(project) {
  const p = project || {};
  return {
    name: safeGet(p, 'name', 'unknown'),
    version: safeGet(p, 'version', '0.0.0'),
    description: safeGet(p, 'description', ''),
    type: safeGet(p, 'type', null) || safeGet(p, 'projectType', 'unknown'),
    primaryLanguage: safeGet(p, 'primaryLanguage', 'unknown'),
    frameworks: ensureArray(p.frameworks),
    architecture: safeGet(p, 'architecture', 'unknown'),
    packageManager: safeGet(p, 'packageManager', 'unknown'),
  };
}

/**
 * Build the `stats` block from scanResult statistics.
 *
 * @param {object} stats — raw stats from the scanner
 * @returns {object}
 */
function buildStatsBlock(stats) {
  const s = stats || {};
  return {
    totalFiles: safeGet(s, 'totalFiles', 0),
    totalDirs: safeGet(s, 'totalDirs', 0),
    totalLOC: safeGet(s, 'totalLOC', 0),
    byLanguage: safeGet(s, 'byLanguage', {}),
    byCategory: safeGet(s, 'byCategory', {}),
  };
}

/**
 * Build the `fileTree` array from scanResult file entries.
 *
 * Each entry is normalized to a consistent shape with forward-slash paths.
 *
 * @param {object[]} fileTree — raw file tree entries from the scanner
 * @returns {object[]}
 */
function buildFileTree(fileTree) {
  return ensureArray(fileTree).map(entry => {
    const e = entry || {};
    return {
      path: normalizePath(e.path || e.filePath || ''),
      language: safeGet(e, 'language', 'unknown'),
      category: safeGet(e, 'category', 'unknown'),
      linesOfCode: safeGet(e, 'linesOfCode', 0),
      exports: ensureArray(e.exports).map(exp =>
        typeof exp === 'string' ? exp : (exp.name || String(exp))
      ),
      imports: ensureArray(e.imports).map(imp =>
        typeof imp === 'string' ? imp : (imp.source || imp.name || String(imp))
      ),
    };
  });
}

/**
 * Build the `dependencies` block.
 *
 * @param {object} dependencies — { production: [], development: [] }
 * @returns {object}
 */
function buildDependenciesBlock(dependencies) {
  const deps = dependencies || {};

  /**
   * Normalize a single dependency entry to { name, version }.
   * @param {object|string} dep
   * @returns {object}
   */
  const normalizeDep = (dep) => {
    if (typeof dep === 'string') return { name: dep, version: '*' };
    return {
      name: safeGet(dep, 'name', 'unknown'),
      version: safeGet(dep, 'version', '*'),
    };
  };

  return {
    production: ensureArray(deps.production).map(normalizeDep),
    development: ensureArray(deps.development).map(normalizeDep),
  };
}

/**
 * Build the `symbols` block by extracting functions, classes, and exports
 * from file analyses.
 *
 * @param {object[]} analyses — per-file analysis objects
 * @returns {object} — { functions: [], classes: [], exports: [] }
 */
function buildSymbolsBlock(analyses) {
  const functions = [];
  const classes = [];
  const exports = [];

  for (const analysis of ensureArray(analyses)) {
    const filePath = normalizePath(analysis.filePath || analysis.path || '');

    // ── Functions ──────────────────────────────────────────────────────
    for (const fn of ensureArray(analysis.functions)) {
      if (typeof fn === 'string') {
        functions.push({
          name: fn,
          file: filePath,
          line: null,
          params: [],
          isExported: false,
        });
        continue;
      }

      functions.push({
        name: safeGet(fn, 'name', 'anonymous'),
        file: filePath,
        line: safeGet(fn, 'line', null),
        params: ensureArray(fn.params),
        isExported: Boolean(fn.isExported),
      });
    }

    // ── Classes ────────────────────────────────────────────────────────
    for (const cls of ensureArray(analysis.classes)) {
      if (typeof cls === 'string') {
        classes.push({
          name: cls,
          file: filePath,
          extends: null,
          methods: [],
        });
        continue;
      }

      classes.push({
        name: safeGet(cls, 'name', 'UnnamedClass'),
        file: filePath,
        extends: safeGet(cls, 'extends', null),
        methods: ensureArray(cls.methods).map(m =>
          typeof m === 'string' ? m : (m.name || String(m))
        ),
      });
    }

    // ── Exports ────────────────────────────────────────────────────────
    for (const exp of ensureArray(analysis.exports)) {
      if (typeof exp === 'string') {
        exports.push({ name: exp, file: filePath, type: 'unknown' });
        continue;
      }

      exports.push({
        name: safeGet(exp, 'name', 'default'),
        file: filePath,
        type: safeGet(exp, 'type', 'unknown'),
      });
    }
  }

  return { functions, classes, exports };
}

/**
 * Build the `importGraph` block — a map of file → imported files.
 *
 * All paths are normalized to forward slashes.
 *
 * @param {object} importGraph — raw import graph from scanner
 * @returns {object}
 */
function buildImportGraph(importGraph) {
  const graph = importGraph || {};
  const result = {};

  for (const [source, targets] of Object.entries(graph)) {
    const normalizedSource = normalizePath(source);
    result[normalizedSource] = ensureArray(targets).map(normalizePath);
  }

  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main generator
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate the complete `.brain/brain.json` object.
 *
 * This is a **pure function** — it accepts a scanResult object and returns
 * a plain JavaScript object (NOT a JSON string). The caller is responsible
 * for serialization via `JSON.stringify()`.
 *
 * @param {object} scanResult — the complete scan result with shape:
 *   {
 *     project:      { name, version, description, type, primaryLanguage,
 *                     frameworks[], architecture, packageManager },
 *     stats:        { totalFiles, totalDirs, totalLOC, byLanguage, byCategory },
 *     fileTree:     [{ path, language, category, linesOfCode, exports[], imports[] }],
 *     analyses:     [{ filePath, description, exports[], imports[], functions[],
 *                      classes[] }],
 *     dependencies: { production: [{name, version}], development: [{name, version}] },
 *     importGraph:  { 'src/index.js': ['src/utils.js', ...] },
 *   }
 *
 * @returns {object} — the brain.json object ready for serialization
 */
function generateJSON(scanResult) {
  // Destructure with safe defaults so the function never throws on missing data
  const {
    project = {},
    stats = {},
    fileTree = [],
    analyses = [],
    dependencies = {},
    importGraph = {},
  } = scanResult || {};

  return {
    version: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    project: buildProjectBlock(project),
    stats: buildStatsBlock(stats),
    fileTree: buildFileTree(fileTree),
    dependencies: buildDependenciesBlock(dependencies),
    symbols: buildSymbolsBlock(analyses),
    importGraph: buildImportGraph(importGraph),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Exports
// ─────────────────────────────────────────────────────────────────────────────

module.exports = {
  generateJSON,
};
