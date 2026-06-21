/**
 * @fileoverview File system watcher for BrainAI live mode.
 *
 * Uses chokidar to monitor the project directory for changes, respects
 * ignore patterns from both the runtime config and `.brainignore`, debounces
 * rapid-fire change events, and forwards batched change sets to a callback
 * for incremental scanning and regeneration.
 *
 * @module updater/watcher
 */

'use strict';

const fs = require('fs');
const path = require('path');
const chokidar = require('chokidar');
const chalk = require('chalk');

// ---------------------------------------------------------------------------
// Constants & defaults
// ---------------------------------------------------------------------------

/** Default debounce window (ms) before a batch is flushed */
const DEFAULT_DEBOUNCE_MS = 300;

/** Default file/directory patterns to always ignore */
const BUILTIN_IGNORE = [
  '**/node_modules/**',
  '**/.git/**',
  '**/.brain/**',
  '**/dist/**',
  '**/build/**',
  '**/.DS_Store',
  '**/Thumbs.db',
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Read ignore patterns from a `.brainignore` file at the project root.
 *
 * Lines starting with `#` and empty lines are skipped.  Patterns are returned
 * as-is (glob-style) for consumption by chokidar's `ignored` option.
 *
 * @param {string} rootDir — Absolute path to the project root.
 * @returns {string[]} Array of glob patterns.
 */
function loadBrainignorePatterns(rootDir) {
  const ignorePath = path.join(rootDir, '.brainignore');

  try {
    const raw = fs.readFileSync(ignorePath, 'utf-8');
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
      .map((pattern) => {
        // Convert directory-style patterns (e.g. "node_modules/") to globs
        // that chokidar understands.
        if (pattern.endsWith('/')) {
          return `**/${pattern}**`;
        }
        // Patterns like "*.log" → match anywhere in the tree
        if (!pattern.includes('/')) {
          return `**/${pattern}`;
        }
        return pattern;
      });
  } catch (_err) {
    // .brainignore doesn't exist — that's fine
    return [];
  }
}

/**
 * Merge and deduplicate multiple arrays of ignore patterns.
 *
 * @param  {...string[]} patternArrays
 * @returns {string[]}
 */
function mergeIgnorePatterns(...patternArrays) {
  const seen = new Set();
  const merged = [];

  for (const arr of patternArrays) {
    for (const p of arr) {
      if (!seen.has(p)) {
        seen.add(p);
        merged.push(p);
      }
    }
  }

  return merged;
}

/**
 * Map chokidar event names to human-friendly labels with colour.
 *
 * @param {string} eventType — One of 'add', 'change', 'unlink'.
 * @returns {string} Coloured label for terminal output.
 */
function formatEventLabel(eventType) {
  switch (eventType) {
    case 'add':
      return chalk.green.bold('+ ADDED');
    case 'change':
      return chalk.yellow.bold('~ MODIFIED');
    case 'unlink':
      return chalk.red.bold('- DELETED');
    default:
      return chalk.gray(eventType.toUpperCase());
  }
}

// ---------------------------------------------------------------------------
// Core watcher
// ---------------------------------------------------------------------------

/**
 * Start watching the project directory for file changes.
 *
 * The watcher:
 * 1. Respects ignore patterns from config, `.brainignore`, and built-in defaults.
 * 2. Debounces rapid events into batches (configurable via `config.debounceMs`).
 * 3. Invokes `onChangeCallback` once per batch with a single change descriptor.
 *    (Each individual file event is also logged to the console.)
 *
 * @param {string} rootDir — Absolute path to the project root directory.
 * @param {Object} config — Runtime configuration object.
 * @param {string[]} [config.ignore] — Additional glob patterns to ignore.
 * @param {number}   [config.debounceMs=300] — Debounce window in milliseconds.
 * @param {boolean}  [config.verbose] — If true, log extra diagnostic info.
 * @param {Function} onChangeCallback — Called for every debounced change batch.
 *   Receives `{ type: 'add'|'change'|'unlink', path: string }` where `path`
 *   is relative to `rootDir`.
 * @returns {import('chokidar').FSWatcher} The underlying chokidar watcher
 *   instance (can be closed with `watcher.close()`).
 */
function startWatcher(rootDir, config, onChangeCallback) {
  const debounceMs = (config && config.debounceMs) || DEFAULT_DEBOUNCE_MS;
  const verbose = !!(config && config.verbose);

  // ---- Build the combined ignore list -----------------------------------
  const brainignorePatterns = loadBrainignorePatterns(rootDir);
  const configPatterns = (config && Array.isArray(config.ignore)) ? config.ignore : [];
  const ignored = mergeIgnorePatterns(BUILTIN_IGNORE, brainignorePatterns, configPatterns);

  if (verbose) {
    console.log(chalk.gray(`[watcher] Ignore patterns (${ignored.length}):`));
    ignored.forEach((p) => console.log(chalk.gray(`  • ${p}`)));
  }

  // ---- Debounce bookkeeping ---------------------------------------------
  /** @type {Array<{type: string, path: string}>} */
  let pendingChanges = [];
  let debounceTimer = null;

  /**
   * Flush the accumulated change batch to the callback.
   */
  async function flushChanges() {
    if (pendingChanges.length === 0) return;

    const batch = pendingChanges.slice(); // shallow copy
    pendingChanges = [];

    // Log batch summary
    console.log(
      chalk.cyan(`\n⚡ ${batch.length} change(s) detected — triggering update…`)
    );

    // Forward each change individually to the callback so consumers can
    // process file-by-file (as specified in the API contract).
    for (const change of batch) {
      try {
        await onChangeCallback(change);
      } catch (err) {
        console.error(
          chalk.red(`[watcher] Callback error for ${change.path}: ${err.message}`)
        );
      }
    }
  }

  /**
   * Queue a change event and (re-)start the debounce timer.
   *
   * @param {string} type     — 'add' | 'change' | 'unlink'
   * @param {string} absPath  — Absolute file path from chokidar
   */
  function enqueueChange(type, absPath) {
    // Convert to a portable, root-relative path
    const relPath = path.relative(rootDir, absPath).replace(/\\/g, '/');

    // Log the individual event immediately for real-time feedback
    const timestamp = new Date().toLocaleTimeString();
    console.log(
      `  ${chalk.gray(timestamp)}  ${formatEventLabel(type)}  ${chalk.white(relPath)}`
    );

    pendingChanges.push({ type, path: relPath });

    // Reset the debounce timer
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(flushChanges, debounceMs);
  }

  // ---- Initialise chokidar ----------------------------------------------
  const watcher = chokidar.watch(rootDir, {
    ignored,
    persistent: true,
    ignoreInitial: true,          // don't fire for existing files on startup
    awaitWriteFinish: {           // wait for large file writes to complete
      stabilityThreshold: 200,
      pollInterval: 50,
    },
    followSymlinks: false,
    depth: 20,                    // reasonable traversal limit
  });

  // ---- Bind events -------------------------------------------------------
  watcher
    .on('add', (filePath) => enqueueChange('add', filePath))
    .on('change', (filePath) => enqueueChange('change', filePath))
    .on('unlink', (filePath) => enqueueChange('unlink', filePath));

  // ---- Ready & error handling --------------------------------------------
  watcher.on('ready', () => {
    console.log(
      chalk.green('👀 Watcher is ready — monitoring for file changes…')
    );
    if (verbose) {
      const watched = watcher.getWatched();
      const dirCount = Object.keys(watched).length;
      console.log(chalk.gray(`[watcher] Watching ${dirCount} directories`));
    }
  });

  watcher.on('error', (err) => {
    console.error(chalk.red(`[watcher] Error: ${err.message}`));
  });

  return watcher;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

module.exports = {
  startWatcher,
};
