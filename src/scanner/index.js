/**
 * @file index.js
 * @description Scanner orchestrator — coordinates file discovery, dependency
 * parsing, code analysis, and architecture detection into a single unified
 * scan pipeline.
 *
 * Two entry points are exported:
 *   • `scan(rootDir, config)`             — full project scan
 *   • `scanIncremental(rootDir, …)`       — re-analyse only changed files
 *
 * Progress is reported via `ora` spinners and `chalk`-coloured console output.
 *
 * @module scanner/index
 */

'use strict';

const path = require('path');
const chalk = require('chalk');
const ora = require('ora');

const { discoverFiles } = require('./fileDiscovery');
const { analyzeFile, analyzeFiles } = require('./codeAnalyzer');
const { parseDependencies } = require('./depParser');

// ────────────────────────────────────────────────────────────────────────────
// Architecture detection helpers
// ────────────────────────────────────────────────────────────────────────────

/**
 * Well-known architectural patterns with the directory/file heuristics that
 * identify them.
 *
 * Each entry contains:
 *   - `name`         — human-readable pattern label
 *   - `description`  — one-line explanation
 *   - `indicators`   — array of regex patterns that, when matched against
 *                       the project's relative directory list, hint at this
 *                       architecture
 *   - `weight`       — how many indicators must match before we consider
 *                       the pattern detected (default 2)
 */
const ARCHITECTURE_PATTERNS = [
  {
    name: 'MVC',
    description: 'Model–View–Controller — separates data, presentation, and control flow',
    indicators: [/\bmodels?\b/i, /\bviews?\b/i, /\bcontrollers?\b/i],
    weight: 2,
  },
  {
    name: 'MVVM',
    description: 'Model–View–ViewModel — uses view-models to mediate between view and model',
    indicators: [/\bmodels?\b/i, /\bviews?\b/i, /\bviewmodels?\b/i],
    weight: 2,
  },
  {
    name: 'Clean Architecture',
    description: 'Layered architecture with domain, use-cases, and infrastructure separation',
    indicators: [/\bdomain\b/i, /\buse.?cases?\b/i, /\bentities\b/i, /\binfrastructure\b/i],
    weight: 2,
  },
  {
    name: 'Hexagonal',
    description: 'Ports and adapters — isolates core logic from external systems',
    indicators: [/\bports?\b/i, /\badapters?\b/i, /\bdomain\b/i],
    weight: 2,
  },
  {
    name: 'Microservices',
    description: 'Multiple independently deployable services',
    indicators: [/\bservices?\b/i, /\bgateway\b/i, /\bapi\b/i, /docker-compose/i],
    weight: 3,
  },
  {
    name: 'Layered',
    description: 'Traditional layered architecture — presentation, business, data access',
    indicators: [/\bpresentation\b/i, /\bbusiness\b/i, /\bdata\b/i, /\bservices?\b/i],
    weight: 2,
  },
  {
    name: 'Component-Based',
    description: 'UI component architecture — common in React / Vue / Angular projects',
    indicators: [/\bcomponents?\b/i, /\bpages?\b/i, /\bhooks?\b/i, /\bcontexts?\b/i],
    weight: 2,
  },
  {
    name: 'Feature-Based',
    description: 'Organised by feature / domain slice rather than technical layer',
    indicators: [/\bfeatures?\b/i, /\bmodules?\b/i, /\bslices?\b/i],
    weight: 2,
  },
  {
    name: 'Serverless',
    description: 'Cloud function / serverless deployment model',
    indicators: [/\bfunctions?\b/i, /\blambda\b/i, /serverless\.yml/i, /netlify\.toml/i],
    weight: 2,
  },
  {
    name: 'Monorepo',
    description: 'Multi-package repository managed by a workspace tool',
    indicators: [/\bpackages?\b/i, /\bworkspaces?\b/i, /\bapps?\b/i, /lerna\.json/i],
    weight: 2,
  },
];

/**
 * Detect the dominant architectural pattern by matching directory names and
 * file paths against known heuristics.
 *
 * @param   {string[]} directories  Relative directory paths from the project
 * @param   {Array}    fileList     Discovered file descriptors
 * @returns {{ pattern: string, description: string }}
 */
function detectArchitecture(directories, fileList) {
  // Combine directories and a few notable file names for matching
  const allPaths = [
    ...directories,
    ...fileList.map((f) => f.path || f),
  ];

  let bestMatch = { pattern: 'Flat', description: 'Simple flat project structure' };
  let bestScore = 0;

  for (const arch of ARCHITECTURE_PATTERNS) {
    let score = 0;
    for (const indicator of arch.indicators) {
      if (allPaths.some((p) => indicator.test(p))) {
        score++;
      }
    }

    if (score >= (arch.weight || 2) && score > bestScore) {
      bestScore = score;
      bestMatch = { pattern: arch.name, description: arch.description };
    }
  }

  return bestMatch;
}

