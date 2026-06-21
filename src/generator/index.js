/**
 * @file src/generator/index.js
 * @description Generator orchestrator for BrainAI.
 *
 * Coordinates the markdown and JSON generators, writing their output to the
 * `.brain/` directory. Responsibilities:
 *
 *   1. Create the `.brain/` directory if it doesn't exist
 *   2. Conditionally generate & write `.brain/brain.md`  (if config requests markdown)
 *   3. Conditionally generate & write `.brain/brain.json` (if config requests json)
 *   4. Persist `.brain/.snapshot.json` for future incremental updates
 *   5. Log progress with chalk-colored output
 *   6. Return paths of all generated files
 *
 * @module generator/index
 */

'use strict';

const fs = require('fs').promises;
const path = require('path');
const chalk = require('chalk');

const { generateMarkdown } = require('./markdownGen');
const { generateJSON } = require('./jsonGen');

let packageVersion = '1.0.0';
try {
  const pkg = require('../../package.json');
  packageVersion = pkg.version || packageVersion;
} catch (_err) {
  // fallback
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

/** Name of the output directory relative to the project root. */
const BRAIN_DIR = '.brain';

/** Output filenames. */
const FILES = {
  markdown: 'brain.md',
  json: 'brain.json',
  snapshot: '.snapshot.json',
  rawScan: '.raw_scan.json',
};

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ensure the `.brain/` directory exists, creating it (and parents) if needed.
 *
 * @param {string} brainDir — absolute path to the `.brain/` directory
 * @returns {Promise<void>}
 */
async function ensureBrainDir(brainDir) {
  try {
    await fs.mkdir(brainDir, { recursive: true });
  } catch (err) {
    // EEXIST is fine — directory already exists.
    // Any other error is a real problem.
    if (err.code !== 'EEXIST') {
      throw new Error(`Failed to create ${BRAIN_DIR}/ directory: ${err.message}`);
    }
  }
}

/**
 * Build a snapshot object that records the state of every scanned file.
 *
 * The snapshot enables future incremental updates — on subsequent runs
 * the scanner can compare mtimes/sizes and skip unchanged files.
 *
 * @param {object} scanResult — the full scan result
 * @returns {object} — snapshot with generatedAt timestamp and per-file hashes
 */
function buildSnapshot(scanResult) {
  const fileHashes = {};

  // Prefer raw file data from scanner (contains mtime/size from stat)
  const rawFiles = (scanResult && scanResult.files && scanResult.files.files) || [];
  if (rawFiles.length > 0) {
    for (const entry of rawFiles) {
      const filePath = (entry.path || '').replace(/\\/g, '/');
      if (!filePath) continue;

      fileHashes[filePath] = {
        mtime: entry.mtime || null,
        size: entry.size || null,
      };
    }
  } else {
    // Fallback to fileTree entries
    const entries = (scanResult && scanResult.fileTree) || [];
    for (const entry of entries) {
      const filePath = (entry.path || entry.filePath || '').replace(/\\/g, '/');
      if (!filePath) continue;

      fileHashes[filePath] = {
        mtime: entry.mtime || entry.modifiedAt || null,
        size: entry.size || entry.fileSize || null,
      };
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    brainaiVersion: packageVersion,
    fileCount: Object.keys(fileHashes).length,
    files: fileHashes,
  };
}

/**
 * Write content to a file and log the result.
 *
 * @param {string} filePath — absolute path to write to
 * @param {string} content  — file content
 * @param {string} label    — human-readable label for log output (e.g. "brain.md")
 * @returns {Promise<void>}
 */
async function writeAndLog(filePath, content, label) {
  await fs.writeFile(filePath, content, 'utf-8');

  const sizeKB = (Buffer.byteLength(content, 'utf-8') / 1024).toFixed(1);
  console.log(
    chalk.green('  ✓') +
    chalk.white(` Generated ${chalk.bold(label)}`) +
    chalk.gray(` (${sizeKB} KB)`)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main orchestrator
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate all brain files and write them to the `.brain/` directory.
 *
 * @param {object} scanResult — the complete scan result from the scanner
 * @param {string} rootDir    — absolute path to the project root
 * @param {object} [config]   — generation configuration
 * @param {string[]} [config.format=['markdown', 'json']] — output formats to produce
 * @param {boolean} [config.silent=false] — suppress console output when true
 *
 * @returns {Promise<object>} — paths of generated files:
 *   {
 *     markdownPath: string|null,
 *     jsonPath:     string|null,
 *     snapshotPath: string,
 *   }
 *
 * @example
 *   const result = await generate(scanResult, '/path/to/project', {
 *     format: ['markdown', 'json'],
 *   });
 *   console.log(result.markdownPath); // '/path/to/project/.brain/brain.md'
 */
async function generate(scanResult, rootDir, config) {
  // ── Validate inputs ─────────────────────────────────────────────────
  if (!scanResult) {
    throw new Error('generate() requires a scanResult object');
  }
  if (!rootDir) {
    throw new Error('generate() requires a rootDir path');
  }

  // ── Resolve configuration ───────────────────────────────────────────
  const cfg = config || {};
  const formats = cfg.format || ['markdown', 'json'];
  const silent = Boolean(cfg.silent);

  // Ensure formats is an array
  const formatList = Array.isArray(formats) ? formats : [formats];

  // ── Prepare output directory ────────────────────────────────────────
  const brainDir = path.join(rootDir, BRAIN_DIR);
  await ensureBrainDir(brainDir);

  if (!silent) {
    console.log('');
    console.log(chalk.cyan.bold('📝 Generating brain files...'));
  }

  // ── Result paths ────────────────────────────────────────────────────
  const result = {
    markdownPath: null,
    jsonPath: null,
    snapshotPath: null,
  };

  // ── Generate Markdown ───────────────────────────────────────────────
  if (formatList.includes('markdown')) {
    try {
      // Attach rootDir so the markdown generator can strip it from paths
      const enrichedScanResult = { ...scanResult, _rootDir: rootDir };
      const markdownContent = generateMarkdown(enrichedScanResult);
      const markdownPath = path.join(brainDir, FILES.markdown);

      await writeAndLog(markdownPath, markdownContent, FILES.markdown);
      result.markdownPath = markdownPath;
    } catch (err) {
      if (!silent) {
        console.log(
          chalk.red('  ✗') +
          chalk.white(` Failed to generate ${FILES.markdown}: `) +
          chalk.red(err.message)
        );
      }
    }
  }

  // ── Generate JSON ───────────────────────────────────────────────────
  if (formatList.includes('json')) {
    try {
      const jsonObject = generateJSON(scanResult);
      const jsonContent = JSON.stringify(jsonObject, null, 2);
      const jsonPath = path.join(brainDir, FILES.json);

      await writeAndLog(jsonPath, jsonContent, FILES.json);
      result.jsonPath = jsonPath;
    } catch (err) {
      if (!silent) {
        console.log(
          chalk.red('  ✗') +
          chalk.white(` Failed to generate ${FILES.json}: `) +
          chalk.red(err.message)
        );
      }
    }
  }

  // ── Save snapshot ───────────────────────────────────────────────────
  try {
    const snapshot = buildSnapshot(scanResult);
    const snapshotContent = JSON.stringify(snapshot, null, 2);
    const snapshotPath = path.join(brainDir, FILES.snapshot);

    await fs.writeFile(snapshotPath, snapshotContent, 'utf-8');
    result.snapshotPath = snapshotPath;

    if (!silent) {
      console.log(
        chalk.green('  ✓') +
        chalk.white(` Saved snapshot `) +
        chalk.gray(`(${snapshot.fileCount} files tracked)`)
      );
    }
  } catch (err) {
    if (!silent) {
      console.log(
        chalk.yellow('  ⚠') +
        chalk.white(` Failed to save snapshot: `) +
        chalk.yellow(err.message)
      );
    }
  }

  // ── Save raw scan data ──────────────────────────────────────────────
  try {
    const rawScanContent = JSON.stringify(scanResult, null, 2);
    const rawScanPath = path.join(brainDir, FILES.rawScan);

    await fs.writeFile(rawScanPath, rawScanContent, 'utf-8');
    result.rawScanPath = rawScanPath;
  } catch (err) {
    if (!silent) {
      console.log(
        chalk.yellow('  ⚠') +
        chalk.white(` Failed to save raw scan data: `) +
        chalk.yellow(err.message)
      );
    }
  }

  // ── Summary ─────────────────────────────────────────────────────────
  if (!silent) {
    const generated = [result.markdownPath, result.jsonPath].filter(Boolean);
    console.log('');
    console.log(
      chalk.green.bold(`✅ Generated ${generated.length} brain file(s) in `) +
      chalk.white.bold(`${BRAIN_DIR}/`)
    );
  }

  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Exports
// ─────────────────────────────────────────────────────────────────────────────

module.exports = {
  generate,
};
