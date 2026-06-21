/**
 * @fileoverview Updater orchestrator for BrainAI.
 *
 * Provides two primary workflows:
 *
 * 1. **`update(rootDir, config)`** — One-shot incremental update.
 *    Detects changes since the last snapshot, re-scans only affected files,
 *    and regenerates the brain output.
 *
 * 2. **`watch(rootDir, config)`** — Continuous watch mode.
 *    Starts a file-system watcher that triggers incremental updates
 *    automatically whenever files change.
 *
 * Both workflows fall back to a full scan when no previous snapshot exists.
 *
 * @module updater
 */

'use strict';

const path = require('path');
const chalk = require('chalk');
const ora = require('ora');

const { detectChanges, loadSnapshot } = require('./diffDetector');
const { startWatcher } = require('./watcher');
const { discoverFiles } = require('../scanner/fileDiscovery');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Dynamically require the scanner module.
 * Wrapped in a function so we get a clear error if it doesn't exist yet.
 *
 * @returns {{ scan: Function }}
 */
function requireScanner() {
  try {
    return require('../scanner');
  } catch (_err) {
    return null;
  }
}

/**
 * Dynamically require the generator module.
 *
 * @returns {{ generate: Function }}
 */
function requireGenerator() {
  try {
    return require('../generator');
  } catch (_err) {
    return null;
  }
}

/**
 * Format a millisecond duration into a human-readable string.
 *
 * @param {number} ms — Duration in milliseconds.
 * @returns {string} e.g. "1.24s" or "312ms"
 */
