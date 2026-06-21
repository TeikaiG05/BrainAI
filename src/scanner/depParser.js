/**
 * @file depParser.js
 * @description Dependency file parser and framework/project-type detector.
 *
 * Reads well-known dependency manifests (package.json, requirements.txt,
 * pyproject.toml, go.mod, Cargo.toml, pom.xml, *.csproj, composer.json,
 * Gemfile, Pipfile) and returns a unified dependency model.
 *
 * Framework detection and project-type classification are delegated to
 * `../utils/patterns` — this module focuses on file I/O and parsing.
 *
 * @module scanner/depParser
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { detectFrameworks, detectProjectType } = require('../utils/patterns');

// ────────────────────────────────────────────────────────────────────────────
// Individual manifest parsers
// ────────────────────────────────────────────────────────────────────────────

/**
 * Parse a `package.json` file (Node.js / npm / yarn / pnpm).
 *
 * @param   {string} filePath  Absolute path to package.json
 * @returns {Promise<object>}  Normalised dependency descriptor
 */
async function parsePackageJson(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const pkg = JSON.parse(raw);

  const dependencies = [];

  // Production dependencies
  if (pkg.dependencies) {
    for (const [name, version] of Object.entries(pkg.dependencies)) {
      dependencies.push({ name, version, isDev: false });
    }
  }

  // Development dependencies
  if (pkg.devDependencies) {
    for (const [name, version] of Object.entries(pkg.devDependencies)) {
      dependencies.push({ name, version, isDev: true });
    }
  }

  return {
    packageManager: 'npm',
    name: pkg.name || '',
    version: pkg.version || '',
    description: pkg.description || '',
    dependencies,
    scripts: pkg.scripts || {},
    raw: pkg,
  };
}

