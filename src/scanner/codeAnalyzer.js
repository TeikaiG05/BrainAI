/**
 * @file codeAnalyzer.js
 * @description Static code analysis module using regex-based extraction.
 *
 * For a given source file this module extracts:
 *   - Imports  (module name, imported names)
 *   - Exports  (name, type)
 *   - Functions (name, params, async flag, approximate line)
 *   - Classes  (name, superclass, method list)
 *   - File-level docstring / description
 *   - Lines-of-code metrics (total vs. meaningful)
 *
 * All extraction is regex-driven — no AST parsing required.  The language-
 * specific patterns are expected to come from the `languages` utility and
 * are passed in as `languageConfig`.
 *
 * When operating on a batch of files (`analyzeFiles`), concurrency is
 * capped at 10 simultaneous file reads to avoid fd exhaustion.
 *
 * @module scanner/codeAnalyzer
 */

'use strict';

const fs = require('fs');
const path = require('path');

// ────────────────────────────────────────────────────────────────────────────
// Built-in regex patterns per language family
// These are used as defaults when no languageConfig patterns are supplied.
// ────────────────────────────────────────────────────────────────────────────

/**
 * Sensible default patterns for the most common languages.
 * Each key maps to an object with optional `imports`, `exports`, `functions`,
 * and `classes` regular expressions.
 *
 * Every regex MUST use the global flag so that successive `exec` calls work
 * correctly inside extraction loops.
 */
const DEFAULT_PATTERNS = {
  // ── JavaScript / TypeScript ─────────────────────────────────────────────
  JavaScript: {
    imports: [
      // import … from '…'
      /import\s+(?:(?:\{([^}]*)\}|\*\s+as\s+(\w+)|(\w+))(?:\s*,\s*(?:\{([^}]*)\}|\*\s+as\s+(\w+)|(\w+)))?)\s+from\s+['"]([^'"]+)['"]/g,
      // const … = require('…')
      /(?:const|let|var)\s+(?:(\w+)|\{([^}]*)\})\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g,
    ],
    exports: [
      // export default …
      /export\s+default\s+(?:class|function\s*\*?|)\s*(\w*)/g,
      // export { a, b }
      /export\s+\{([^}]+)\}/g,
      // export const/let/var/function/class
      /export\s+(?:async\s+)?(?:const|let|var|function\s*\*?|class)\s+(\w+)/g,
      // module.exports = …
      /module\.exports\s*=\s*(?:\{([^}]*)\}|(\w+))/g,
      // exports.name = …
      /exports\.(\w+)\s*=/g,
    ],
    functions: [
      // function declarations (optionally async, optionally exported)
      /(?:export\s+)?(?:async\s+)?function\s*\*?\s+(\w+)\s*\(([^)]*)\)/g,
      // arrow / method shorthand assigned to const
      /(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?\(?([^)]*?)\)?\s*=>/g,
      // object method shorthand
      /^\s+(?:async\s+)?(\w+)\s*\(([^)]*)\)\s*\{/gm,
    ],
    classes: [
      /class\s+(\w+)(?:\s+extends\s+(\w+))?\s*\{/g,
    ],
  },
  TypeScript: null, // will fallback to JavaScript
  // ── Python ──────────────────────────────────────────────────────────────
  Python: {
    imports: [
      // import module / import a, b
      /^import\s+(\S+)/gm,
      // from module import …
      /^from\s+(\S+)\s+import\s+(.+)/gm,
    ],
    exports: [],
    functions: [
      // def / async def
      /(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)/g,
    ],
    classes: [
      /class\s+(\w+)(?:\(([^)]*)\))?\s*:/g,
    ],
  },
  // ── Go ──────────────────────────────────────────────────────────────────
  Go: {
    imports: [
      /import\s+"([^"]+)"/g,
      /import\s+\(([\s\S]*?)\)/g,
    ],
    exports: [],
    functions: [
      /func\s+(?:\(\s*\w+\s+\*?\w+\s*\)\s*)?(\w+)\s*\(([^)]*)\)/g,
    ],
    classes: [
      /type\s+(\w+)\s+struct\s*\{/g,
    ],
  },
  // ── Java ────────────────────────────────────────────────────────────────
  Java: {
    imports: [
      /import\s+(?:static\s+)?([^;]+);/g,
    ],
    exports: [],
    functions: [
      /(?:public|private|protected|static|\s)+[\w<>\[\]]+\s+(\w+)\s*\(([^)]*)\)/g,
    ],
    classes: [
      /(?:public\s+)?(?:abstract\s+)?class\s+(\w+)(?:\s+extends\s+(\w+))?/g,
    ],
  },
  // ── Rust ────────────────────────────────────────────────────────────────
  Rust: {
    imports: [
      /use\s+([^;]+);/g,
    ],
    exports: [],
    functions: [
      /(?:pub\s+)?(?:async\s+)?fn\s+(\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g,
    ],
    classes: [
      /(?:pub\s+)?struct\s+(\w+)/g,
    ],
  },
  // ── C# ──────────────────────────────────────────────────────────────────
  'C#': {
    imports: [
      /using\s+([^;]+);/g,
    ],
    exports: [],
    functions: [
      /(?:public|private|protected|internal|static|async|override|virtual|\s)+[\w<>\[\]?]+\s+(\w+)\s*\(([^)]*)\)/g,
    ],
    classes: [
      /(?:public\s+|internal\s+)?(?:abstract\s+|sealed\s+)?class\s+(\w+)(?:\s*:\s*(\w+))?/g,
    ],
  },
  // ── PHP ─────────────────────────────────────────────────────────────────
  PHP: {
    imports: [
      /use\s+([^;]+);/g,
      /require(?:_once)?\s*\(?['"]([^'"]+)['"]\)?/g,
      /include(?:_once)?\s*\(?['"]([^'"]+)['"]\)?/g,
    ],
    exports: [],
    functions: [
      /(?:public|private|protected|static|\s)*function\s+(\w+)\s*\(([^)]*)\)/g,
    ],
    classes: [
      /class\s+(\w+)(?:\s+extends\s+(\w+))?/g,
    ],
  },
  // ── Ruby ────────────────────────────────────────────────────────────────
  Ruby: {
    imports: [
      /require\s+['"]([^'"]+)['"]/g,
      /require_relative\s+['"]([^'"]+)['"]/g,
    ],
    exports: [],
    functions: [
      /def\s+(?:self\.)?(\w+)(?:\(([^)]*)\))?/g,
    ],
    classes: [
      /class\s+(\w+)(?:\s*<\s*(\w+))?/g,
    ],
  },
};

