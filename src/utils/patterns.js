'use strict';

/**
 * @module patterns
 * @description Code pattern recognition — framework, architecture, and project
 * type detection based on file lists, directory structures, and dependency
 * manifests.
 *
 * All detection functions are intentionally side-effect-free and operate on
 * plain arrays / objects so they can be used in both CLI and programmatic
 * contexts.
 */

const path = require('path');

// ---------------------------------------------------------------------------
// Framework Signatures
// ---------------------------------------------------------------------------

/**
 * Rules used to detect frameworks and major libraries.
 *
 * Each key is a human-readable framework name.  The value object may include:
 * - `files`       — sentinel file names whose mere presence signals the framework
 * - `deps`        — package / module names that appear in dependency manifests
 * - `patterns`    — regexes matched against source-code content or file paths
 * - `configFiles` — manifest files where `deps` should be searched for
 *
 * @type {Object.<string, FrameworkSignature>}
 */
const FRAMEWORK_SIGNATURES = {
  // ── JavaScript / TypeScript ─────────────────────────────────────────────
  'React': {
    files: ['package.json'],
    deps: ['react', 'react-dom'],
    patterns: [/from\s+['"]react['"]/],
  },
  'Next.js': {
    files: ['next.config.js', 'next.config.mjs', 'next.config.ts'],
    deps: ['next'],
  },
  'Vue.js': {
    files: ['vue.config.js'],
    deps: ['vue'],
    patterns: [/\.vue$/],
  },
  'Nuxt.js': {
    files: ['nuxt.config.js', 'nuxt.config.ts'],
    deps: ['nuxt'],
  },
  'Angular': {
    files: ['angular.json', '.angular-cli.json'],
    deps: ['@angular/core'],
  },
  'Svelte': {
    files: ['svelte.config.js'],
    deps: ['svelte'],
  },
  'Express': {
    deps: ['express'],
  },
  'Fastify': {
    deps: ['fastify'],
  },
  'Nest.js': {
    deps: ['@nestjs/core'],
  },
  'Electron': {
    deps: ['electron'],
  },

  // ── Python ──────────────────────────────────────────────────────────────
  'Django': {
    files: ['manage.py', 'settings.py'],
    deps: ['django'],
    configFiles: ['requirements.txt', 'Pipfile', 'pyproject.toml'],
  },
  'Flask': {
    deps: ['flask'],
    configFiles: ['requirements.txt', 'Pipfile', 'pyproject.toml'],
  },
  'FastAPI': {
    deps: ['fastapi'],
    configFiles: ['requirements.txt', 'Pipfile', 'pyproject.toml'],
  },

  // ── Java ────────────────────────────────────────────────────────────────
  'Spring Boot': {
    files: ['pom.xml', 'build.gradle'],
    patterns: [/spring-boot/, /@SpringBootApplication/],
  },

  // ── C# / .NET ──────────────────────────────────────────────────────────
  '.NET': {
    files: ['*.csproj', '*.sln'],
    patterns: [/Microsoft\.NET/, /using\s+System/],
  },
  'ASP.NET': {
    patterns: [/Microsoft\.AspNetCore/, /\[ApiController\]/],
  },

  // ── Go ──────────────────────────────────────────────────────────────────
  'Gin': {
    files: ['go.mod'],
    deps: ['github.com/gin-gonic/gin'],
  },
  'Echo': {
    files: ['go.mod'],
    deps: ['github.com/labstack/echo'],
  },

  // ── Rust ────────────────────────────────────────────────────────────────
  'Actix': {
    files: ['Cargo.toml'],
    deps: ['actix-web'],
  },
  'Rocket': {
    files: ['Cargo.toml'],
    deps: ['rocket'],
  },
  'Tokio': {
    files: ['Cargo.toml'],
    deps: ['tokio'],
  },
};

// ---------------------------------------------------------------------------
// Architecture Patterns
// ---------------------------------------------------------------------------

/**
 * Heuristic rules for detecting high-level architecture styles based on the
 * presence of specific directory names in the project tree.
 *
 * @type {Object.<string, ArchitecturePattern>}
 */
const ARCHITECTURE_PATTERNS = {
  'MVC': {
    indicators: ['controllers', 'models', 'views'],
    description: 'Model-View-Controller',
  },
  'Component-Based': {
    indicators: ['components', 'hooks', 'contexts'],
    description: 'Component-Based Architecture (React/Vue/Angular)',
  },
  'Microservices': {
    indicators: ['services', 'gateway', 'docker-compose'],
    description: 'Microservices Architecture',
  },
  'Clean Architecture': {
    indicators: ['domain', 'usecases', 'repositories', 'entities'],
    description: 'Clean/Hexagonal Architecture',
  },
  'Layered': {
    indicators: ['api', 'services', 'repositories', 'models'],
    description: 'Layered Architecture',
  },
  'Serverless': {
    indicators: ['functions', 'serverless.yml', 'lambda'],
    description: 'Serverless Architecture',
  },
  'Monorepo': {
    indicators: ['packages', 'lerna.json', 'pnpm-workspace.yaml', 'turbo.json'],
    description: 'Monorepo',
  },
};

// ---------------------------------------------------------------------------
// Project Types
// ---------------------------------------------------------------------------

/**
 * Rules for classifying the overall project type (Frontend, Backend, etc.).
 *
 * @type {Object.<string, ProjectTypeRule>}
 */
const PROJECT_TYPES = {
  'Frontend': {
    indicators: ['src/components', 'src/pages', 'public/index.html', 'index.html'],
    frameworks: ['React', 'Vue.js', 'Angular', 'Svelte'],
  },
  'Backend': {
    indicators: ['src/controllers', 'src/routes', 'src/middleware'],
    frameworks: ['Express', 'Fastify', 'Nest.js', 'Django', 'Flask', 'FastAPI', 'Spring Boot', 'Gin'],
  },
  'Full-Stack': {
    indicators: ['client', 'server', 'frontend', 'backend'],
    frameworks: ['Next.js', 'Nuxt.js'],
  },
  'Library': {
    indicators: ['src/index', 'lib/'],
    patterns: [/"main"/, /"module"/, /"exports"/],
  },
  'CLI Tool': {
    indicators: ['bin/'],
    patterns: [/"bin":/],
  },
  'Desktop App': {
    frameworks: ['Electron'],
  },
  'Mobile App': {
    frameworks: ['React Native'],
    indicators: ['android', 'ios'],
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Normalise a file path to forward-slash segments for cross-platform matching.
 *
 * @private
 * @param {string} filePath
 * @returns {string}
 */
function normalisePath(filePath) {
  return filePath.replace(/\\/g, '/');
}

/**
 * Check whether any element of `needles` appears in the `haystack` array.
 * Comparison is case-insensitive on basenames.
 *
 * @private
 * @param {string[]} haystack — file paths or basenames
 * @param {string[]} needles  — sentinel names (may contain globs like *.csproj)
 * @returns {boolean}
 */
function hasAnyFile(haystack, needles) {
  if (!needles || needles.length === 0) return false;

  const normHaystack = haystack.map((f) => normalisePath(f));

  return needles.some((needle) => {
    // Support simple glob patterns like "*.csproj"
    if (needle.startsWith('*')) {
      const suffix = needle.slice(1); // e.g. ".csproj"
      return normHaystack.some((f) => {
        const base = path.basename(f);
        return base.endsWith(suffix);
      });
    }
    // Exact basename match
    return normHaystack.some((f) => {
      const base = path.basename(f);
      return base === needle;
    });
  });
}

/**
 * Check whether any of the `depNames` exist inside the `dependencies` object
 * or array.
 *
 * @private
 * @param {string[]|Object} dependencies — either an array of dep names or a
 *   package.json-style object whose keys are dep names
 * @param {string[]} depNames — dependency identifiers to look for
 * @returns {boolean}
 */
function hasAnyDep(dependencies, depNames) {
  if (!dependencies || !depNames || depNames.length === 0) return false;

  const depSet = Array.isArray(dependencies)
    ? new Set(dependencies)
    : new Set(Object.keys(dependencies));

  return depNames.some((d) => depSet.has(d));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Detect frameworks present in a project.
 *
 * The detection checks three signals for each framework:
 * 1. **Sentinel files** — well-known config or entry-point files.
 * 2. **Dependencies** — names found in a dependency manifest.
 * 3. **Patterns** — regexes matched against the full file list.
 *
 * A framework is considered "detected" when **any** of its signals match.
 *
 * @param {string[]} fileList — flat list of file paths (relative or absolute)
 * @param {string[]|Object} [dependencies={}] — dependency names.  Pass an
 *   array of strings, or a package.json-style object whose keys are dep names.
 * @returns {string[]} sorted, deduplicated array of detected framework names
 *
 * @example
 *   detectFrameworks(
 *     ['package.json', 'next.config.js', 'src/app/page.tsx'],
 *     { react: '^18.0.0', next: '^14.0.0' }
 *   );
 *   // => ['Next.js', 'React']
 */
function detectFrameworks(fileList, dependencies) {
  if (!Array.isArray(fileList)) {
    throw new TypeError('fileList must be an array of file path strings');
  }

  const deps = dependencies || {};
  const detected = new Set();

  for (const [name, sig] of Object.entries(FRAMEWORK_SIGNATURES)) {
    // Signal 1 — sentinel files
    if (hasAnyFile(fileList, sig.files)) {
      // For file-only signals we still require deps or patterns if available,
      // unless no deps / patterns are defined (the file alone is enough).
      const hasDepsRule = sig.deps && sig.deps.length > 0;
      const hasPatternsRule = sig.patterns && sig.patterns.length > 0;

      if (!hasDepsRule && !hasPatternsRule) {
        detected.add(name);
        continue;
      }
    }

    // Signal 2 — dependency names
    if (hasAnyDep(deps, sig.deps)) {
      detected.add(name);
      continue;
    }

    // Signal 3 — regex patterns against file list entries
    if (sig.patterns && sig.patterns.length > 0) {
      const joined = fileList.join('\n');
      const matched = sig.patterns.some((re) => re.test(joined));
      if (matched) {
        detected.add(name);
      }
    }
  }

  return [...detected].sort();
}

/**
 * Detect the predominant architecture pattern for a project.
 *
 * Scoring is based on how many indicator directories / files are present.
 * The pattern with the highest ratio of matched indicators wins.
 *
 * @param {string[]} directoryNames — list of directory names (basenames)
 *   found in the project tree
 * @returns {{ name: string, description: string, confidence: number }|null}
 *   the best-matching architecture, or `null` if nothing matches
 *
 * @example
 *   detectArchitecture(['src', 'controllers', 'models', 'views', 'utils']);
 *   // => { name: 'MVC', description: 'Model-View-Controller', confidence: 1 }
 */
function detectArchitecture(directoryNames) {
  if (!Array.isArray(directoryNames)) {
    throw new TypeError('directoryNames must be an array of strings');
  }

  const normDirs = new Set(directoryNames.map((d) => d.toLowerCase()));

  let bestMatch = null;
  let bestScore = 0;

  for (const [name, pattern] of Object.entries(ARCHITECTURE_PATTERNS)) {
    const { indicators, description } = pattern;
    const matchCount = indicators.filter((ind) => normDirs.has(ind.toLowerCase())).length;

    if (matchCount === 0) continue;

    // Confidence = ratio of matched indicators to total indicators
    const confidence = matchCount / indicators.length;

    if (confidence > bestScore) {
      bestScore = confidence;
      bestMatch = { name, description, confidence: parseFloat(confidence.toFixed(2)) };
    }
  }

  return bestMatch;
}

/**
 * Classify the overall project type.
 *
 * Uses a weighted scoring approach:
 * - Each matching indicator path adds **1 point**.
 * - Each matching framework name adds **2 points** (frameworks are strong signals).
 * - Each matching pattern (against stringified package.json) adds **1 point**.
 *
 * @param {string[]} fileList — flat list of file paths in the project
 * @param {string[]} [frameworks=[]] — already-detected framework names
 *   (output of {@link detectFrameworks})
 * @param {Object} [packageJson=null] — parsed package.json (used for pattern
 *   matching against its stringified form)
 * @returns {{ type: string, score: number }|null} best-matching project type
 *   or `null`
 *
 * @example
 *   detectProjectType(
 *     ['src/components/App.tsx', 'src/pages/index.tsx', 'public/index.html'],
 *     ['React'],
 *     { name: 'my-app', dependencies: { react: '^18' } }
 *   );
 *   // => { type: 'Frontend', score: 4 }
 */
function detectProjectType(fileList, frameworks, packageJson) {
  if (!Array.isArray(fileList)) {
    throw new TypeError('fileList must be an array of file path strings');
  }

  const normFiles = fileList.map(normalisePath);
  const detectedFrameworks = new Set(frameworks || []);
  const pkgString = packageJson ? JSON.stringify(packageJson) : '';

  let bestType = null;
  let bestScore = 0;

  for (const [typeName, rule] of Object.entries(PROJECT_TYPES)) {
    let score = 0;

    // Indicator paths — check if any file path contains the indicator
    if (rule.indicators) {
      for (const indicator of rule.indicators) {
        const normIndicator = normalisePath(indicator);
        if (normFiles.some((f) => f.includes(normIndicator))) {
          score += 1;
        }
      }
    }

    // Framework overlap — strong signal
    if (rule.frameworks) {
      for (const fw of rule.frameworks) {
        if (detectedFrameworks.has(fw)) {
          score += 2;
        }
      }
    }

    // Pattern matching against package.json content
    if (rule.patterns && pkgString) {
      for (const re of rule.patterns) {
        if (re.test(pkgString)) {
          score += 1;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestType = { type: typeName, score };
    }
  }

  return bestType;
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  FRAMEWORK_SIGNATURES,
  ARCHITECTURE_PATTERNS,
  PROJECT_TYPES,
  detectFrameworks,
  detectArchitecture,
  detectProjectType,
};