// ────────────────────────────────────────────────────────────────────────────
// Source file filter
// ────────────────────────────────────────────────────────────────────────────

/** Categories considered "source code" worth deep-analysing. */
const ANALYSABLE_CATEGORIES = new Set([
  'source',
  'script',
]);

/**
 * Filter a file list to only those categories worth running code analysis on.
 *
 * @param   {Array} files  File descriptors from `discoverFiles`
 * @returns {Array}
 */
function filterSourceFiles(files) {
  return files.filter((f) => ANALYSABLE_CATEGORIES.has(f.category));
}

// ────────────────────────────────────────────────────────────────────────────
// Public API — full scan
// ────────────────────────────────────────────────────────────────────────────

/**
 * Run a full project scan: discover files → parse dependencies → analyse
 * source code → detect architecture.
 *
 * @param   {string} rootDir  Absolute path to the project root
 * @param   {object} [config] Optional configuration overrides
 * @returns {Promise<{
 *   timestamp: number,
 *   rootDir: string,
 *   files: object,
 *   dependencies: object,
 *   analysis: Array,
 *   architecture: { pattern: string, description: string },
 *   frameworks: string[],
 *   projectType: string
 * }>}
 */
async function scan(rootDir, config) {
  rootDir = path.resolve(rootDir);
  const startTime = Date.now();

  console.log(chalk.bold.cyan('\n🧠 BrainAI Scanner\n'));

  // ── Step 1: File Discovery ──────────────────────────────────────────────

  const spinnerDiscover = ora({
    text: chalk.blue('Discovering files…'),
    spinner: 'dots',
  }).start();

  let filesResult;
  try {
    filesResult = await discoverFiles(rootDir, config);
    spinnerDiscover.succeed(
      chalk.green(`Discovered ${filesResult.stats.totalFiles} files in ${filesResult.stats.totalDirs} directories`)
    );
  } catch (err) {
    spinnerDiscover.fail(chalk.red('File discovery failed'));
    throw err;
  }

  // ── Step 2: Dependency Parsing ──────────────────────────────────────────

  const spinnerDeps = ora({
    text: chalk.blue('Parsing dependencies…'),
    spinner: 'dots',
  }).start();

  let depsResult;
  try {
    depsResult = await parseDependencies(rootDir, filesResult.files);
    const depCount = depsResult.dependencies.length;
    const fwList = depsResult.frameworks.length
      ? ` — frameworks: ${depsResult.frameworks.join(', ')}`
      : '';
    spinnerDeps.succeed(
      chalk.green(`Found ${depCount} dependencies${fwList}`)
    );
  } catch (err) {
    spinnerDeps.warn(chalk.yellow('Dependency parsing encountered errors'));
    depsResult = {
      packageManager: '',
      name: '',
      version: '',
      description: '',
      dependencies: [],
      scripts: {},
      frameworks: [],
      projectType: 'Unknown',
    };
  }

  // ── Step 3: Code Analysis ──────────────────────────────────────────────

  const sourceFiles = filterSourceFiles(filesResult.files);

  const spinnerAnalyze = ora({
    text: chalk.blue(`Analyzing ${sourceFiles.length} source files…`),
    spinner: 'dots',
  }).start();

  let analysisResults = [];
  try {
    if (sourceFiles.length > 0) {
      // Temporarily suppress console.log from analyzeFiles progress
      // (the spinner is already showing progress)
      analysisResults = await analyzeFiles(sourceFiles, rootDir);
    }
    spinnerAnalyze.succeed(
      chalk.green(`Analyzed ${analysisResults.length} source files`)
    );
  } catch (err) {
    spinnerAnalyze.warn(chalk.yellow('Code analysis encountered errors'));
  }

  // ── Step 4: Architecture Detection ──────────────────────────────────────

  const spinnerArch = ora({
    text: chalk.blue('Detecting architecture patterns…'),
    spinner: 'dots',
  }).start();

  let architecture;
  try {
    architecture = detectArchitecture(filesResult.directories, filesResult.files);
    spinnerArch.succeed(
      chalk.green(`Architecture: ${architecture.pattern}`)
    );
  } catch (_err) {
    architecture = { pattern: 'Unknown', description: '' };
    spinnerArch.warn(chalk.yellow('Architecture detection skipped'));
  }

  // ── Compose final result ────────────────────────────────────────────────

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(chalk.dim(`\n  Scan completed in ${elapsed}s\n`));

  return formatScanResult(filesResult, depsResult, analysisResults, architecture, rootDir);
}

