/**
 * @file test/test-all.js
 * @description Comprehensive unit test suite for BrainAI core modules.
 * Uses built-in assert module to avoid external testing dependencies.
 */

'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

// Import BrainAI modules
const { getLanguage, getCategory, isSourceFile, isConfigFile } = require('../src/utils/languages');
const { getDefaultConfig, loadConfig } = require('../src/utils/config');
const { detectFrameworks, detectProjectType, detectArchitecture } = require('../src/utils/patterns');
const { loadIgnorePatterns } = require('../src/scanner/fileDiscovery');
const { analyzeFile } = require('../src/scanner/codeAnalyzer');
const { parseDependencies } = require('../src/scanner/depParser');
const { generateMarkdown } = require('../src/generator/markdownGen');
const { generateJSON } = require('../src/generator/jsonGen');

// Test statistics
let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

/**
 * Run a test case, reporting pass/fail status.
 * @param {string} name - test name
 * @param {function} fn - async or sync test execution function
 */
async function it(name, fn) {
  totalTests++;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    failedTests++;
  }
}

/**
 * Main test suite execution.
 */
async function runTests() {
  console.log('\n🚀 Running BrainAI Unit Tests...\n');

  // =========================================================================
  // 1. Languages Utility Tests
  // =========================================================================
  console.log('--- Languages Utilities ---');
  await it('should correctly detect JavaScript language details', () => {
    const lang = getLanguage('main.js');
    assert.strictEqual(lang.name, 'JavaScript');
    assert.strictEqual(lang.category, 'source');
  });

  await it('should correctly detect config files', () => {
    assert.strictEqual(isConfigFile('package.json'), true);
    assert.strictEqual(isConfigFile('.env'), true);
    assert.strictEqual(isConfigFile('index.js'), false);
  });

  await it('should correctly detect categories', () => {
    assert.strictEqual(getCategory('index.js'), 'source');
    assert.strictEqual(getCategory('README.md'), 'doc');
    assert.strictEqual(getCategory('package.json'), 'config');
  });

  // =========================================================================
  // 2. Config Utility Tests
  // =========================================================================
  console.log('\n--- Config Utilities ---');
  await it('should return valid default configurations', () => {
    const defaults = getDefaultConfig();
    assert.strictEqual(defaults.output, '.brain');
    assert.strictEqual(Array.isArray(defaults.format), true);
    assert.strictEqual(defaults.format.includes('markdown'), true);
  });

  await it('should successfully fall back to default configs when config file not found', () => {
    const config = loadConfig(path.join(__dirname, 'non_existent_dir'));
    assert.strictEqual(config.output, '.brain');
  });

  // =========================================================================
  // 3. Patterns Utility Tests
  // =========================================================================
  console.log('\n--- Pattern Matching Utilities ---');
  await it('should detect React framework from imports and dependencies', () => {
    const files = ['src/components/App.jsx'];
    const deps = ['react', 'react-dom'];
    const detected = detectFrameworks(files, deps);
    assert.strictEqual(detected.includes('React'), true);
  });

  await it('should detect Express framework from dependencies', () => {
    const files = ['server.js'];
    const deps = ['express'];
    const detected = detectFrameworks(files, deps);
    assert.strictEqual(detected.includes('Express'), true);
  });

  await it('should determine project type based on files and frameworks', () => {
    const type = detectProjectType(['src/controllers/userController.js'], ['Express'], {});
    assert.strictEqual(type.type, 'Backend');
  });

  await it('should detect MVC architecture from indicators', () => {
    const dirs = ['controllers', 'models', 'views'];
    const arch = detectArchitecture(dirs);
    assert.strictEqual(arch.name, 'MVC');
  });

  // =========================================================================
  // 4. File Discovery Helper Tests
  // =========================================================================
  console.log('\n--- File Discovery Helpers ---');
  await it('should load ignore patterns from directory', () => {
    const patterns = loadIgnorePatterns(__dirname);
    assert.strictEqual(Array.isArray(patterns), true);
  });

  // =========================================================================
  // 5. Code Analyzer Tests
  // =========================================================================
  console.log('\n--- Code Analyzer ---');
  await it('should parse JSDoc comments, imports, exports, functions, and classes', async () => {
    const tempFile = path.join(__dirname, 'temp_test_analyzer.js');
    const code = `/**
 * @file temp_test_analyzer.js
 * @description A test file for verifying static code analysis.
 */

'use strict';

const chalk = require('chalk');
const { getLanguage } = require('../utils/languages');

function calculateSum(a, b) {
  return a + b;
}

class HelperService extends BaseService {
  processData() {}
}

module.exports = { calculateSum, HelperService };
`;

    fs.writeFileSync(tempFile, code, 'utf-8');

    try {
      const analysis = await analyzeFile(tempFile, __dirname);

      assert.strictEqual(analysis.language, 'JavaScript');
      assert.strictEqual(analysis.fileDescription, 'A test file for verifying static code analysis.');

      // Check imports
      const importModules = analysis.imports.map(i => i.module);
      assert.strictEqual(importModules.includes('chalk'), true);
      assert.strictEqual(importModules.includes('../utils/languages'), true);

      // Check exports
      const exportNames = analysis.exports.map(e => e.name);
      assert.strictEqual(exportNames.includes('calculateSum'), true);
      assert.strictEqual(exportNames.includes('HelperService'), true);

      // Check functions
      const funcNames = analysis.functions.map(f => f.name);
      assert.strictEqual(funcNames.includes('calculateSum'), true);

      // Check classes
      const classNames = analysis.classes.map(c => c.name);
      assert.strictEqual(classNames.includes('HelperService'), true);
      assert.strictEqual(analysis.classes[0].extends, 'BaseService');

    } finally {
      // Cleanup
      if (fs.existsSync(tempFile)) {
        fs.unlinkSync(tempFile);
      }
    }
  });

  // =========================================================================
  // 6. Dependency Parser Tests
  // =========================================================================
  console.log('\n--- Dependency Parser ---');
  await it('should parse package.json correctly', async () => {
    const tempPkg = path.join(__dirname, 'temp_package.json');
    const pkgData = {
      name: 'test-project',
      version: '2.5.0',
      description: 'A mock project package',
      dependencies: {
        react: '^18.0.0',
      },
      devDependencies: {
        jest: '^29.0.0',
      },
      scripts: {
        dev: 'next dev',
      },
    };

    fs.writeFileSync(tempPkg, JSON.stringify(pkgData, null, 2), 'utf-8');

    try {
      const files = [{ path: 'package.json', absolutePath: tempPkg }];
      const result = await parseDependencies(__dirname, files);

      assert.strictEqual(result.name, 'test-project');
      assert.strictEqual(result.version, '2.5.0');
      assert.strictEqual(result.description, 'A mock project package');
      assert.strictEqual(result.packageManager, 'npm');

      // Check dependencies listing
      const names = result.dependencies.map(d => d.name);
      assert.strictEqual(names.includes('react'), true);
      assert.strictEqual(names.includes('jest'), true);

      // Check DEV tag
      const jestDep = result.dependencies.find(d => d.name === 'jest');
      assert.strictEqual(jestDep.isDev, true);

      const reactDep = result.dependencies.find(d => d.name === 'react');
      assert.strictEqual(reactDep.isDev, false);

      // Check scripts
      assert.strictEqual(result.scripts.dev, 'next dev');
    } finally {
      if (fs.existsSync(tempPkg)) {
        fs.unlinkSync(tempPkg);
      }
    }
  });

  // =========================================================================
  // 7. Generator Tests
  // =========================================================================
  console.log('\n--- Generators ---');
  await it('should generate markdown matching the target schema', () => {
    const mockScanResult = {
      project: {
        name: 'test-app',
        version: '1.2.0',
        description: 'Test description',
        type: 'Full-Stack',
        primaryLanguage: 'JavaScript',
        frameworks: ['React', 'Express'],
        architecture: 'MVC',
        packageManager: 'npm',
      },
      stats: {
        totalFiles: 10,
        totalDirs: 3,
        totalLOC: 500,
        byLanguage: { JavaScript: 10 },
        byCategory: { source: 10 },
      },
      fileTree: [
        { path: 'src/app.js', language: 'JavaScript', category: 'source', linesOfCode: 150, exports: [], imports: [] },
      ],
      analyses: [
        { filePath: 'src/app.js', description: 'Main file', exports: [], imports: [], functions: [] },
      ],
      dependencies: {
        production: [{ name: 'express', version: '^4.18.0', purpose: '' }],
        development: [],
      },
      importGraph: {
        'src/app.js': ['src/config.js'],
      },
      scripts: {
        start: 'node src/app.js',
      },
      patterns: ['Follows MVC architecture style'],
      dirs: ['src'],
    };

    const markdown = generateMarkdown(mockScanResult);
    assert.strictEqual(markdown.includes('# 🧠 BrainAI — Project: test-app'), true);
    assert.strictEqual(markdown.includes('Follows MVC architecture style'), true);
    assert.strictEqual(markdown.includes('node src/app.js'), true);
    assert.strictEqual(markdown.includes('src/app.js'), true);
  });

  await it('should generate JSON matching the schema', () => {
    const mockScanResult = {
      project: {
        name: 'test-app',
        version: '1.2.0',
        description: 'Test description',
        type: 'Full-Stack',
        primaryLanguage: 'JavaScript',
        frameworks: ['React', 'Express'],
        architecture: 'MVC',
        packageManager: 'npm',
      },
      stats: {
        totalFiles: 10,
        totalDirs: 3,
        totalLOC: 500,
        byLanguage: { JavaScript: 10 },
        byCategory: { source: 10 },
      },
      fileTree: [
        { path: 'src/app.js', language: 'JavaScript', category: 'source', linesOfCode: 150, exports: [], imports: [] },
      ],
      analyses: [
        { filePath: 'src/app.js', description: 'Main file', exports: [], imports: [], functions: [] },
      ],
      dependencies: {
        production: [{ name: 'express', version: '^4.18.0', purpose: '' }],
        development: [],
      },
      importGraph: {
        'src/app.js': ['src/config.js'],
      },
    };

    const json = generateJSON(mockScanResult);
    let packageVersion = '1.0.0';
    try {
      const pkg = require('../package.json');
      packageVersion = pkg.version || packageVersion;
    } catch (_err) {}
    assert.strictEqual(json.version, packageVersion);
    assert.strictEqual(json.project.name, 'test-app');
    assert.strictEqual(json.stats.totalLOC, 500);
    assert.strictEqual(json.fileTree[0].path, 'src/app.js');
  });

  // =========================================================================
  // 8. Updater and Change Detection Tests
  // =========================================================================
  console.log('\n--- Updater & Change Detection ---');
  
  const { detectChanges } = require('../src/updater/diffDetector');
  
  await it('should correctly detect no changes when files match snapshot', async () => {
    const tempDir = path.join(__dirname, 'temp_test_updater');
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    fs.mkdirSync(tempDir, { recursive: true });
    
    // Initialize git to stop git diff searching parent directory
    try {
      const { execSync } = require('child_process');
      execSync('git init', { cwd: tempDir, stdio: 'ignore' });
    } catch (_e) {}

    const brainDir = path.join(tempDir, '.brain');
    fs.mkdirSync(brainDir, { recursive: true });
    
    const snapshotPath = path.join(brainDir, '.snapshot.json');
    const mockSnapshot = {
      generatedAt: new Date().toISOString(),
      brainaiVersion: '1.0.0',
      files: {
        'file1.js': { mtime: 1000, size: 100 }
      }
    };
    
    fs.writeFileSync(snapshotPath, JSON.stringify(mockSnapshot, null, 2), 'utf-8');
    
    try {
      const fileList = [
        { path: 'file1.js', mtime: 1000, size: 100 }
      ];
      
      const diff = await detectChanges(tempDir, fileList);
      assert.strictEqual(diff.hasChanges, false);
      assert.strictEqual(diff.totalChanges, 0);
    } finally {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  });

  await it('should detect added, modified, and deleted files correctly', async () => {
    const tempDir = path.join(__dirname, 'temp_test_updater_diff');
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    fs.mkdirSync(tempDir, { recursive: true });
    
    // Initialize git to stop git diff searching parent directory
    try {
      const { execSync } = require('child_process');
      execSync('git init', { cwd: tempDir, stdio: 'ignore' });
    } catch (_e) {}

    const brainDir = path.join(tempDir, '.brain');
    fs.mkdirSync(brainDir, { recursive: true });
    
    const snapshotPath = path.join(brainDir, '.snapshot.json');
    const mockSnapshot = {
      generatedAt: new Date().toISOString(),
      brainaiVersion: '1.0.0',
      files: {
        'modified.js': { mtime: 1000, size: 100 },
        'deleted.js': { mtime: 1000, size: 100 }
      }
    };
    
    fs.writeFileSync(snapshotPath, JSON.stringify(mockSnapshot, null, 2), 'utf-8');
    
    try {
      const fileList = [
        { path: 'modified.js', mtime: 2000, size: 100 },
        { path: 'added.js', mtime: 1000, size: 50 }
      ];
      
      const diff = await detectChanges(tempDir, fileList);
      assert.strictEqual(diff.hasChanges, true);
      assert.strictEqual(diff.added.includes('added.js'), true);
      assert.strictEqual(diff.modified.includes('modified.js'), true);
      assert.strictEqual(diff.deleted.includes('deleted.js'), true);
      assert.strictEqual(diff.totalChanges, 3);
    } finally {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  });

  // =========================================================================
  // Report Summary
  // =========================================================================
  console.log('\n======================================');
  console.log('🏁 Test Suite Completed!');
  console.log(`   Total Tests : ${totalTests}`);
  console.log(`   Passed      : ${passedTests}`);
  console.log(`   Failed      : ${failedTests}`);
  console.log('======================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

// Run tests
runTests().catch(err => {
  console.error('Fatal error during test run:', err);
  process.exit(1);
});
