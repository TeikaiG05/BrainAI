/**
 * @file fileDiscovery.js
 * @description Recursive file walker with smart ignore-pattern support.
 *
 * Walks a project directory tree, respects `.brainignore` / `.gitignore`
 * patterns (plus a set of hardcoded defaults), and returns a structured
 * inventory of every discovered file — classified by language, category,
 * and test status.
 *
 * Pattern matching is implemented from scratch (no minimatch / ignore libs)
 * to keep the dependency footprint minimal.  It covers the most common
 * gitignore syntax: glob stars, double-star directory wildcards, negation,
 * directory-only markers, and comment lines.
 *
 * @module scanner/fileDiscovery
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { getLanguage, isSourceFile, getCategory } = require('../utils/languages');
const { loadConfig } = require('../utils/config');

// ────────────────────────────────────────────────────────────────────────────
// Default ignore patterns — these are always active regardless of user config
// ────────────────────────────────────────────────────────────────────────────

const DEFAULT_IGNORE = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '__pycache__',
  '.venv',
  'venv',
  'vendor',
  '.brain',
  'coverage',
  '.nyc_output',
  '.cache',
  '.temp',
  '.tmp',
  '.next',
  '.nuxt',
];

// ────────────────────────────────────────────────────────────────────────────
// Gitignore-style pattern matcher (built-in, no external libs)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Convert a single gitignore-style glob pattern into a RegExp.
 *
 * Supported syntax:
 *   *      — matches anything except path separators
 *   **     — matches zero or more directories (including nested)
 *   ?      — matches a single non-separator character
 *   [abc]  — character class (passed through verbatim)
 *   !pat   — negation  (handled at the caller level, not here)
 *   pat/   — directory-only match (trailing slash stripped, flag returned)
 *
 * @param   {string}  pattern  Raw gitignore pattern line (trimmed, no comment)
 * @returns {{ regex: RegExp, negated: boolean, dirOnly: boolean }}
 */
function compilePattern(pattern) {
  let negated = false;
  let dirOnly = false;

  // Handle negation prefix
  if (pattern.startsWith('!')) {
    negated = true;
    pattern = pattern.slice(1);
  }

  // Handle directory-only suffix
  if (pattern.endsWith('/')) {
    dirOnly = true;
    pattern = pattern.slice(0, -1);
  }

  // If the pattern contains no slash it should match against the basename
  // anywhere in the tree.  If it contains a slash it is anchored to the root.
  const hasSlash = pattern.includes('/');

  // Build regex string from the glob
  let regexStr = globToRegex(pattern);

  if (!hasSlash) {
    // Match the pattern against any path component (basename match)
    // Allow the pattern to appear at any depth
    regexStr = '(?:^|/)' + regexStr + '(?:/|$)';
  } else {
    // Anchored: must match from the start of the relative path
    if (!pattern.startsWith('/')) {
      // Pattern without leading slash — still anchored at root in gitignore
      regexStr = '^' + regexStr + '(?:/|$)';
    } else {
      regexStr = '^' + regexStr + '(?:/|$)';
    }
  }

  return {
    regex: new RegExp(regexStr),
    negated,
    dirOnly,
  };
}

/**
 * Convert a glob string (no negation / dir markers) into a regex source string.
 *
 * @param   {string} glob
 * @returns {string} RegExp source (without anchors)
 */
function globToRegex(glob) {
  // Remove leading slash — we handle anchoring outside
  if (glob.startsWith('/')) {
    glob = glob.slice(1);
  }

  let result = '';
  let i = 0;
  const len = glob.length;

  while (i < len) {
    const ch = glob[i];

    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // ** — match zero or more path segments
        if (glob[i + 2] === '/') {
          result += '(?:.+/)?'; // **/ — zero or more dirs followed by /
          i += 3;
        } else {
          result += '.*'; // ** at end — match everything remaining
          i += 2;
        }
      } else {
        // Single * — match anything except /
        result += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      result += '[^/]';
      i += 1;
    } else if (ch === '[') {
      // Pass through character classes verbatim until closing ]
      const close = glob.indexOf(']', i + 1);
      if (close === -1) {
        result += '\\[';
        i += 1;
      } else {
        result += glob.slice(i, close + 1);
        i = close + 1;
      }
    } else if (ch === '.') {
      result += '\\.';
      i += 1;
    } else if (ch === '\\') {
      // Escaped character
      if (i + 1 < len) {
        result += '\\' + glob[i + 1];
        i += 2;
      } else {
        result += '\\\\';
        i += 1;
      }
    } else if ('+()^${}|'.includes(ch)) {
      // Escape other regex meta-characters
      result += '\\' + ch;
      i += 1;
    } else {
      result += ch;
      i += 1;
    }
  }

  return result;
}