// ────────────────────────────────────────────────────────────────────────────
// Public API — incremental scan
// ────────────────────────────────────────────────────────────────────────────

/**
 * Incrementally re-analyse only the files that have changed, merging the
 * new results with existing scan data.
 *
 * This is significantly faster than a full scan when only a handful of
 * files have been modified (e.g. during watch mode).
 *
 * @param   {string}   rootDir       Absolute path to the project root
 * @param   {string[]} changedFiles  Array of relative paths that changed
 * @param   {object}   [config]      Optional configuration overrides
 * @param   {object}   [existingData] Previous scan result to merge into.
 *          If omitted a fresh full scan is performed first.
 * @returns {Promise<object>}  Updated scan result (same shape as `scan`)
 */
async function scanIncremental(rootDir, changedFiles, config, existingData) {
  rootDir = path.resolve(rootDir);

  // If we don't have existing data, fall back to a full scan
  if (!existingData) {
    console.log(chalk.yellow('  No existing scan data — running full scan'));
    return scan(rootDir, config);
  }

  console.log(chalk.cyan(`\n🔄 Incremental scan — ${changedFiles.length} changed file(s)\n`));

  const startTime = Date.now();

  // ── Re-discover files (fast — needed to catch additions / deletions) ────

  const spinnerDiscover = ora({
    text: chalk.blue('Re-discovering files…'),
    spinner: 'dots',
  }).start();

  let filesResult;
  try {
    filesResult = await discoverFiles(rootDir, config);
    spinnerDiscover.succeed(
      chalk.green(`Discovered ${filesResult.stats.totalFiles} files`)
    );
  } catch (err) {
    spinnerDiscover.fail(chalk.red('File discovery failed'));
    throw err;
  }

  // ── Re-parse dependencies if any manifest changed ───────────────────────

  const MANIFEST_NAMES = new Set([
    'package.json', 'requirements.txt', 'Pipfile', 'pyproject.toml',
    'go.mod', 'Cargo.toml', 'pom.xml', 'composer.json', 'Gemfile',
  ]);
  const manifestChanged = changedFiles.some((f) => {
    const basename = path.basename(f);
    return MANIFEST_NAMES.has(basename) || basename.endsWith('.csproj');
  });

  let depsResult = existingData.dependencies;
  if (manifestChanged) {
    const spinnerDeps = ora({
      text: chalk.blue('Re-parsing dependencies…'),
      spinner: 'dots',
    }).start();
    try {
      depsResult = await parseDependencies(rootDir, filesResult.files);
      spinnerDeps.succeed(chalk.green(`Updated dependencies (${depsResult.dependencies.length})`));
    } catch (_err) {
      spinnerDeps.warn(chalk.yellow('Dependency re-parse encountered errors'));
    }
  }

  // ── Re-analyse only changed source files ────────────────────────────────

  const sourceFiles = filterSourceFiles(filesResult.files);
  const changedSet = new Set(changedFiles.map((f) => f.replace(/\\/g, '/')));
  const filesToReAnalyse = sourceFiles.filter((f) => changedSet.has(f.path));

  // Build an index of existing analysis results keyed by file path
  const analysisMap = new Map();
  const existingAnalysesList = existingData.analyses || existingData.analysis || [];
  if (existingAnalysesList) {
    for (const a of existingAnalysesList) {
      analysisMap.set(a.filePath, a);
    }
  }

  if (filesToReAnalyse.length > 0) {
    const spinnerAnalyze = ora({
      text: chalk.blue(`Re-analysing ${filesToReAnalyse.length} changed file(s)…`),
      spinner: 'dots',
    }).start();

    try {
      for (const fileInfo of filesToReAnalyse) {
        try {
          const result = await analyzeFile(fileInfo.absolutePath, rootDir);
          analysisMap.set(result.filePath, result);
        } catch (err) {
          console.warn(`  ⚠  Skipping ${fileInfo.path}: ${err.message}`);
        }
      }
      spinnerAnalyze.succeed(chalk.green(`Re-analysed ${filesToReAnalyse.length} file(s)`));
    } catch (_err) {
      spinnerAnalyze.warn(chalk.yellow('Incremental analysis encountered errors'));
    }
  }

  // Remove analysis entries for files that no longer exist
  const currentFilePaths = new Set(filesResult.files.map((f) => f.path));
  for (const key of analysisMap.keys()) {
    if (!currentFilePaths.has(key)) {
      analysisMap.delete(key);
    }
  }

  // ── Detect architecture (cheap, always re-run) ─────────────────────────

  const architecture = detectArchitecture(filesResult.directories, filesResult.files);

  // ── Compose updated result ──────────────────────────────────────────────

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(chalk.dim(`\n  Incremental scan completed in ${elapsed}s\n`));

  return formatScanResult(filesResult, depsResult, Array.from(analysisMap.values()), architecture, rootDir);
}

