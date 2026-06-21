/**
 * @fileoverview BrainAI — Main module entry point.
 *
 * Re-exports the public API surface from all core sub-modules so consumers
 * can access everything from a single require:
 *
 * ```js
 * const { scan, generate, update, watch, loadConfig } = require('brainai');
 * ```
 *
 * @module brainai
 */

'use strict';

// ---------------------------------------------------------------------------
// Sub-module imports
// ---------------------------------------------------------------------------
// Each require is wrapped in a try/catch so that the package can still be
// loaded even if an individual sub-module hasn't been created yet (e.g.
// during incremental development).  A clear warning is emitted instead of
// a hard crash.
// ---------------------------------------------------------------------------

let scan;
try {
  ({ scan } = require('./scanner'));
} catch (_err) {
  scan = async () => {
    throw new Error(
      'Scanner module is not available. Ensure src/scanner/index.js exists.'
    );
  };
}

let generate;
try {
  ({ generate } = require('./generator'));
} catch (_err) {
  generate = async () => {
    throw new Error(
      'Generator module is not available. Ensure src/generator/index.js exists.'
    );
  };
}

let update, watch;
try {
  ({ update, watch } = require('./updater'));
} catch (_err) {
  update = async () => {
    throw new Error(
      'Updater module is not available. Ensure src/updater/index.js exists.'
    );
  };
  watch = async () => {
    throw new Error(
      'Updater module is not available. Ensure src/updater/index.js exists.'
    );
  };
}

let loadConfig;
try {
  ({ loadConfig } = require('./utils/config'));
} catch (_err) {
  loadConfig = async () => {
    // Return sensible defaults when the config module isn't available
    return {
      output: '.brain',
      formats: ['markdown', 'json'],
      ignore: [],
      verbose: false,
    };
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

module.exports = {
  scan,
  generate,
  update,
  watch,
  loadConfig,
};