/**
 * Parse an ignore file's raw text into an array of compiled pattern objects.
 *
 * @param   {string} content  File contents (UTF-8)
 * @returns {Array<{ regex: RegExp, negated: boolean, dirOnly: boolean }>}
 */
function parseIgnoreFile(content) {
  const patterns = [];

  const lines = content.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();

    // Skip blank lines and comments
    if (!line || line.startsWith('#')) continue;

    try {
      patterns.push(compilePattern(line));
    } catch (_err) {
      // Silently skip malformed patterns
    }
  }

  return patterns;
}

/**
 * Check whether a relative path is ignored by the given pattern list.
 *
 * The algorithm mirrors gitignore semantics: later rules override earlier
 * ones, and negated rules (!) can un-ignore a previously matched path.
 *
 * @param   {string}  relPath   Forward-slash relative path from project root
 * @param   {boolean} isDir     Whether the path refers to a directory
 * @param   {Array}   patterns  Compiled pattern array
 * @returns {boolean} `true` if the path should be ignored
 */
function isIgnored(relPath, isDir, patterns) {
  let ignored = false;

  for (const pat of patterns) {
    // Directory-only patterns should only match directories
    if (pat.dirOnly && !isDir) continue;

    if (pat.regex.test(relPath)) {
      ignored = !pat.negated;
    }
  }

  return ignored;
}

// ────────────────────────────────────────────────────────────────────────────
// Public API — loading ignore patterns
// ────────────────────────────────────────────────────────────────────────────

/**
 * Load ignore patterns from `.brainignore`, `.gitignore`, and the hardcoded
 * default list.  `.brainignore` takes priority; `.gitignore` is used as a
 * fallback when `.brainignore` is absent.
 *
 * @param   {string} rootDir  Absolute path to the project root
 * @returns {Array<{ regex: RegExp, negated: boolean, dirOnly: boolean }>}
 */
function loadIgnorePatterns(rootDir) {
  // Start with the hardcoded defaults (always active)
  const defaultContent = DEFAULT_IGNORE.map((d) => d + '/').join('\n');
  const patterns = parseIgnoreFile(defaultContent);

  // Try .brainignore first, then fall back to .gitignore
  const brainIgnorePath = path.join(rootDir, '.brainignore');
  const gitIgnorePath = path.join(rootDir, '.gitignore');

  let loaded = false;

  if (fs.existsSync(brainIgnorePath)) {
    try {
      const content = fs.readFileSync(brainIgnorePath, 'utf-8');
      patterns.push(...parseIgnoreFile(content));
      loaded = true;
    } catch (_err) {
      // Fall through to .gitignore
    }
  }

  if (!loaded && fs.existsSync(gitIgnorePath)) {
    try {
      const content = fs.readFileSync(gitIgnorePath, 'utf-8');
      patterns.push(...parseIgnoreFile(content));
    } catch (_err) {
      // Ignore read errors — defaults are still in place
    }
  }

  return patterns;
}

// ────────────────────────────────────────────────────────────────────────────
// Test-file detection
// ────────────────────────────────────────────────────────────────────────────

/** Regex patterns that identify test / spec files by path or filename. */
const TEST_PATH_PATTERNS = [
  /[/\\]tests?[/\\]/i,
  /[/\\]__tests__[/\\]/i,
  /[/\\]spec[/\\]/i,
  /\.test\.[^.]+$/i,
  /\.spec\.[^.]+$/i,
];

/**
 * Determine whether a file path looks like a test / spec file.
 *
 * @param   {string}  relPath  Forward-slash relative path
 * @returns {boolean}
 */
function isTestFile(relPath) {
  return TEST_PATH_PATTERNS.some((re) => re.test(relPath));
}

// ────────────────────────────────────────────────────────────────────────────
// Recursive directory walker
// ────────────────────────────────────────────────────────────────────────────

