'use strict';

/**
 * @module languages
 * @description Language detection and configuration for source code analysis.
 *
 * Provides a comprehensive mapping of file extensions and special filenames to
 * language metadata, including comment syntax and regex patterns for extracting
 * imports, exports, functions, and classes across all major programming languages.
 */

const path = require('path');

// ---------------------------------------------------------------------------
// Language Definitions
// ---------------------------------------------------------------------------

/**
 * Shared pattern sets reused across the JavaScript family (.js, .jsx, .mjs, .cjs).
 * @private
 */
const JS_PATTERNS = {
  commentSingle: '//',
  commentMultiStart: '/*',
  commentMultiEnd: '*/',
  importPattern:
    /(?:import\s+.*?from\s+['"](.+?)['"]|require\s*\(['"](.+?)['"]\))/g,
  exportPattern:
    /(?:export\s+(?:default\s+)?(?:class|function|const|let|var|interface|type|enum)\s+(\w+)|module\.exports\s*=|exports\.(\w+))/g,
  functionPattern:
    /(?:(?:async\s+)?function\s+(\w+)|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?(?:\(|\w+\s*=>)|(?:async\s+)?(\w+)\s*\([^)]*\)\s*\{)/g,
  classPattern: /class\s+(\w+)(?:\s+extends\s+(\w+))?/g,
};

/**
 * TypeScript extends JS patterns with interface / type alias recognition.
 * @private
 */
const TS_PATTERNS = {
  ...JS_PATTERNS,
  exportPattern:
    /(?:export\s+(?:default\s+)?(?:class|function|const|let|var|interface|type|enum)\s+(\w+)|module\.exports\s*=|exports\.(\w+))/g,
  functionPattern:
    /(?:(?:async\s+)?function\s+(\w+)|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?(?:\(|\w+\s*=>)|(?:async\s+)?(\w+)\s*(?:<[^>]+>)?\s*\([^)]*\)\s*(?::\s*\S+\s*)?\{)/g,
  classPattern:
    /(?:class|interface)\s+(\w+)(?:\s+(?:extends|implements)\s+(\w+))?/g,
};

/**
 * Map of file extension → language info.
 *
 * Each entry contains at minimum `name` and `category`.  Source-code entries
 * additionally carry comment-syntax descriptors and regex patterns for static
 * analysis of imports, exports, functions, and classes.
 *
 * @type {Object.<string, LanguageInfo>}
 */
const LANGUAGES = {
  // ── JavaScript family ───────────────────────────────────────────────────
  '.js': { name: 'JavaScript', category: 'source', ...JS_PATTERNS },
  '.jsx': { name: 'JSX', category: 'source', ...JS_PATTERNS },
  '.ts': { name: 'TypeScript', category: 'source', ...TS_PATTERNS },
  '.tsx': { name: 'TSX', category: 'source', ...TS_PATTERNS },
  '.mjs': { name: 'JavaScript (ESM)', category: 'source', ...JS_PATTERNS },
  '.cjs': { name: 'JavaScript (CJS)', category: 'source', ...JS_PATTERNS },

  // ── Python ──────────────────────────────────────────────────────────────
  '.py': {
    name: 'Python',
    category: 'source',
    commentSingle: '#',
    commentMultiStart: '"""',
    commentMultiEnd: '"""',
    importPattern: /(?:from\s+(\S+)\s+import|import\s+(\S+))/g,
    exportPattern: /(?:def\s+(\w+)|class\s+(\w+))/g,
    functionPattern: /def\s+(\w+)\s*\(/g,
    classPattern: /class\s+(\w+)(?:\s*\((.+?)\))?/g,
  },

  // ── Java ────────────────────────────────────────────────────────────────
  '.java': {
    name: 'Java',
    category: 'source',
    commentSingle: '//',
    commentMultiStart: '/*',
    commentMultiEnd: '*/',
    importPattern: /import\s+(?:static\s+)?([\w.]+)/g,
    exportPattern:
      /(?:public|protected)\s+(?:static\s+)?(?:class|interface|enum|record)\s+(\w+)/g,
    functionPattern:
      /(?:public|private|protected)\s+(?:static\s+)?(?:\w+(?:<[^>]+>)?\s+)(\w+)\s*\(/g,
    classPattern:
      /(?:public|protected|private)?\s*(?:abstract\s+)?(?:class|interface|enum|record)\s+(\w+)/g,
  },

  // ── C# ──────────────────────────────────────────────────────────────────
  '.cs': {
    name: 'C#',
    category: 'source',
    commentSingle: '//',
    commentMultiStart: '/*',
    commentMultiEnd: '*/',
    importPattern: /using\s+(?:static\s+)?([\w.]+)/g,
    exportPattern:
      /(?:public|internal)\s+(?:static\s+)?(?:partial\s+)?(?:class|interface|enum|struct|record)\s+(\w+)/g,
    functionPattern:
      /(?:public|private|protected|internal)\s+(?:static\s+)?(?:async\s+)?(?:virtual\s+)?(?:override\s+)?(?:\w+(?:<[^>]+>)?\s+)(\w+)\s*\(/g,
    classPattern:
      /(?:public|internal)?\s*(?:abstract\s+)?(?:partial\s+)?(?:class|struct|interface|enum|record)\s+(\w+)/g,
  },

  // ── Go ──────────────────────────────────────────────────────────────────
  '.go': {
    name: 'Go',
    category: 'source',
    commentSingle: '//',
    commentMultiStart: '/*',
    commentMultiEnd: '*/',
    importPattern: /import\s+(?:"([^"]+)"|\(([^)]+)\))/g,
    exportPattern:
      /func\s+(\w+)|type\s+(\w+)\s+(?:struct|interface)/g,
    functionPattern: /func\s+(?:\([^)]+\)\s+)?(\w+)\s*\(/g,
    classPattern: /type\s+(\w+)\s+struct/g,
  },

  // ── Rust ────────────────────────────────────────────────────────────────
  '.rs': {
    name: 'Rust',
    category: 'source',
    commentSingle: '//',
    commentMultiStart: '/*',
    commentMultiEnd: '*/',
    importPattern: /use\s+([\w:]+)/g,
    exportPattern:
      /pub\s+(?:fn|struct|enum|trait|type|mod|const)\s+(\w+)/g,
    functionPattern: /(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g,
    classPattern: /(?:pub\s+)?(?:struct|enum|trait)\s+(\w+)/g,
  },

  // ── PHP ─────────────────────────────────────────────────────────────────
  '.php': {
    name: 'PHP',
    category: 'source',
    commentSingle: '//',
    commentMultiStart: '/*',
    commentMultiEnd: '*/',
    importPattern:
      /(?:use\s+([\w\\]+)|require(?:_once)?\s+['"](.+?)['"]|include(?:_once)?\s+['"](.+?)['"])/g,
    exportPattern: /(?:class|interface|trait|enum)\s+(\w+)/g,
    functionPattern:
      /(?:public|private|protected|static)?\s*function\s+(\w+)/g,
    classPattern:
      /(?:abstract\s+)?(?:class|interface|trait)\s+(\w+)/g,
  },

  // ── Ruby ────────────────────────────────────────────────────────────────
  '.rb': {
    name: 'Ruby',
    category: 'source',
    commentSingle: '#',
    commentMultiStart: '=begin',
    commentMultiEnd: '=end',
    importPattern: /require\s+['"](.+?)['"]/g,
    exportPattern: /(?:class|module)\s+(\w+)/g,
    functionPattern: /def\s+(\w+[?!]?)/g,
    classPattern: /class\s+(\w+)(?:\s*<\s*(\w+))?/g,
  },

  // ── Config / data ──────────────────────────────────────────────────────
  '.json': { name: 'JSON', category: 'config' },
  '.yaml': { name: 'YAML', category: 'config' },
  '.yml': { name: 'YAML', category: 'config' },
  '.toml': { name: 'TOML', category: 'config' },
  '.xml': { name: 'XML', category: 'config' },
  '.ini': { name: 'INI', category: 'config' },
  '.env': { name: 'Environment', category: 'config' },

  // ── Markup ─────────────────────────────────────────────────────────────
  '.md': { name: 'Markdown', category: 'doc' },
  '.mdx': { name: 'MDX', category: 'doc' },
  '.txt': { name: 'Text', category: 'doc' },
  '.html': { name: 'HTML', category: 'markup' },
  '.htm': { name: 'HTML', category: 'markup' },

  // ── Styles ─────────────────────────────────────────────────────────────
  '.css': { name: 'CSS', category: 'style' },
  '.scss': { name: 'SCSS', category: 'style' },
  '.sass': { name: 'SASS', category: 'style' },
  '.less': { name: 'LESS', category: 'style' },

  // ── Shell / scripting ──────────────────────────────────────────────────
  '.sh': { name: 'Shell', category: 'script' },
  '.bash': { name: 'Bash', category: 'script' },
  '.ps1': { name: 'PowerShell', category: 'script' },
  '.bat': { name: 'Batch', category: 'script' },
  '.cmd': { name: 'Batch', category: 'script' },

  // ── Docker / CI ────────────────────────────────────────────────────────
  'Dockerfile': { name: 'Dockerfile', category: 'devops' },
  '.dockerfile': { name: 'Dockerfile', category: 'devops' },
};

// ---------------------------------------------------------------------------
// Special Filenames (no extension)
// ---------------------------------------------------------------------------

/**
 * Mapping of well-known filenames (case-sensitive) to language info.
 * Used for files that are identified by their full name rather than extension.
 *
 * @type {Object.<string, {name: string, category: string}>}
 */
const SPECIAL_FILES = {
  'Dockerfile': { name: 'Dockerfile', category: 'devops' },
  'Makefile': { name: 'Makefile', category: 'build' },
  'Rakefile': { name: 'Rakefile', category: 'build' },
  'Gemfile': { name: 'Gemfile', category: 'config' },
  'Procfile': { name: 'Procfile', category: 'devops' },
  '.gitignore': { name: 'GitIgnore', category: 'config' },
  '.dockerignore': { name: 'DockerIgnore', category: 'config' },
  '.editorconfig': { name: 'EditorConfig', category: 'config' },
  '.env': { name: 'Environment', category: 'config' },
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Retrieve language info for a given file path.
 *
 * Resolution order:
 * 1. Check the basename against {@link SPECIAL_FILES}.
 * 2. Check the file extension against {@link LANGUAGES}.
 * 3. Return `null` if no match is found.
 *
 * @param {string} filePath — absolute or relative file path
 * @returns {LanguageInfo|null} language descriptor or null
 */
function getLanguage(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return null;
  }

  const basename = path.basename(filePath);

  // 1. Special-file lookup (exact basename match)
  if (SPECIAL_FILES[basename]) {
    return { ...SPECIAL_FILES[basename] };
  }

  // 2. Extension lookup
  const ext = path.extname(filePath).toLowerCase();
  if (ext && LANGUAGES[ext]) {
    return { ...LANGUAGES[ext] };
  }

  return null;
}

/**
 * Determine whether a file path points to a source-code file.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isSourceFile(filePath) {
  const lang = getLanguage(filePath);
  return lang !== null && lang.category === 'source';
}

/**
 * Determine whether a file path points to a configuration file.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isConfigFile(filePath) {
  const lang = getLanguage(filePath);
  return lang !== null && lang.category === 'config';
}

/**
 * Determine whether a file path points to a documentation file.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isDocFile(filePath) {
  const lang = getLanguage(filePath);
  return lang !== null && lang.category === 'doc';
}

/**
 * Return the category string for a given file path.
 *
 * @param {string} filePath
 * @returns {string|null} one of 'source', 'config', 'doc', 'markup',
 *                         'style', 'script', 'devops', 'build', or null
 */
function getCategory(filePath) {
  const lang = getLanguage(filePath);
  return lang ? lang.category : null;
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  LANGUAGES,
  SPECIAL_FILES,
  getLanguage,
  isSourceFile,
  isConfigFile,
  isDocFile,
  getCategory,
};