// TypeScript reuses JavaScript patterns
DEFAULT_PATTERNS.TypeScript = DEFAULT_PATTERNS.JavaScript;
DEFAULT_PATTERNS.TSX = DEFAULT_PATTERNS.JavaScript;
DEFAULT_PATTERNS.JSX = DEFAULT_PATTERNS.JavaScript;

// ────────────────────────────────────────────────────────────────────────────
// Comment patterns for stripping / counting
// ────────────────────────────────────────────────────────────────────────────

/**
 * Comment syntax by language family.  Used for LOC counting and docstring
 * extraction.
 */
const COMMENT_STYLES = {
  'c-style': {
    singleLine: /^\s*\/\//,
    blockStart: /\/\*/,
    blockEnd: /\*\//,
    docBlockStart: /\/\*\*/,
  },
  'hash': {
    singleLine: /^\s*#/,
    blockStart: /^\s*(?:"""|''')/,
    blockEnd: /(?:"""|''')/,
    docBlockStart: /^\s*(?:"""|''')/,
  },
  'html': {
    singleLine: null,
    blockStart: /<!--/,
    blockEnd: /-->/,
    docBlockStart: /<!--/,
  },
};

/**
 * Map from language name to comment style key.
 */
const LANGUAGE_COMMENT_STYLE = {
  JavaScript: 'c-style',
  TypeScript: 'c-style',
  JSX: 'c-style',
  TSX: 'c-style',
  Java: 'c-style',
  'C#': 'c-style',
  C: 'c-style',
  'C++': 'c-style',
  Go: 'c-style',
  Rust: 'c-style',
  PHP: 'c-style',
  Swift: 'c-style',
  Kotlin: 'c-style',
  Dart: 'c-style',
  Scala: 'c-style',
  CSS: 'c-style',
  SCSS: 'c-style',
  Less: 'c-style',
  Python: 'hash',
  Ruby: 'hash',
  Shell: 'hash',
  Bash: 'hash',
  YAML: 'hash',
  TOML: 'hash',
  Perl: 'hash',
  R: 'hash',
  HTML: 'html',
  XML: 'html',
  SVG: 'html',
  Vue: 'html',
};