/**
 * Parse a `requirements.txt` file (Python / pip).
 *
 * Lines may contain version specifiers (==, >=, ~=, !=) and comments (#).
 * Lines starting with `-r` (recursive includes) are noted but not followed.
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parseRequirementsTxt(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('-')) continue;

    // Split on the first version specifier
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*(?:([=<>!~]+)\s*(.+))?/);
    if (match) {
      dependencies.push({
        name: match[1],
        version: match[3] ? `${match[2]}${match[3]}`.trim() : '*',
        isDev: false,
      });
    }
  }

  return {
    packageManager: 'pip',
    name: '',
    version: '',
    description: '',
    dependencies,
    scripts: {},
  };
}

/**
 * Parse a `Pipfile` (Python / pipenv).
 *
 * Simple INI-like parsing — we look for `[packages]` and `[dev-packages]`
 * sections and extract `name = "version"` lines.
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parsePipfile(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];
  let currentSection = '';

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    // Section header
    const sectionMatch = line.match(/^\[(.+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].toLowerCase();
      continue;
    }

    if (currentSection === 'packages' || currentSection === 'dev-packages') {
      const pkgMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*["']?([^"']*)["']?/);
      if (pkgMatch) {
        dependencies.push({
          name: pkgMatch[1],
          version: pkgMatch[2] || '*',
          isDev: currentSection === 'dev-packages',
        });
      }
    }
  }

  return {
    packageManager: 'pip',
    name: '',
    version: '',
    description: '',
    dependencies,
    scripts: {},
  };
}

/**
 * Parse a `pyproject.toml` file (Python / Poetry / PEP 621).
 *
 * This is a lightweight, regex-based parser — we do NOT pull in a full TOML
 * library.  It handles the most common layouts:
 *   - `[project]` → name, version, description, dependencies list
 *   - `[tool.poetry.dependencies]` → poetry-style deps
 *   - `[tool.poetry.dev-dependencies]` → poetry-style dev deps
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parsePyprojectToml(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];
  let name = '';
  let version = '';
  let description = '';

  // Extract [project] metadata
  const nameMatch = raw.match(/^\s*name\s*=\s*"([^"]+)"/m);
  if (nameMatch) name = nameMatch[1];

  const versionMatch = raw.match(/^\s*version\s*=\s*"([^"]+)"/m);
  if (versionMatch) version = versionMatch[1];

  const descMatch = raw.match(/^\s*description\s*=\s*"([^"]+)"/m);
  if (descMatch) description = descMatch[1];

  // PEP 621 dependencies array
  const depsBlock = raw.match(/^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m);
  if (depsBlock) {
    const items = depsBlock[1].match(/"([^"]+)"/g) || [];
    for (const item of items) {
      const cleaned = item.replace(/"/g, '');
      const pkgMatch = cleaned.match(/^([A-Za-z0-9_.-]+)\s*(.*)?/);
      if (pkgMatch) {
        dependencies.push({
          name: pkgMatch[1],
          version: (pkgMatch[2] || '*').trim(),
          isDev: false,
        });
      }
    }
  }

  // Poetry-style deps sections
  let currentSection = '';
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();

    const sectionMatch = line.match(/^\[(.+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].toLowerCase();
      continue;
    }

    if (currentSection === 'tool.poetry.dependencies' ||
        currentSection === 'tool.poetry.dev-dependencies') {
      const pkgMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*["']?([^"'\n]*)["']?/);
      if (pkgMatch && pkgMatch[1] !== 'python') {
        dependencies.push({
          name: pkgMatch[1],
          version: pkgMatch[2] || '*',
          isDev: currentSection.includes('dev'),
        });
      }
    }
  }

  return {
    packageManager: 'pip',
    name,
    version,
    description,
    dependencies,
    scripts: {},
  };
}

/**
 * Parse a `go.mod` file (Go modules).
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parseGoMod(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];

  // Module name
  const moduleMatch = raw.match(/^module\s+(\S+)/m);
  const name = moduleMatch ? moduleMatch[1] : '';

  // Go version
  const goVerMatch = raw.match(/^go\s+(\S+)/m);
  const version = goVerMatch ? goVerMatch[1] : '';

  // require block
  const requireBlock = raw.match(/require\s*\(([\s\S]*?)\)/);
  if (requireBlock) {
    const lines = requireBlock[1].split('\n');
    for (const line of lines) {
      const depMatch = line.trim().match(/^(\S+)\s+(\S+)/);
      if (depMatch && !depMatch[1].startsWith('//')) {
        dependencies.push({
          name: depMatch[1],
          version: depMatch[2],
          isDev: false,
        });
      }
    }
  }

  // Single-line requires
  const singleRequires = raw.matchAll(/^require\s+(\S+)\s+(\S+)/gm);
  for (const m of singleRequires) {
    if (!dependencies.some((d) => d.name === m[1])) {
      dependencies.push({ name: m[1], version: m[2], isDev: false });
    }
  }

  return {
    packageManager: 'go',
    name,
    version,
    description: '',
    dependencies,
    scripts: {},
  };
}

/**
 * Parse a `Cargo.toml` file (Rust / Cargo).
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parseCargoToml(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];

  // Metadata from [package]
  const nameMatch = raw.match(/^\s*name\s*=\s*"([^"]+)"/m);
  const versionMatch = raw.match(/^\s*version\s*=\s*"([^"]+)"/m);
  const descMatch = raw.match(/^\s*description\s*=\s*"([^"]+)"/m);

  // Parse [dependencies] and [dev-dependencies]
  let currentSection = '';
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();

    const sectionMatch = line.match(/^\[(.+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].toLowerCase();
      continue;
    }

    if (currentSection === 'dependencies' || currentSection === 'dev-dependencies') {
      // name = "version" or name = { version = "…", … }
      const simpleMatch = line.match(/^([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"/);
      const complexMatch = line.match(/^([A-Za-z0-9_-]+)\s*=\s*\{.*version\s*=\s*"([^"]+)"/);
      const depMatch = simpleMatch || complexMatch;
      if (depMatch) {
        dependencies.push({
          name: depMatch[1],
          version: depMatch[2],
          isDev: currentSection === 'dev-dependencies',
        });
      }
    }
  }

  return {
    packageManager: 'cargo',
    name: nameMatch ? nameMatch[1] : '',
    version: versionMatch ? versionMatch[1] : '',
    description: descMatch ? descMatch[1] : '',
    dependencies,
    scripts: {},
  };
}

/**
 * Parse a `pom.xml` file (Java / Maven).
 *
 * Simple regex extraction — not a full XML parser.
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parsePomXml(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];

  // Project metadata
  const artifactMatch = raw.match(/<artifactId>([^<]+)<\/artifactId>/);
  const versionMatch = raw.match(/<version>([^<]+)<\/version>/);
  const descMatch = raw.match(/<description>([^<]+)<\/description>/);

  // Dependencies
  const depRegex = /<dependency>\s*<groupId>([^<]+)<\/groupId>\s*<artifactId>([^<]+)<\/artifactId>(?:\s*<version>([^<]*)<\/version>)?(?:\s*<scope>([^<]*)<\/scope>)?/g;
  let m;
  while ((m = depRegex.exec(raw)) !== null) {
    dependencies.push({
      name: `${m[1]}:${m[2]}`,
      version: m[3] || '',
      isDev: m[4] === 'test' || m[4] === 'provided',
    });
  }

  return {
    packageManager: 'maven',
    name: artifactMatch ? artifactMatch[1] : '',
    version: versionMatch ? versionMatch[1] : '',
    description: descMatch ? descMatch[1] : '',
    dependencies,
    scripts: {},
  };
}

/**
 * Parse a `*.csproj` file (.NET / NuGet).
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parseCsproj(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];

  // PackageReference elements
  const pkgRegex = /<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]+)")?/g;
  let m;
  while ((m = pkgRegex.exec(raw)) !== null) {
    dependencies.push({
      name: m[1],
      version: m[2] || '',
      isDev: false,
    });
  }

  // Project metadata from PropertyGroup
  const nameMatch = raw.match(/<AssemblyName>([^<]+)<\/AssemblyName>/);
  const versionMatch = raw.match(/<Version>([^<]+)<\/Version>/);
  const descMatch = raw.match(/<Description>([^<]+)<\/Description>/);

  return {
    packageManager: 'nuget',
    name: nameMatch ? nameMatch[1] : path.basename(filePath, '.csproj'),
    version: versionMatch ? versionMatch[1] : '',
    description: descMatch ? descMatch[1] : '',
    dependencies,
    scripts: {},
  };
}

/**
 * Parse a `composer.json` file (PHP / Composer).
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parseComposerJson(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const pkg = JSON.parse(raw);
  const dependencies = [];

  if (pkg.require) {
    for (const [name, version] of Object.entries(pkg.require)) {
      // Skip the PHP version constraint itself
      if (name === 'php') continue;
      dependencies.push({ name, version, isDev: false });
    }
  }

  if (pkg['require-dev']) {
    for (const [name, version] of Object.entries(pkg['require-dev'])) {
      dependencies.push({ name, version, isDev: true });
    }
  }

  return {
    packageManager: 'composer',
    name: pkg.name || '',
    version: pkg.version || '',
    description: pkg.description || '',
    dependencies,
    scripts: pkg.scripts || {},
  };
}

/**
 * Parse a `Gemfile` (Ruby / Bundler).
 *
 * @param   {string} filePath
 * @returns {Promise<object>}
 */
