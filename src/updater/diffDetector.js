/**
 * @fileoverview Change detection module for BrainAI incremental updates.
 *
 * Detects file changes by comparing the current file system state against
 * a previously stored snapshot (`.brain/.snapshot.json`). Optionally
 * augments results with `git diff` output when git is available.
 *
 * Snapshot format (persisted in `.brain/.snapshot.json`):
 * {
 *   "generatedAt": "ISO-8601 timestamp",
 *   "files": {
 *     "relative/path.js": { "mtime": <epoch-ms>, "size": <bytes> }
 *   }
 * }
 *
 * @module updater/diffDetector
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Relative path from the project root to the snapshot file */
const SNAPSHOT_REL_PATH = path.join('.brain', '.snapshot.json');

// ---------------------------------------------------------------------------
// Snapshot persistence
// ---------------------------------------------------------------------------

/**
 * Load the last snapshot from `.brain/.snapshot.json`.
 *
 * @param {string} rootDir — Absolute path to the project root.
 * @returns {Promise<Object|null>} The parsed snapshot object, or `null` if no
 *   snapshot exists or the file is corrupt / unreadable.
 */
async function loadSnapshot(rootDir) {
  const snapshotPath = path.resolve(rootDir, SNAPSHOT_REL_PATH);

  try {
    const raw = fs.readFileSync(snapshotPath, 'utf-8');
    const snapshot = JSON.parse(raw);

    // Basic shape validation — we expect at minimum a `files` map
    if (!snapshot || typeof snapshot.files !== 'object') {
      return null;
    }

    return snapshot;
  } catch (err) {
    // ENOENT → snapshot doesn't exist yet (first run)
    // SyntaxError → corrupt JSON
    if (err.code !== 'ENOENT') {
      // Log non-trivial errors so they aren't silently swallowed
      console.error(
        `[diffDetector] Warning: could not load snapshot — ${err.message}`
      );
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Git integration
// ---------------------------------------------------------------------------

/**
 * Attempt to retrieve changed file paths from `git diff --name-status HEAD`.
 *
 * Returns arrays of added, modified, and deleted paths (relative to the repo
 * root).  If git is unavailable, the working directory is not a git repo, or
 * any other error occurs, empty arrays are returned gracefully.
 *
 * Status codes mapped:
 *   A → added, M → modified, D → deleted,
 *   R → renamed (treated as added), C → copied (treated as added)
 *
 * @param {string} rootDir — Absolute path to the project root.
 * @returns {{ added: string[], modified: string[], deleted: string[] }}
 */
function getGitChanges(rootDir) {
  const result = { added: [], modified: [], deleted: [] };

  try {
    // Execute git diff against HEAD to capture staged + unstaged changes.
    // `--name-status` outputs lines like "M\tsrc/foo.js".
    const stdout = execSync('git diff --name-status HEAD', {
      cwd: rootDir,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'], // suppress stderr from leaking
      timeout: 10000, // 10 s hard limit
    });

    const lines = stdout.trim().split('\n').filter(Boolean);

    for (const line of lines) {
      // Typical format: "M\tpath/to/file" or "R100\told\tnew"
      const parts = line.split('\t');
      const status = parts[0].charAt(0); // first char is the status letter
      const filePath = parts.length >= 3 ? parts[2] : parts[1]; // renamed → take new name

      if (!filePath) continue;

      // Normalise to forward-slash relative paths
      const normalised = filePath.replace(/\\/g, '/');

      switch (status) {
        case 'A':
        case 'R':
        case 'C':
          result.added.push(normalised);
          break;
        case 'M':
        case 'T': // type change
          result.modified.push(normalised);
          break;
        case 'D':
          result.deleted.push(normalised);
          break;
        default:
          // Unknown status — treat as modified to be safe
          result.modified.push(normalised);
      }
    }
  } catch (_err) {
    // Git not installed, not a git repo, or HEAD doesn't exist yet (empty repo).
    // Silently fall back to snapshot-only comparison.
  }

  return result;
}

// ---------------------------------------------------------------------------
// Core diff detection
// ---------------------------------------------------------------------------

/**
 * Detect file-system changes by comparing a live `fileList` against the
 * persisted snapshot AND (optionally) git diff output.
 *
 * @param {string} rootDir — Absolute path to the project root.
 * @param {Array<{path: string, mtime: number, size: number}>} fileList —
 *   Array of currently scanned files. Each entry must contain at least:
 *   - `path`  — relative file path (forward slashes)
 *   - `mtime` — last-modified time in epoch milliseconds
 *   - `size`  — file size in bytes
 * @returns {Promise<{
 *   hasChanges: boolean,
 *   added: string[],
 *   modified: string[],
 *   deleted: string[],
 *   totalChanges: number
 * }>}
 */
async function detectChanges(rootDir, fileList) {
  // ------ 1. Load the previous snapshot -----------------------------------
  const snapshot = await loadSnapshot(rootDir);

  // If no snapshot exists, everything is "added"
  if (!snapshot) {
    const allPaths = fileList.map((f) => f.path);
    return {
      hasChanges: allPaths.length > 0,
      added: allPaths,
      modified: [],
      deleted: [],
      totalChanges: allPaths.length,
    };
  }

  const snapshotFiles = snapshot.files || {};

  // ------ 2. Build a lookup from the current file list --------------------
  /** @type {Map<string, {mtime: number, size: number}>} */
  const currentMap = new Map();
  for (const file of fileList) {
    // Normalise path separators to forward slashes for consistent comparison
    const normalised = file.path.replace(/\\/g, '/');
    currentMap.set(normalised, { mtime: file.mtime, size: file.size });
  }

  // ------ 3. Compare current ↔ snapshot -----------------------------------
  const added = [];
  const modified = [];
  const deleted = [];

  // 3a. Walk current files: detect additions and modifications
  for (const [filePath, meta] of currentMap) {
    const prev = snapshotFiles[filePath];

    if (!prev) {
      // File exists now but wasn't in the snapshot → new file
      added.push(filePath);
    } else if (prev.mtime !== meta.mtime || prev.size !== meta.size) {
      // File exists in both but metadata differs → modified
      modified.push(filePath);
    }
    // else: unchanged — skip
  }

  // 3b. Walk snapshot files: detect deletions
  for (const filePath of Object.keys(snapshotFiles)) {
    if (!currentMap.has(filePath)) {
      deleted.push(filePath);
    }
  }

  // ------ 4. Augment with git diff (best-effort) -------------------------
  const gitChanges = getGitChanges(rootDir);

  // Merge git-detected changes that aren't already captured above.
  // We use Sets for O(1) lookups.
  const addedSet = new Set(added);
  const modifiedSet = new Set(modified);
  const deletedSet = new Set(deleted);

  for (const p of gitChanges.added) {
    if (!addedSet.has(p) && !modifiedSet.has(p)) {
      const currentMeta = currentMap.get(p);
      const prevMeta = snapshotFiles[p];
      if (currentMeta && prevMeta && currentMeta.mtime === prevMeta.mtime && currentMeta.size === prevMeta.size) {
        continue;
      }
      added.push(p);
      addedSet.add(p);
    }
  }

  for (const p of gitChanges.modified) {
    if (!modifiedSet.has(p) && !addedSet.has(p)) {
      const currentMeta = currentMap.get(p);
      const prevMeta = snapshotFiles[p];
      if (currentMeta && prevMeta && currentMeta.mtime === prevMeta.mtime && currentMeta.size === prevMeta.size) {
        continue;
      }
      modified.push(p);
      modifiedSet.add(p);
    }
  }

  for (const p of gitChanges.deleted) {
    if (!deletedSet.has(p)) {
      deleted.push(p);
      deletedSet.add(p);
    }
  }

  // ------ 5. Assemble result ---------------------------------------------
  const totalChanges = added.length + modified.length + deleted.length;

  return {
    hasChanges: totalChanges > 0,
    added,
    modified,
    deleted,
    totalChanges,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

module.exports = {
  detectChanges,
  loadSnapshot,
};