// ────────────────────────────────────────────────────────────────────────────
// Extraction helpers
// ────────────────────────────────────────────────────────────────────────────

/**
 * Run a regex repeatedly against `text` and collect the first N capture groups
 * from every match.  Returns an array of match-group arrays.
 *
 * @param   {RegExp} regex  Must have the `g` flag.
 * @param   {string} text   Source text.
 * @returns {Array<string[]>}
 */
function allMatches(regex, text) {
  // Clone the regex to reset lastIndex and avoid shared state
  const re = new RegExp(regex.source, regex.flags);
  const results = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    results.push([...m]);
  }
  return results;
}

/**
 * Given a match position (character index) in `content`, return the 1-based
 * line number.
 *
 * @param   {string} content  Full file content.
 * @param   {number} index    Character index.
 * @returns {number}
 */
function lineNumberAt(content, index) {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === '\n') line++;
  }
  return line;
}

// ────────────────────────────────────────────────────────────────────────────
// Import extraction
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract import statements from source code.
 *
 * @param   {string} content         File contents
 * @param   {object} languageConfig  Language-specific pattern set
 * @returns {Array<{ module: string, names: string[] }>}
 */
function extractImports(content, languageConfig) {
  const importPatterns = languageConfig.imports || [];
  const importMap = new Map(); // module → Set<name>

  for (const pattern of importPatterns) {
    const matches = allMatches(pattern, content);

    for (const m of matches) {
      let moduleName = '';
      const names = [];

      // Strategy: walk capture groups and pick the module + names
      // The exact group indices differ per pattern, so we use heuristics.
      const fullMatch = m[0];

      // Detect ES-style:  import … from 'module'
      const fromMatch = fullMatch.match(/from\s+['"]([^'"]+)['"]/);
      if (fromMatch) {
        moduleName = fromMatch[1];
        // Extract named imports from braces
        const braceMatch = fullMatch.match(/\{([^}]+)\}/);
        if (braceMatch) {
          braceMatch[1].split(',').forEach((n) => {
            const cleaned = n.trim().split(/\s+as\s+/)[0].trim();
            if (cleaned) names.push(cleaned);
          });
        }
        // Default import
        const defaultMatch = fullMatch.match(/import\s+(\w+)/);
        if (defaultMatch && !fullMatch.startsWith('import {') && !fullMatch.startsWith('import *')) {
          names.push(defaultMatch[1]);
        }
      }

      // Detect require-style:  require('module')
      const reqMatch = fullMatch.match(/require\(\s*['"]([^'"]+)['"]\s*\)/);
      if (reqMatch) {
        moduleName = reqMatch[1];
        const varMatch = fullMatch.match(/(?:const|let|var)\s+(\w+)/);
        const destrMatch = fullMatch.match(/\{([^}]+)\}/);
        if (destrMatch) {
          destrMatch[1].split(',').forEach((n) => {
            const cleaned = n.trim().split(/\s*:\s*/)[0].trim();
            if (cleaned) names.push(cleaned);
          });
        } else if (varMatch) {
          names.push(varMatch[1]);
        }
      }

      // Python-style:  from module import … / import module
      if (!moduleName) {
        const pyFromMatch = fullMatch.match(/^from\s+(\S+)\s+import\s+(.+)/);
        if (pyFromMatch) {
          moduleName = pyFromMatch[1];
          pyFromMatch[2].split(',').forEach((n) => {
            const cleaned = n.trim().split(/\s+as\s+/)[0].trim();
            if (cleaned) names.push(cleaned);
          });
        } else {
          const pyImportMatch = fullMatch.match(/^import\s+(\S+)/);
          if (pyImportMatch) {
            moduleName = pyImportMatch[1];
          }
        }
      }

      // Generic fallback: pick any quoted string as the module name
      if (!moduleName) {
        const quoted = fullMatch.match(/['"]([^'"]+)['"]/);
        if (quoted) moduleName = quoted[1];
      }

      // Use / require / include styles
      if (!moduleName) {
        const useMatch = fullMatch.match(/(?:use|require|include)\s+(\S+)/);
        if (useMatch) moduleName = useMatch[1].replace(/;$/, '');
      }

      if (moduleName) {
        if (!importMap.has(moduleName)) {
          importMap.set(moduleName, new Set());
        }
        const set = importMap.get(moduleName);
        for (const n of names) set.add(n);
      }
    }
  }

  // Convert map to array
  return Array.from(importMap.entries()).map(([mod, nameSet]) => ({
    module: mod,
    names: Array.from(nameSet),
  }));
}

