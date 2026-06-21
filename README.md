# 🧠 BrainAI — The AI Brain for Your Codebase

**BrainAI** is a fast, lightweight developer utility that maps out your codebase into structured, highly-dense summary files (`brain.md` and `brain.json`) located in a `.brain/` directory at the project root.

These files serve as the "brain" of your project. Instead of an AI coding assistant (like Cursor, Windsurf, Copilot, or Claude) having to recursively scan your directories and read all files—which wastes precious context window tokens and causes significant delays—you can simply feed `.brain/brain.md` to the AI at the start of your session. The AI will instantly understand your project structure, frameworks, dependencies, and modules.

---

## ✨ Features

- **🚀 Smart File Discovery**: Traverses your directories recursively, automatically ignoring files specified in `.brainignore` or `.gitignore` (as well as default build, package, and environment folders).
- **🔍 Regex-Based Code Analyzer**: Extracts module-level JSDoc/docstring description headers, import/export declarations, function signatures, classes, methods, and line counts without requiring heavy AST parsers. Supports JavaScript, TypeScript, JSX, TSX, Python, Java, Go, Rust, C#, PHP, and Ruby.
- **📦 Dependency & Framework Parser**: Reads package manifests (`package.json`, `requirements.txt`, `Cargo.toml`, `go.mod`, etc.) to detect name, version, and dependencies, and maps them to a flat dependencies block.
- **🏗️ Architectural Heuristics**: Automatically infers the project type (Backend, Frontend, Library, CLI, Mobile) and dominant architectural pattern (MVC, Component-Based, Clean Architecture, Layered, etc.).
- **🔗 Import/Dependency Graph**: Builds a map of internal dependencies to visualize import relationships between modules.
- **⚡ Incremental Updates**: Scans are incredibly fast. Subsequent updates compare file modification times against a `.snapshot.json` and only re-analyze changed files.
- **👀 Watch Mode**: Monitor file changes continuously and automatically rebuild the `.brain/` documents in the background.

---

## 🛠️ Installation & Setup

1. **Clone or Download the Project**:
   ```bash
   cd BrainAI
   npm install
   ```

2. **Run Tests to Verify Setup**:
   ```bash
   npm test
   ```

3. **Link CLI Globally (Optional)**:
   ```bash
   npm link
   ```
   *This makes the `brainai` command available anywhere on your system.*

---

## 💻 CLI Usage

Once installed, use the CLI to manage your project's brain files:

### 1. Perform a Full Scan
Scan the current directory and generate `.brain/brain.md` and `.brain/brain.json`:
```bash
# In the project root:
node bin/brainai.js scan .
```

Options:
- `-o, --output <dir>`: Change output folder (default: `.brain`)
- `-f, --format <formats>`: Output formats (comma-separated, default: `markdown,json`)
- `-v, --verbose`: Enable detailed log output

### 2. Perform an Incremental Update
Compare current files with the latest snapshot and update only the files that changed:
```bash
node bin/brainai.js update .
```

### 3. Start Watch Mode
Monitor the project for real-time changes and automatically update the brain files:
```bash
node bin/brainai.js watch .
```

---

## ⚙️ Configuration

You can customize BrainAI's behavior by creating a `.brainai.config.json` file in your project root, or by adding a `"brainai"` key to your `package.json`.

### Example `.brainai.config.json`
```json
{
  "output": ".brain",
  "format": ["markdown", "json"],
  "maxFileSize": 1048576,
  "extraIgnorePatterns": [
    "*.log",
    "docs/temp/"
  ],
  "analysis": {
    "extractFunctions": true,
    "extractClasses": true,
    "maxFunctionsPerFile": 50
  }
}
```

### `.brainignore` File
To exclude specific directories or files from scans, create a `.brainignore` file in your project root. It supports standard Gitignore syntax:
```ignore
# Ignore documentation drafts
docs/drafts/

# Ignore local database files
*.db
```

---

## 🔌 Integrating with AI Assistants

### VS Code & Cursor / Windsurf
1. When starting a conversation with Cursor or Windsurf, mention or drop `.brain/brain.md` into the chat window (e.g., using `@brain.md`).
2. The AI will read the file and immediately possess a comprehensive overview of the code tree, exported classes, methods, and functions.
3. You can reference specific modules by name, and the AI will know exactly where they are and how they interact.

### Copilot / ChatGPT / Custom Prompts
Add a prompt like the following at the beginning of your chat session:
> "I have loaded the `.brain/brain.md` file representing my codebase overview. Please refer to this file to understand the project structure, modules, imports, and exports. Do not make assumptions about directory layouts outside of what is documented in `brain.md`."

---

## 🧪 Testing

BrainAI includes a built-in unit test suite verifying each module's correctness. Run the tests using:
```bash
npm test
```

Expected output:
```text
🚀 Running BrainAI Unit Tests...

--- Languages Utilities ---
  ✓ should correctly detect JavaScript language details
  ✓ should correctly detect config files
  ✓ should correctly detect categories
...
======================================
🏁 Test Suite Completed!
   Total Tests : 14
   Passed      : 14
   Failed      : 0
======================================
```
