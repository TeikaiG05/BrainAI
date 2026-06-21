/**
 * @fileoverview BrainAI CLI — Command-line interface.
 *
 * Implements the following commands:
 *   brainai scan   [dir]  — Full project scan
 *   brainai update [dir]  — Incremental update
 *   brainai watch  [dir]  — Continuous watch mode
 *   brainai status [dir]  — Show brain status
 *   brainai init   [dir]  — Initialise BrainAI in a project
 *
 * Global options:
 *   --verbose              Show detailed output
 *   --config <path>        Custom config file path
 *
 * @module cli
 */

'use strict';

const { program } = require('commander');
const chalk = require('chalk');
const ora = require('ora');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Version & package metadata
// ---------------------------------------------------------------------------

let packageVersion = '1.0.0';
try {
  const pkg = require('../package.json');
  packageVersion = pkg.version || packageVersion;
} catch (_err) {
  // package.json not found — use fallback
}

// ---------------------------------------------------------------------------
// Banner
// ---------------------------------------------------------------------------

/**
 * Print the BrainAI startup banner.
 */
function showBanner() {
  console.log(
    chalk.cyan.bold(`\n🧠 BrainAI v${packageVersion}`) +
    chalk.gray(' — The AI Brain for your codebase\n')
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolve a directory argument to an absolute path.
 * Falls back to `process.cwd()` when no directory is specified.
 *
 * @param {string} [dir] — Directory argument from the CLI.
 * @returns {string} Absolute path.
 */
function resolveDir(dir) {
  return path.resolve(dir || process.cwd());
}

/**
 * Format a millisecond duration for display.
 *
 * @param {number} ms
 * @returns {string} e.g. "1.24s" or "312ms"
 */
function formatDuration(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

/**
 * Load configuration, merging CLI options into the loaded config.
 *
 * @param {string} rootDir    — Absolute project root directory.
 * @param {Object} cmdOptions — Options from Commander (e.g. verbose, config).
 * @returns {Promise<Object>} Merged configuration object.
 */
async function loadMergedConfig(rootDir, cmdOptions) {
  // Dynamically require to avoid circular-dependency issues and to handle
  // the case where the config module doesn't exist yet.
  let loadConfig;
  try {
    ({ loadConfig } = require('./utils/config'));
  } catch (_err) {
    // Config module not available — return sensible defaults
    loadConfig = async () => ({
      output: '.brain',
      formats: ['markdown', 'json'],
      ignore: [],
    });
  }

  const configPath = cmdOptions.config
    ? path.resolve(cmdOptions.config)
    : undefined;

  const config = await loadConfig(rootDir, configPath);

  // Merge CLI flags into config
  if (cmdOptions.verbose) config.verbose = true;
  if (cmdOptions.output) config.output = cmdOptions.output;
  if (cmdOptions.format) {
    config.format = cmdOptions.format.split(',').map((f) => f.trim());
  }

  return config;
}

/**
 * Wrap a command handler with standard boilerplate:
 * banner, timing, error handling.
 *
 * @param {Function} handler — Async function `(rootDir, config, cmdOptions) => void`.
 * @returns {Function} Commander-compatible action function.
 */
function withBoilerplate(handler) {
  return async (dir, cmdOptions) => {
    showBanner();

    const startTime = Date.now();
    const rootDir = resolveDir(dir);

    try {
      const config = await loadMergedConfig(rootDir, cmdOptions);
      await handler(rootDir, config, cmdOptions);
    } catch (err) {
      console.error(
        chalk.red.bold('\n✖ Error: ') + chalk.red(err.message)
      );
      if (cmdOptions && cmdOptions.verbose && err.stack) {
        console.error(chalk.gray(err.stack));
      }
      process.exitCode = 1;
    } finally {
      const elapsed = Date.now() - startTime;
      console.log(
        chalk.gray(`\n⏱  Completed in ${formatDuration(elapsed)}\n`)
      );
    }
  };
}

// ---------------------------------------------------------------------------
// Command: scan
// ---------------------------------------------------------------------------

program
  .command('scan [dir]')
  .description('Scan a directory and generate brain files')
  .option('-o, --output <dir>', 'Output directory', '.brain')
  .option('-f, --format <formats>', 'Output formats (comma-separated)', 'markdown,json')
  .option('-v, --verbose', 'Show detailed output')
  .action(
    withBoilerplate(async (rootDir, config) => {
      console.log(chalk.white(`📂 Scanning: ${chalk.bold(rootDir)}\n`));

      // ---- Scan ----------------------------------------------------------
      const scanSpinner = ora({ text: 'Scanning project files…', color: 'cyan' }).start();

      let scan;
      try {
        ({ scan } = require('./scanner'));
      } catch (_err) {
        scanSpinner.fail(chalk.red('Scanner module not found.'));
        console.log(
          chalk.yellow('  Run setup to create the scanner module first.')
        );
        return;
      }

      let scanResult;
      try {
        scanResult = await scan(rootDir, config);
        const fileCount = (scanResult && scanResult.files && scanResult.files.stats)
          ? scanResult.files.stats.totalFiles
          : 0;
        scanSpinner.succeed(
          chalk.green(`Scanned ${fileCount} file(s).`)
        );
      } catch (err) {
        scanSpinner.fail(chalk.red(`Scan failed: ${err.message}`));
        throw err;
      }

      // ---- Generate -------------------------------------------------------
      const genSpinner = ora({ text: 'Generating brain files…', color: 'cyan' }).start();

      let generate;
      try {
        ({ generate } = require('./generator'));
      } catch (_err) {
        genSpinner.fail(chalk.red('Generator module not found.'));
        return;
      }

      try {
        await generate(scanResult, rootDir, config);
        genSpinner.succeed(chalk.green('Brain files generated.'));
      } catch (err) {
        genSpinner.fail(chalk.red(`Generation failed: ${err.message}`));
        throw err;
      }

      // ---- Summary --------------------------------------------------------
      const outputDir = path.resolve(rootDir, config.output || '.brain');
      console.log(chalk.cyan('\n📋 Summary:'));
      console.log(chalk.white(`  Output directory : ${outputDir}`));
      console.log(chalk.white(`  Formats          : ${(config.format || []).join(', ')}`));
      if (scanResult && scanResult.files && scanResult.files.stats) {
        console.log(chalk.white(`  Files tracked    : ${scanResult.files.stats.totalFiles}`));
      }
    })
  );

// ---------------------------------------------------------------------------
// Command: update
// ---------------------------------------------------------------------------

program
  .command('update [dir]')
  .description('Incremental update — only re-analyse changed files')
  .option('-v, --verbose', 'Show detailed output')
  .action(
    withBoilerplate(async (rootDir, config) => {
      console.log(chalk.white(`🔄 Updating: ${chalk.bold(rootDir)}\n`));

      let updateFn;
      try {
        ({ update: updateFn } = require('./updater'));
      } catch (_err) {
        console.log(chalk.red('Updater module not found.'));
        return;
      }

      const result = await updateFn(rootDir, config);

      if (!result.hasChanges) {
        console.log(chalk.green('\n✔ Everything is up to date.'));
      } else {
        console.log(chalk.cyan(`\n✔ Updated ${result.totalChanges} file(s).`));
      }
    })
  );

// ---------------------------------------------------------------------------
// Command: watch
// ---------------------------------------------------------------------------

program
  .command('watch [dir]')
  .description('Start watch mode for automatic incremental updates')
  .option('-v, --verbose', 'Show detailed output')
  .action(
    // NOTE: watch mode runs indefinitely, so we don't use `withBoilerplate`
    // (its "Completed in …" footer would fire too early). Instead, we
    // replicate the essential boilerplate inline.
    async (dir, cmdOptions) => {
      showBanner();

      const rootDir = resolveDir(dir);

      try {
        const config = await loadMergedConfig(rootDir, cmdOptions);
        console.log(chalk.white(`👀 Watching: ${chalk.bold(rootDir)}\n`));

        let watchFn;
        try {
          ({ watch: watchFn } = require('./updater'));
        } catch (_err) {
          console.log(chalk.red('Updater module not found.'));
          process.exitCode = 1;
          return;
        }

        // This call blocks until the user presses Ctrl+C
        await watchFn(rootDir, config);
      } catch (err) {
        console.error(
          chalk.red.bold('\n✖ Error: ') + chalk.red(err.message)
        );
        if (cmdOptions && cmdOptions.verbose && err.stack) {
          console.error(chalk.gray(err.stack));
        }
        process.exitCode = 1;
      }
    }
  );

// ---------------------------------------------------------------------------
// Command: status
// ---------------------------------------------------------------------------

program
  .command('status [dir]')
  .description('Show current BrainAI status for a project')
  .option('-v, --verbose', 'Show detailed output')
  .action(
    withBoilerplate(async (rootDir, config) => {
      console.log(chalk.white(`📊 Status: ${chalk.bold(rootDir)}\n`));

      const brainDir = path.resolve(rootDir, config.output || '.brain');
      const snapshotPath = path.join(brainDir, '.snapshot.json');
      const configPath = path.join(rootDir, '.brainai.config.json');

      // ---- Brain directory ------------------------------------------------
      if (!fs.existsSync(brainDir)) {
        console.log(
          chalk.yellow('  ⚠  Brain directory does not exist yet.')
        );
        console.log(
          chalk.gray(`     Run ${chalk.white('brainai scan')} to generate brain files.\n`)
        );
        return;
      }

      console.log(chalk.green('  ✔ Brain directory exists'));

      // ---- Snapshot info ---------------------------------------------------
      if (fs.existsSync(snapshotPath)) {
        try {
          const raw = fs.readFileSync(snapshotPath, 'utf-8');
          const snapshot = JSON.parse(raw);
          const fileCount = snapshot.files
            ? Object.keys(snapshot.files).length
            : 0;

          console.log(chalk.white(`  Files tracked    : ${fileCount}`));

          if (snapshot.generatedAt) {
            const date = new Date(snapshot.generatedAt);
            console.log(chalk.white(`  Last generated   : ${date.toLocaleString()}`));

            // Elapsed time since last generation
            const elapsedMs = Date.now() - date.getTime();
            const elapsedMin = Math.floor(elapsedMs / 60000);
            if (elapsedMin < 1) {
              console.log(chalk.gray('  (less than a minute ago)'));
            } else if (elapsedMin < 60) {
              console.log(chalk.gray(`  (${elapsedMin} minute(s) ago)`));
            } else {
              const hours = Math.floor(elapsedMin / 60);
              console.log(chalk.gray(`  (${hours} hour(s) ago)`));
            }
          }
        } catch (err) {
          console.log(chalk.yellow(`  ⚠  Snapshot exists but is unreadable: ${err.message}`));
        }
      } else {
        console.log(chalk.yellow('  ⚠  No snapshot found'));
      }

      // ---- Config info ----------------------------------------------------
      if (fs.existsSync(configPath)) {
        console.log(chalk.green('  ✔ Config file exists'));
        if (config.verbose) {
          try {
            const raw = fs.readFileSync(configPath, 'utf-8');
            console.log(chalk.gray(`\n  Config contents:\n${raw}`));
          } catch (_err) {
            // Ignore read errors in verbose mode
          }
        }
      } else {
        console.log(chalk.gray('  ℹ  No config file (using defaults)'));
      }

      // ---- Output files ---------------------------------------------------
      try {
        const outputFiles = fs.readdirSync(brainDir).filter((f) => !f.startsWith('.'));
        if (outputFiles.length > 0) {
          console.log(chalk.white(`\n  Output files (${outputFiles.length}):`));
          for (const file of outputFiles) {
            const filePath = path.join(brainDir, file);
            const stat = fs.statSync(filePath);
            const sizeKB = (stat.size / 1024).toFixed(1);
            console.log(chalk.gray(`    • ${file} (${sizeKB} KB)`));
          }
        }
      } catch (_err) {
        // Directory read failed — already reported above
      }
    })
  );

// ---------------------------------------------------------------------------
// Command: init
// ---------------------------------------------------------------------------

program
  .command('init [dir]')
  .description('Initialise BrainAI in a project')
  .option('-v, --verbose', 'Show detailed output')
  .action(
    withBoilerplate(async (rootDir, _config, _cmdOptions) => {
      console.log(chalk.white(`🚀 Initialising BrainAI in: ${chalk.bold(rootDir)}\n`));

      // ---- 1. Create .brainai.config.json ---------------------------------
      const configPath = path.join(rootDir, '.brainai.config.json');

      if (fs.existsSync(configPath)) {
        console.log(chalk.gray('  ℹ  Config file already exists — skipping.'));
      } else {
        const defaultConfig = {
          output: '.brain',
          format: ['markdown', 'json'],
          ignore: [],
          watch: {
            debounce: 300,
            persistent: true,
          },
          verbose: false,
        };

        fs.writeFileSync(
          configPath,
          JSON.stringify(defaultConfig, null, 2) + '\n',
          'utf-8'
        );
        console.log(chalk.green('  ✔ Created .brainai.config.json'));
      }

      // ---- 2. Create .brainignore -----------------------------------------
      const brainignorePath = path.join(rootDir, '.brainignore');

      if (fs.existsSync(brainignorePath)) {
        console.log(chalk.gray('  ℹ  .brainignore already exists — skipping.'));
      } else {
        const defaultIgnore = [
          '# Dependencies',
          'node_modules/',
          'vendor/',
          '.venv/',
          '',
          '# Build outputs',
          'dist/',
          'build/',
          'out/',
          '',
          '# IDE & Editor',
          '.vscode/',
          '.idea/',
          '*.swp',
          '',
          '# Version control',
          '.git/',
          '',
          '# OS files',
          '.DS_Store',
          'Thumbs.db',
          '',
          '# BrainAI output',
          '.brain/',
          '',
          '# Package manager locks',
          'package-lock.json',
          'yarn.lock',
          'pnpm-lock.yaml',
          '',
          '# Minified / generated',
          '*.min.js',
          '*.min.css',
          '*.map',
          '',
          '# Media & binary',
          '*.png',
          '*.jpg',
          '*.gif',
          '*.ico',
          '*.svg',
          '*.pdf',
          '*.zip',
          '*.exe',
          '',
          '# Logs',
          '*.log',
          'logs/',
          '',
          '# Environment',
          '.env',
          '.env.*',
          '',
        ].join('\n');

        fs.writeFileSync(brainignorePath, defaultIgnore, 'utf-8');
        console.log(chalk.green('  ✔ Created .brainignore'));
      }

      // ---- 3. Create .brain/ output directory -----------------------------
      const brainDir = path.join(rootDir, '.brain');
      if (!fs.existsSync(brainDir)) {
        fs.mkdirSync(brainDir, { recursive: true });
        console.log(chalk.green('  ✔ Created .brain/ directory'));
      }

      // ---- 4. Add .brain/ to .gitignore (if git project) ------------------
      const gitDir = path.join(rootDir, '.git');
      const gitignorePath = path.join(rootDir, '.gitignore');

      if (fs.existsSync(gitDir)) {
        let gitignoreContent = '';
        if (fs.existsSync(gitignorePath)) {
          gitignoreContent = fs.readFileSync(gitignorePath, 'utf-8');
        }

        // Check if .brain/ is already listed (with or without trailing slash)
        const brainPattern = /^\.brain\/?$/m;
        if (!brainPattern.test(gitignoreContent)) {
          // Ensure we start on a new line
          const separator = gitignoreContent.endsWith('\n') ? '' : '\n';
          const addition = `${separator}\n# BrainAI output\n.brain/\n`;
          fs.appendFileSync(gitignorePath, addition, 'utf-8');
          console.log(chalk.green('  ✔ Added .brain/ to .gitignore'));
        } else {
          console.log(chalk.gray('  ℹ  .brain/ already in .gitignore'));
        }
      } else {
        console.log(chalk.gray('  ℹ  Not a git project — skipping .gitignore update'));
      }

      // ---- Done -----------------------------------------------------------
      console.log(
        chalk.cyan('\n✨ BrainAI initialised! Run ') +
        chalk.white.bold('brainai scan') +
        chalk.cyan(' to generate your first brain.\n')
      );
    })
  );

// ---------------------------------------------------------------------------
// Global options & program setup
// ---------------------------------------------------------------------------

program
  .name('brainai')
  .version(packageVersion, '-V, --version', 'Show BrainAI version')
  .description('🧠 BrainAI — The AI Brain for your codebase')
  .option('-v, --verbose', 'Show detailed output')
  .option('-c, --config <path>', 'Custom config file path');

// Show help if no command is provided
program.on('command:*', () => {
  console.error(
    chalk.red(`\n  Unknown command: ${program.args.join(' ')}\n`)
  );
  program.outputHelp();
  process.exitCode = 1;
});

// ---------------------------------------------------------------------------
// Parse & run
// ---------------------------------------------------------------------------

program.parse(process.argv);

// If no command was given, show help
if (!process.argv.slice(2).length) {
  showBanner();
  program.outputHelp();
}