// ────────────────────────────────────────────────────────────────────────────
// Export extraction
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract exported symbols from source code.
 *
 * @param   {string} content         File contents
 * @param   {object} languageConfig  Language-specific pattern set
 * @returns {Array<{ name: string, type: string }>}
 */
function extractExports(content, languageConfig) {
  const exportPatterns = languageConfig.exports || [];
  const exports = [];
  const seen = new Set();

  for (const pattern of exportPatterns) {
    const matches = allMatches(pattern, content);

    for (const m of matches) {
      const fullMatch = m[0];

      // module.exports = { a, b, c }
      const braceMatch = fullMatch.match(/\{([^}]+)\}/);
      if (braceMatch) {
        braceMatch[1].split(',').forEach((name) => {
          const cleaned = name.trim().split(/\s*:\s*/)[0].trim();
          if (cleaned && !seen.has(cleaned)) {
            seen.add(cleaned);
            exports.push({ name: cleaned, type: inferExportType(cleaned, content) });
          }
        });
        continue;
      }

      // exports.name = … / export … name
      const namedGroups = m.slice(1).filter(Boolean);
      for (const group of namedGroups) {
        // Could be comma-separated in some patterns
        group.split(',').forEach((name) => {
          const cleaned = name.trim().split(/\s+as\s+/)[0].trim();
          if (cleaned && !seen.has(cleaned)) {
            seen.add(cleaned);
            exports.push({ name: cleaned, type: inferExportType(cleaned, content) });
          }
        });
      }
    }
  }

  return exports;
}

/**
 * Infer the type of an exported symbol by searching the source for its
 * declaration.
 *
 * @param   {string} name     Symbol name
 * @param   {string} content  Full source content
 * @returns {string} 'function' | 'class' | 'interface' | 'variable'
 */
function inferExportType(name, content) {
  if (new RegExp(`class\\s+${escapeRegex(name)}\\b`).test(content)) return 'class';
  if (new RegExp(`function\\s+\\*?\\s*${escapeRegex(name)}\\b`).test(content)) return 'function';
  if (new RegExp(`interface\\s+${escapeRegex(name)}\\b`).test(content)) return 'interface';
  if (new RegExp(`(?:const|let|var)\\s+${escapeRegex(name)}\\s*=\\s*(?:async\\s+)?(?:function|\\()`).test(content)) return 'function';
  return 'variable';
}

/**
 * Escape a string for safe inclusion in a RegExp constructor.
 *
 * @param   {string} str
 * @returns {string}
 */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ────────────────────────────────────────────────────────────────────────────
// Function extraction
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract function declarations / definitions from source code.
 *
 * @param   {string} content         File contents
 * @param   {object} languageConfig  Language-specific pattern set
 * @returns {Array<{ name: string, params: string, isAsync: boolean, line: number }>}
 */
function extractFunctions(content, languageConfig) {
  const funcPatterns = languageConfig.functions || [];
  const functions = [];
  const seen = new Set();

  for (const pattern of funcPatterns) {
    const re = new RegExp(pattern.source, pattern.flags);
    let m;
    while ((m = re.exec(content)) !== null) {
      const name = m[1];
      if (!name || seen.has(name)) continue;
      seen.add(name);

      const params = (m[2] || '').trim();
      const isAsync = /async\s/.test(m[0]);
      const line = lineNumberAt(content, m.index);

      functions.push({ name, params, isAsync, line });
    }
  }

  return functions;
}

// ────────────────────────────────────────────────────────────────────────────
// Class extraction
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract class declarations from source code, including a list of method
 * names for each class.
 *
 * @param   {string} content         File contents
 * @param   {object} languageConfig  Language-specific pattern set
 * @returns {Array<{ name: string, extends: string|null, methods: string[] }>}
 */