function formatDuration(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

// ---------------------------------------------------------------------------
// One-shot incremental update
// ---------------------------------------------------------------------------

/**
 * Perform a one-shot incremental update of the BrainAI output.
 *
 * Steps:
 * 1. Load the previous snapshot and detect changes.
 * 2. If no snapshot exists, fall back to a full scan.
 * 3. Otherwise, re-scan only added/modified files and regenerate output.
 *
 * @param {string} rootDir — Absolute path to the project root.
 * @param {Object} config  — Runtime configuration (from `loadConfig`).
 * @returns {Promise<{
 *   hasChanges: boolean,
 *   added: string[],
 *   modified: string[],
 *   deleted: string[],
 *   totalChanges: number,
 *   duration: number
 * }>} Summary of what changed and how long the update took.
 */
async function update(rootDir, config) {
  const startTime = Date.now();

  // ------ 1. Detect changes -----------------------------------------------
  const spinner = ora({
    text: 'Detecting changes…',
    color: 'cyan',
  }).start();

  let scanResult;

  // We need the scanner to provide a current file list for comparison
  const scanner = requireScanner();

  if (!scanner) {
    spinner.warn(
      chalk.yellow('Scanner module not found — cannot perform incremental update.')
    );
    return {
      hasChanges: false,
      added: [],
      modified: [],
      deleted: [],
      totalChanges: 0,
      duration: Date.now() - startTime,
    };
  }

  // Check if a snapshot exists to determine if we can do incremental
  const snapshot = await loadSnapshot(rootDir);
  const rawScanPath = path.join(rootDir, '.brain', '.raw_scan.json');
  let existingData = null;

  if (snapshot) {
    try {
      existingData = JSON.parse(fs.readFileSync(rawScanPath, 'utf8'));
    } catch (_err) {
      // raw_scan.json not found or corrupt — will fallback to full scan
    }
  }

  if (!snapshot || !existingData) {
    // No previous snapshot — fall back to full scan
    spinner.text = 'No previous snapshot found — performing full scan…';

    try {
      scanResult = await scanner.scan(rootDir, config);
      spinner.succeed(
        chalk.green('Full scan complete (no previous snapshot).')
      );
    } catch (err) {
      spinner.fail(chalk.red(`Full scan failed: ${err.message}`));
      throw err;
    }

    // Attempt to generate output from the full scan
    const generator = requireGenerator();
    if (generator) {
      const genSpinner = ora({ text: 'Generating brain files…', color: 'cyan' }).start();
      try {
        await generator.generate(scanResult, rootDir, config);
        genSpinner.succeed(chalk.green('Brain files generated.'));
      } catch (err) {
        genSpinner.fail(chalk.red(`Generation failed: ${err.message}`));
      }
    }

    const scannedFiles = scanResult ? (scanResult.fileTree || []) : [];
    return {
      hasChanges: true,
      added: scannedFiles.map((f) => f.path),
      modified: [],
      deleted: [],
      totalChanges: scannedFiles.length,
      duration: Date.now() - startTime,
    };
  }

  // ------ 2. Incremental change detection ----------------------------------
  // Discover files (fast — only walks directory and stats files, doesn't parse content)
  let filesResult;
  try {
    filesResult = await discoverFiles(rootDir, config);
  } catch (err) {
    spinner.fail(chalk.red(`File discovery failed: ${err.message}`));
    throw err;
  }

  const diff = await detectChanges(rootDir, filesResult.files);

  if (!diff.hasChanges) {
    spinner.succeed(chalk.green('No changes detected — brain is up to date.'));
    return {
      ...diff,
      duration: Date.now() - startTime,
    };
  }

  // ------ 3. Report changes -----------------------------------------------
  spinner.succeed(
    chalk.green(`Detected ${diff.totalChanges} change(s):`)
  );

  if (diff.added.length > 0) {
    console.log(chalk.green(`  + ${diff.added.length} added`));
    if (config && config.verbose) {
      diff.added.forEach((f) => console.log(chalk.gray(`      ${f}`)));
    }
  }
  if (diff.modified.length > 0) {
    console.log(chalk.yellow(`  ~ ${diff.modified.length} modified`));
    if (config && config.verbose) {
      diff.modified.forEach((f) => console.log(chalk.gray(`      ${f}`)));
    }
  }
  if (diff.deleted.length > 0) {
    console.log(chalk.red(`  - ${diff.deleted.length} deleted`));
    if (config && config.verbose) {
      diff.deleted.forEach((f) => console.log(chalk.gray(`      ${f}`)));
    }
  }

  // ------ 4. Incremental Scan & Regenerate brain files ----------------------
  const changedFiles = [...diff.added, ...diff.modified];
  try {
    scanResult = await scanner.scanIncremental(rootDir, changedFiles, config, existingData);
  } catch (err) {
    console.error(chalk.red(`Incremental scan failed: ${err.message}`));
    throw err;
  }

  const generator = requireGenerator();

  if (generator) {
    const genSpinner = ora({ text: 'Regenerating brain files…', color: 'cyan' }).start();
    try {
      await generator.generate(scanResult, rootDir, config);
      genSpinner.succeed(chalk.green('Brain files regenerated.'));
    } catch (err) {
      genSpinner.fail(chalk.red(`Regeneration failed: ${err.message}`));
    }
  } else {
    console.log(
      chalk.yellow('  ⚠  Generator module not found — skipping regeneration.')
    );
  }

  const duration = Date.now() - startTime;
  console.log(chalk.gray(`\n  Done in ${formatDuration(duration)}`));

  return {
    ...diff,
    duration,
  };
}

// ---------------------------------------------------------------------------
// Watch mode
// ---------------------------------------------------------------------------

/**
 * Start continuous watch mode for automatic incremental updates.
 *
 * Sets up a chokidar file watcher that triggers an incremental update
 * whenever files change.  The watcher respects ignore patterns and
 * debounces rapid changes before triggering updates.
 *
 * @param {string} rootDir — Absolute path to the project root.
 * @param {Object} config  — Runtime configuration (from `loadConfig`).
 * @returns {Promise<import('chokidar').FSWatcher>} The chokidar watcher
 *   instance, which can be closed with `watcher.close()`.
 */
async function watch(rootDir, config) {
  console.log(
    chalk.cyan.bold('\n🔄 Starting watch mode…\n')
  );

  // Perform an initial update to ensure the brain is current before watching
  try {
    await update(rootDir, config);
  } catch (err) {
    console.error(
      chalk.red(`Initial update failed: ${err.message}`)
    );
    // Continue into watch mode anyway — changes will trigger a re-try
  }

  console.log(chalk.gray('\nListening for file changes… (press Ctrl+C to stop)\n'));

  // Track whether an update is currently in progress to prevent overlapping runs
  let updateInProgress = false;
  /** @type {boolean} */
  let updateQueued = false;

  /**
   * Handle a batch of file changes from the watcher.
   * Prevents concurrent update runs by queuing a follow-up if needed.
   *
   * @param {{ type: string, path: string }} _change — Individual change event.
   */
  async function handleChange(_change) {
    if (updateInProgress) {
      // An update is already running — flag that another is needed
      updateQueued = true;
      return;
    }

    updateInProgress = true;

    try {
      await update(rootDir, config);
    } catch (err) {
      console.error(
        chalk.red(`\nUpdate failed: ${err.message}`)
      );
    } finally {
      updateInProgress = false;

      // If changes arrived while we were updating, run again
      if (updateQueued) {
        updateQueued = false;
        // Small delay to let the file system settle
        setTimeout(() => handleChange({ type: 'change', path: '' }), 500);
      }
    }
  }

  // Start the file-system watcher
  const watcher = startWatcher(rootDir, config, handleChange);

  // Graceful shutdown on SIGINT (Ctrl+C)
  process.once('SIGINT', () => {
    console.log(chalk.yellow('\n\n🛑 Stopping watcher…'));
    watcher.close().then(() => {
      console.log(chalk.green('Watcher stopped. Goodbye! 👋'));
      process.exit(0);
    });
  });

  return watcher;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

module.exports = {
  update,
  watch,
};