/**
 * Format raw scan data into the structured schema expected by generators.
 */
function formatScanResult(filesResult, depsResult, analysisResults, architecture, rootDir) {
  // Safe defaults
  const files = filesResult || { files: [], directories: [], stats: { totalFiles: 0, totalDirs: 0, byLanguage: {}, byCategory: {} } };
  const deps = depsResult || { name: '', version: '', description: '', projectType: 'Unknown', packageManager: 'Unknown', frameworks: [], dependencies: [], scripts: {} };
  const analysesList = analysisResults || [];
  const arch = architecture || { pattern: 'Unknown', description: '' };

  // Calculate primaryLanguage
  let primaryLanguage = 'Unknown';
  if (files.stats && files.stats.byLanguage) {
    let maxCount = 0;
    for (const [lang, count] of Object.entries(files.stats.byLanguage)) {
      if (count > maxCount) {
        maxCount = count;
        primaryLanguage = lang;
      }
    }
  }

  // Calculate totalLOC
  const totalLOC = analysesList.reduce((sum, f) => sum + (f.linesOfCode || 0), 0);

  // Map project block
  const project = {
    name: deps.name || path.basename(rootDir),
    version: deps.version || '1.0.0',
    description: deps.description || '',
    type: deps.projectType || 'Unknown',
    projectType: deps.projectType || 'Unknown',
    primaryLanguage,
    frameworks: deps.frameworks || [],
    architecture: arch.pattern || 'Unknown',
    packageManager: deps.packageManager || 'Unknown',
  };

  // Map stats block
  const stats = {
    totalFiles: files.stats.totalFiles || 0,
    totalDirs: files.stats.totalDirs || 0,
    totalLOC,
    byLanguage: files.stats.byLanguage || {},
    byCategory: files.stats.byCategory || {},
  };

  // Map fileTree
  const analysisMap = new Map(analysesList.map(a => [a.filePath, a]));
  const fileTree = (files.files || []).map(f => {
    const analysis = analysisMap.get(f.path) || {};
    return {
      path: f.path,
      language: f.language || 'Unknown',
      category: f.category || 'other',
      linesOfCode: analysis.linesOfCode || 0,
      exports: (analysis.exports || []).map(e => e.name || e),
      imports: (analysis.imports || []).map(i => i.module || i),
    };
  });

  // Map analyses
  const analyses = analysesList.map(a => ({
    ...a,
    description: a.fileDescription || a.description || '',
    summary: a.fileDescription || a.summary || '',
    // Ensure compatibility with different ways imports/exports/functions are read
    imports: (a.imports || []).map(i => ({
      source: i.module,
      name: i.module,
      module: i.module,
      names: i.names || []
    })),
  }));

  // Map dependencies
  const production = [];
  const development = [];
  if (deps.dependencies) {
    for (const dep of deps.dependencies) {
      const item = {
        name: dep.name,
        version: dep.version,
        purpose: dep.purpose || '',
      };
      if (dep.isDev) {
        development.push(item);
      } else {
        production.push(item);
      }
    }
  }
  const dependencies = { production, development };

  // Map importGraph
  const importGraph = {};
  for (const analysis of analysesList) {
    if (analysis.imports && analysis.imports.length > 0) {
      importGraph[analysis.filePath] = analysis.imports.map(imp => imp.module);
    }
  }

  // Map scripts
  const scripts = deps.scripts || {};

  // Map patterns
  const patterns = [];
  if (deps.packageManager && deps.packageManager !== 'Unknown') {
    patterns.push(`Uses ${deps.packageManager} for package management`);
  }
  if (primaryLanguage && primaryLanguage !== 'Unknown') {
    patterns.push(`Primary language is ${primaryLanguage}`);
  }
  if (arch.pattern && arch.pattern !== 'Flat' && arch.pattern !== 'Unknown') {
    patterns.push(`Follows ${arch.pattern} architecture style`);
  }
  if (deps.frameworks && deps.frameworks.length > 0) {
    for (const fw of deps.frameworks) {
      patterns.push(`Uses ${fw} framework`);
    }
  }

  // Map dirs
  const dirs = files.directories || [];

  return {
    timestamp: Date.now(),
    rootDir,
    project,
    stats,
    fileTree,
    analyses,
    dependencies,
    importGraph,
    scripts,
    patterns,
    dirs,
    // raw values for backward compatibility
    files: filesResult,
    architecture: arch,
    frameworks: deps.frameworks || [],
    projectType: deps.projectType || 'Unknown',
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Exports
// ────────────────────────────────────────────────────────────────────────────

module.exports = {
  scan,
  scanIncremental,
};