function extractClasses(content, languageConfig) {
  const classPatterns = languageConfig.classes || [];
  const classes = [];
  const seen = new Set();

  for (const pattern of classPatterns) {
    const re = new RegExp(pattern.source, pattern.flags);
    let m;
    while ((m = re.exec(content)) !== null) {
      const name = m[1];
      if (!name || seen.has(name)) continue;
      seen.add(name);

      const extendsName = m[2] || null;

      // Extract method names from the class body
      const methods = extractClassMethods(content, m.index);

      classes.push({
        name,
        extends: extendsName,
        methods,
      });
    }
  }

  return classes;
}

/**
 * Given the character index where a class declaration starts, attempt to
 * find its body (matched braces or indentation) and extract method names.
 *
 * @param   {string} content     Full source content
 * @param   {number} startIndex  Character offset of the `class` keyword
 * @returns {string[]}
 */
function extractClassMethods(content, startIndex) {
  const methods = [];

  // Find the opening brace of the class body
  const openBrace = content.indexOf('{', startIndex);
  if (openBrace === -1) {
    // Python-style: use indentation (best-effort)
    return extractPythonMethods(content, startIndex);
  }

  // Walk forward matching braces to find the class body extent
  let depth = 0;
  let bodyStart = openBrace;
  let bodyEnd = content.length;
  for (let i = openBrace; i < content.length; i++) {
    if (content[i] === '{') depth++;
    else if (content[i] === '}') {
      depth--;
      if (depth === 0) {
        bodyEnd = i;
        break;
      }
    }
  }

  const body = content.slice(bodyStart + 1, bodyEnd);

  // Match method-like patterns inside the body (depth = 0 braces within body)
  // Covers: name(…) { , async name(…) { , get name() { , set name() {
  const methodRe = /(?:async\s+)?(?:get\s+|set\s+)?(\w+)\s*\([^)]*\)\s*\{/g;
  let mm;
  while ((mm = methodRe.exec(body)) !== null) {
    const methodName = mm[1];
    // Skip constructor-like noise and common false positives
    if (methodName === 'if' || methodName === 'for' || methodName === 'while' ||
        methodName === 'switch' || methodName === 'catch') continue;
    if (!methods.includes(methodName)) {
      methods.push(methodName);
    }
  }

  return methods;
}

/**
 * Best-effort Python method extraction using indentation heuristics.
 *
 * @param   {string} content
 * @param   {number} startIndex
 * @returns {string[]}
 */