async function parseGemfile(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf-8');
  const dependencies = [];
  let inDevGroup = false;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    // Group detection
    if (/^group\s+:(?:development|test)/.test(line)) {
      inDevGroup = true;
      continue;
    }
    if (line === 'end') {
      inDevGroup = false;
      continue;
    }

    // gem 'name', 'version'
    const gemMatch = line.match(/gem\s+['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/);
    if (gemMatch) {
      dependencies.push({
        name: gemMatch[1],
        version: gemMatch[2] || '*',
        isDev: inDevGroup,
      });
    }
  }

  return {
    packageManager: 'bundler',
    name: '',
    version: '',
    description: '',
    dependencies,
    scripts: {},
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Parser registry — maps filename (or extension) to a parse function
// ────────────────────────────────────────────────────────────────────────────

/** @type {Record<string, (filePath: string) => Promise<object>>} */
const PARSERS = {
  'package.json': parsePackageJson,
  'requirements.txt': parseRequirementsTxt,
  'Pipfile': parsePipfile,
  'pyproject.toml': parsePyprojectToml,
  'go.mod': parseGoMod,
  'Cargo.toml': parseCargoToml,
  'pom.xml': parsePomXml,
  'composer.json': parseComposerJson,
  'Gemfile': parseGemfile,
};

/**
 * Check whether a filename is a `.csproj` file (handled separately because
 * the name varies per project).
 *
 * @param   {string} filename
 * @returns {boolean}
 */
function isCsproj(filename) {
  return filename.endsWith('.csproj');
}

// ────────────────────────────────────────────────────────────────────────────
// Public API
// ────────────────────────────────────────────────────────────────────────────

/**
 * Scan the project root for dependency manifests, parse them, detect
 * frameworks and project type.
 *
 * @param   {string} rootDir   Absolute path to the project root
 * @param   {Array}  [fileList]  Optional pre-discovered file list (from
 *          `discoverFiles`).  If provided, only files in this list are
 *          considered — avoids redundant disk access.
 * @returns {Promise<{
 *   packageManager: string,
 *   name: string,
 *   version: string,
 *   description: string,
 *   dependencies: Array<{ name: string, version: string, isDev: boolean }>,
 *   scripts: object,
 *   frameworks: string[],
 *   projectType: string
 * }>}
 */
async function parseDependencies(rootDir, fileList) {
  rootDir = path.resolve(rootDir);

  // Default empty result
  const result = {
    packageManager: '',
    name: '',
    version: '',
    description: '',
    dependencies: [],
    scripts: {},
    frameworks: [],
    projectType: 'Unknown',
  };

  // Candidate dependency files — either from the discovered file list or
  // from a quick directory scan of the root
  const candidates = [];

  if (fileList && fileList.length > 0) {
    // Filter fileList for dependency manifests at project root (depth 0 or 1)
    for (const f of fileList) {
      const rel = f.path || f;
      const basename = path.basename(rel);
      const depth = rel.split('/').length;

      if (depth <= 2 && (PARSERS[basename] || isCsproj(basename))) {
        candidates.push({
          name: basename,
          absolutePath: f.absolutePath || path.join(rootDir, rel),
        });
      }
    }
  } else {
    // Fallback: scan root directory entries directly
    try {
      const entries = await fs.promises.readdir(rootDir);
      for (const entry of entries) {
        if (PARSERS[entry] || isCsproj(entry)) {
          candidates.push({
            name: entry,
            absolutePath: path.join(rootDir, entry),
          });
        }
      }
    } catch (_err) {
      // Root unreadable — return empty result
      return result;
    }
  }

  // Parse each candidate — first successful parse sets the primary data
  let primaryParsed = false;
  const allDependencies = [];

  for (const candidate of candidates) {
    try {
      const parser = PARSERS[candidate.name] || (isCsproj(candidate.name) ? parseCsproj : null);
      if (!parser) continue;

      const parsed = await parser(candidate.absolutePath);

      // Accumulate dependencies from all manifests
      if (parsed.dependencies) {
        allDependencies.push(...parsed.dependencies);
      }

      // Use the first successfully parsed manifest as the primary source
      // for project metadata (name, version, description, scripts)
      if (!primaryParsed) {
        result.packageManager = parsed.packageManager || result.packageManager;
        result.name = parsed.name || result.name;
        result.version = parsed.version || result.version;
        result.description = parsed.description || result.description;
        result.scripts = parsed.scripts || result.scripts;
        primaryParsed = true;
      }
    } catch (err) {
      // Skip unparseable manifests gracefully
      console.warn(`  ⚠  Could not parse ${candidate.name}: ${err.message}`);
    }
  }

  // Deduplicate dependencies (same name keeps the first occurrence)
  const seen = new Set();
  for (const dep of allDependencies) {
    if (!seen.has(dep.name)) {
      seen.add(dep.name);
      result.dependencies.push(dep);
    }
  }

  // ── Framework and project type detection ────────────────────────────────

  const depNames = result.dependencies.map(d => d.name);
  const filePaths = (fileList || []).map(f => f.path || f);

  try {
    result.frameworks = detectFrameworks(filePaths, depNames);
  } catch (_err) {
    result.frameworks = [];
  }

  try {
    result.projectType = detectProjectType(filePaths, result.frameworks, {});
  } catch (_err) {
    result.projectType = 'Unknown';
  }

  return result;
}

// ────────────────────────────────────────────────────────────────────────────
// Exports
// ────────────────────────────────────────────────────────────────────────────

module.exports = {
  parseDependencies,
};