/**
 * Recursively walk `dir`, collecting files and directory paths while
 * respecting the compiled ignore patterns.
 *
 * @param   {string} dir          Absolute path of the directory to walk
 * @param   {string} rootDir      Absolute path of the project root
 * @param   {Array}  patterns     Compiled ignore patterns
 * @param   {Array}  fileList     Accumulator — discovered file descriptors
 * @param   {Array}  dirList      Accumulator — discovered directory rel-paths
 * @param   {number} maxFileSize  Skip files larger than this (bytes, 0 = no limit)
 */
function walkDirectory(dir, rootDir, patterns, fileList, dirList, maxFileSize) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // Permission denied or similar — skip silently
    return;
  }

  for (const entry of entries) {
    const absolutePath = path.join(dir, entry.name);
    // Normalise to forward slashes for consistent pattern matching
    const relPath = path.relative(rootDir, absolutePath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      // Check ignore rules for directories
      if (isIgnored(relPath, true, patterns)) continue;

      dirList.push(relPath);
      walkDirectory(absolutePath, rootDir, patterns, fileList, dirList, maxFileSize);
    } else if (entry.isFile()) {
      // Check ignore rules for files
      if (isIgnored(relPath, false, patterns)) continue;

      // Stat the file for size
      let stat;
      try {
        stat = fs.statSync(absolutePath);
      } catch (_err) {
        continue;
      }

      // Optionally skip oversized files
      if (maxFileSize > 0 && stat.size > maxFileSize) continue;

      const ext = path.extname(entry.name).toLowerCase();
      const langInfo = getLanguage(absolutePath);
      const category = getCategory(absolutePath);

      fileList.push({
        path: relPath,
        absolutePath: absolutePath,
        ext,
        language: langInfo ? langInfo.name : 'Unknown',
        category: category || 'other',
        size: stat.size,
        isTest: isTestFile(relPath),
      });
    }
    // Symlinks and other entry types are intentionally skipped
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Public API — main discovery function
// ────────────────────────────────────────────────────────────────────────────

/**
 * Discover all relevant files in a project directory.
 *
 * @param   {string}  rootDir  Absolute path to the project root
 * @param   {object}  [config] Optional configuration overrides
 * @param   {number}  [config.maxFileSize=0]        Max file size in bytes (0 = unlimited)
 * @param   {Array}   [config.extraIgnorePatterns]   Additional raw ignore patterns
 * @returns {Promise<{
 *   files: Array<{
 *     path: string,
 *     absolutePath: string,
 *     ext: string,
 *     language: string,
 *     category: string,
 *     size: number,
 *     isTest: boolean
 *   }>,
 *   directories: string[],
 *   stats: {
 *     totalFiles: number,
 *     totalDirs: number,
 *     byLanguage: Record<string, number>,
 *     byCategory: Record<string, number>
 *   }
 * }>}
 */
async function discoverFiles(rootDir, config) {
  // Resolve to absolute path
  rootDir = path.resolve(rootDir);

  // Load project configuration if none provided
  if (!config) {
    try {
      config = loadConfig(rootDir);
    } catch (_err) {
      config = {};
    }
  }

  // Compile ignore patterns
  const patterns = loadIgnorePatterns(rootDir);

  // Append any extra patterns from config
  if (config.extraIgnorePatterns && Array.isArray(config.extraIgnorePatterns)) {
    const extra = config.extraIgnorePatterns.map((p) => p).join('\n');
    patterns.push(...parseIgnoreFile(extra));
  }

  // Max file size threshold (default: no limit)
  const maxFileSize = config.maxFileSize || 0;

  // Walk the tree
  const fileList = [];
  const dirList = [];
  walkDirectory(rootDir, rootDir, patterns, fileList, dirList, maxFileSize);

  // ── Build aggregate statistics ──────────────────────────────────────────

  const byLanguage = {};
  const byCategory = {};

  for (const file of fileList) {
    byLanguage[file.language] = (byLanguage[file.language] || 0) + 1;
    byCategory[file.category] = (byCategory[file.category] || 0) + 1;
  }

  return {
    files: fileList,
    directories: dirList,
    stats: {
      totalFiles: fileList.length,
      totalDirs: dirList.length,
      byLanguage,
      byCategory,
    },
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Exports
// ────────────────────────────────────────────────────────────────────────────

module.exports = {
  discoverFiles,
  loadIgnorePatterns,
};