function extractPythonMethods(content, startIndex) {
  const methods = [];
  const lines = content.slice(startIndex).split('\n');
  let insideClass = false;
  let classIndent = -1;

  for (const line of lines) {
    // Detect the class line itself
    if (!insideClass && /^\s*class\s+/.test(line)) {
      classIndent = line.match(/^(\s*)/)[1].length;
      insideClass = true;
      continue;
    }

    if (insideClass) {
      // If we encounter a non-blank line at or below class indent, class is over
      if (line.trim() && !line.startsWith(' '.repeat(classIndent + 1)) &&
          !line.startsWith('\t'.repeat(classIndent === 0 ? 1 : classIndent))) {
        // Allow lines that are more indented
        const currentIndent = line.match(/^(\s*)/)[1].length;
        if (currentIndent <= classIndent && line.trim()) break;
      }

      const methodMatch = line.match(/^\s+(?:async\s+)?def\s+(\w+)\s*\(/);
      if (methodMatch) {
        methods.push(methodMatch[1]);
      }
    }
  }

  return methods;
}

// ────────────────────────────────────────────────────────────────────────────
// File description extraction (top-level docstring / comment block)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract the first top-level comment block from the file and derive a
 * human-readable file description from it.
 *
 * @param   {string}      content   File content
 * @param   {string|null} language  Language name (for comment-style detection)
 * @returns {string}  Extracted description or empty string
 */
function extractFileDescription(content, language) {
  const styleKey = LANGUAGE_COMMENT_STYLE[language] || 'c-style';
  const style = COMMENT_STYLES[styleKey];

  const lines = content.split('\n');
  const descriptionLines = [];
  let inBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Skip shebangs, 'use strict', and blank lines at the top
    if (!descriptionLines.length && !inBlock) {
      if (!trimmed || trimmed.startsWith('#!') || trimmed === "'use strict';" ||
          trimmed === '"use strict";') {
        continue;
      }
    }

    // Block comment handling
    if (!inBlock && style.blockStart && style.blockStart.test(trimmed)) {
      inBlock = true;
      // If block opens and closes on the same line
      const afterOpen = trimmed.replace(style.blockStart, '');
      if (style.blockEnd.test(afterOpen)) {
        const cleaned = afterOpen.replace(style.blockEnd, '').replace(/^\s*\*?\s*/, '').trim();
        if (cleaned) descriptionLines.push(cleaned);
        break;
      }
      const cleaned = trimmed.replace(style.blockStart, '').replace(/^\s*\*?\s*/, '').trim();
      if (cleaned) descriptionLines.push(cleaned);
      continue;
    }

    if (inBlock) {
      if (style.blockEnd.test(trimmed)) {
        const cleaned = trimmed.replace(style.blockEnd, '').replace(/^\s*\*?\s*/, '').trim();
        if (cleaned) descriptionLines.push(cleaned);
        break;
      }
      const cleaned = trimmed.replace(/^\s*\*?\s*/, '').trim();
      // Skip @-tags but capture @description
      if (cleaned.startsWith('@')) {
        const descMatch = cleaned.match(/^@description\s+(.+)$/i);
        if (descMatch) {
          descriptionLines.push(descMatch[1]);
        }
        continue;
      }
      if (cleaned) descriptionLines.push(cleaned);
      continue;
    }

    // Single-line comment handling
    if (style.singleLine && style.singleLine.test(trimmed)) {
      const cleaned = trimmed.replace(style.singleLine, '').trim();
      if (cleaned) descriptionLines.push(cleaned);
      continue;
    }

    // If we hit a non-comment, non-blank line — stop
    if (trimmed) break;
  }

  // Return a single-line summary (join first few lines)
  return descriptionLines.slice(0, 3).join(' ').trim();
}

// ────────────────────────────────────────────────────────────────────────────
// Lines-of-code counting
// ────────────────────────────────────────────────────────────────────────────

/**
 * Count lines of code, excluding blank lines and comment-only lines.
 *
 * @param   {string}      content   File content
 * @param   {string|null} language  Language name
 * @returns {{ linesOfCode: number, linesTotal: number }}
 */
function countLines(content, language) {
  const lines = content.split('\n');
  const linesTotal = lines.length;

  const styleKey = LANGUAGE_COMMENT_STYLE[language] || 'c-style';
  const style = COMMENT_STYLES[styleKey];

  let linesOfCode = 0;
  let inBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Handle block comments
    if (inBlock) {
      if (style.blockEnd && style.blockEnd.test(trimmed)) {
        inBlock = false;
      }
      continue;
    }

    if (style.blockStart && style.blockStart.test(trimmed)) {
      // Check if it closes on the same line
      if (style.blockEnd && style.blockEnd.test(trimmed.replace(style.blockStart, ''))) {
        // Single-line block comment — skip this line
        continue;
      }
      inBlock = true;
      continue;
    }

    // Skip blank lines
    if (!trimmed) continue;

    // Skip single-line comments
    if (style.singleLine && style.singleLine.test(trimmed)) continue;

    linesOfCode++;
  }

  return { linesOfCode, linesTotal };
}

// ────────────────────────────────────────────────────────────────────────────
// Public API — single file analysis
// ────────────────────────────────────────────────────────────────────────────

/**
 * Analyse a single source file and return a structured result.
 *
 * @param   {string} filePath        Absolute path to the file
 * @param   {string} rootDir         Absolute path to the project root
 * @param   {object} [languageConfig] Language-specific regex patterns. If not
 *          provided, built-in defaults for the detected language are used.
 * @returns {Promise<{
 *   filePath: string,
 *   language: string,
 *   linesOfCode: number,
 *   linesTotal: number,
 *   fileDescription: string,
 *   imports: Array<{ module: string, names: string[] }>,
 *   exports: Array<{ name: string, type: string }>,
 *   functions: Array<{ name: string, params: string, isAsync: boolean, line: number }>,
 *   classes: Array<{ name: string, extends: string|null, methods: string[] }>
 * }>}
 */
async function analyzeFile(filePath, rootDir, languageConfig) {
  const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(rootDir, filePath);
  const relPath = path.relative(rootDir, absolutePath).replace(/\\/g, '/');
  const ext = path.extname(absolutePath).toLowerCase();

  // Determine language
  let language = 'Unknown';
  try {
    const { getLanguage } = require('../utils/languages');
    const langInfo = getLanguage(absolutePath);
    language = (langInfo && langInfo.name) ? langInfo.name : 'Unknown';
  } catch (_err) {
    // Fallback: guess from extension
    const extMap = { '.js': 'JavaScript', '.ts': 'TypeScript', '.py': 'Python', '.go': 'Go',
      '.java': 'Java', '.rs': 'Rust', '.cs': 'C#', '.php': 'PHP', '.rb': 'Ruby',
      '.jsx': 'JSX', '.tsx': 'TSX', '.c': 'C', '.cpp': 'C++', '.h': 'C',
      '.swift': 'Swift', '.kt': 'Kotlin', '.scala': 'Scala', '.dart': 'Dart' };
    language = extMap[ext] || 'Unknown';
  }

  // Read file content
  const content = await fs.promises.readFile(absolutePath, 'utf-8');

  // Binary file check
  if (content.includes('\u0000')) {
    return {
      filePath: relPath,
      language,
      linesOfCode: 0,
      linesTotal: 0,
      fileDescription: 'Binary file skipped',
      imports: [],
      exports: [],
      functions: [],
      classes: [],
    };
  }

  // Resolve patterns: user-supplied config > built-in defaults
  const patterns = languageConfig || DEFAULT_PATTERNS[language] || DEFAULT_PATTERNS.JavaScript;

  // Run extraction
  const imports = extractImports(content, patterns);
  const exports = extractExports(content, patterns);
  const functions = extractFunctions(content, patterns);
  const classes = extractClasses(content, patterns);
  const fileDescription = extractFileDescription(content, language);
  const { linesOfCode, linesTotal } = countLines(content, language);

  return {
    filePath: relPath,
    language,
    linesOfCode,
    linesTotal,
    fileDescription,
    imports,
    exports,
    functions,
    classes,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Public API — batch analysis with concurrency control
// ────────────────────────────────────────────────────────────────────────────

/**
 * Analyse multiple files with a bounded concurrency limit.
 *
 * Files that fail to parse are skipped with a console warning — they do not
 * abort the entire batch.
 *
 * @param   {Array<{ path: string, absolutePath: string, language: string }>} fileList
 *          Array of file descriptors (as returned by `discoverFiles`).
 * @param   {string} rootDir  Absolute path to the project root.
 * @param   {object} [options]
 * @param   {number} [options.concurrency=10]  Max parallel file reads.
 * @returns {Promise<Array>}  Array of analysis results (one per successfully parsed file).
 */
async function analyzeFiles(fileList, rootDir, options = {}) {
  const concurrency = options.concurrency || 10;
  const results = [];
  const total = fileList.length;
  let completed = 0;

  /**
   * Process a single file, catching and logging errors.
   *
   * @param {{ path: string, absolutePath: string, language: string }} fileInfo
   */
  async function processFile(fileInfo) {
    try {
      const result = await analyzeFile(fileInfo.absolutePath, rootDir);
      results.push(result);
    } catch (err) {
      // Log warning but don't abort — graceful degradation
      console.warn(`  ⚠  Skipping ${fileInfo.path}: ${err.message}`);
    } finally {
      completed++;
      // Emit progress every 25 files or at the end
      if (completed % 25 === 0 || completed === total) {
        const pct = Math.round((completed / total) * 100);
        console.log(`  📊 Analyzed ${completed}/${total} files (${pct}%)`);
      }
    }
  }

  // Concurrency-limited execution pool
  const queue = [...fileList];
  const workers = [];

  async function worker() {
    while (queue.length > 0) {
      const fileInfo = queue.shift();
      if (fileInfo) await processFile(fileInfo);
    }
  }

  // Spin up `concurrency` workers
  for (let i = 0; i < Math.min(concurrency, queue.length); i++) {
    workers.push(worker());
  }

  await Promise.all(workers);

  return results;
}

// ────────────────────────────────────────────────────────────────────────────
// Exports
// ────────────────────────────────────────────────────────────────────────────

module.exports = {
  analyzeFile,
  analyzeFiles,
};
