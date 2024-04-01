#!/usr/bin/env node
// Usage: node github-comitter.js <repo-path> <start-date> <end-date>
// Requires: Claude Code CLI installed and logged in (claude --version to verify)
// No API key needed — uses your Claude Code subscription

'use strict';

const { execSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// No API key or SDK needed — uses the `claude` CLI (Claude Code subscription)
function checkClaudeCLI() {
  const r = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  if (r.status !== 0 || r.error) {
    console.error('Error: `claude` CLI not found. Make sure Claude Code is installed and you are logged in.');
    process.exit(1);
  }
}

// ── Input helpers ────────────────────────────────────────────────────────────

function ask(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, answer => { rl.close(); resolve(answer.trim()); });
  });
}

// ── Git helpers ──────────────────────────────────────────────────────────────

function isGitRepo(dir) {
  const r = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: dir });
  return r.status === 0;
}

function gitAdd(repoPath, file) {
  const r = spawnSync('git', ['add', file], { cwd: repoPath });
  if (r.status !== 0) throw new Error(r.stderr.toString().trim());
}

function gitCommit(repoPath, message, date) {
  const ts = `@${Math.floor(date.getTime() / 1000)} +0000`;
  const env = { ...process.env, GIT_AUTHOR_DATE: ts, GIT_COMMITTER_DATE: ts };
  const r = spawnSync('git', ['commit', '-m', message], { cwd: repoPath, env });
  if (r.status !== 0) throw new Error(r.stderr.toString().trim());
}

function gitRestoreFile(repoPath, file) {
  spawnSync('git', ['checkout', 'HEAD', '--', file], { cwd: repoPath });
}

function hasCommits(repoPath) {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath });
  return r.status === 0;
}

function gitAddAll(repoPath) {
  const r = spawnSync('git', ['add', '-A'], { cwd: repoPath });
  if (r.status !== 0) throw new Error(r.stderr.toString().trim());
}

function makeInitialCommit(repoPath, date) {
  gitAddAll(repoPath);
  const ts = `@${Math.floor(date.getTime() / 1000)} +0000`;
  const env = { ...process.env, GIT_AUTHOR_DATE: ts, GIT_COMMITTER_DATE: ts };
  const r = spawnSync('git', ['commit', '-m', 'Initial commit'], { cwd: repoPath, env });
  if (r.status !== 0) throw new Error(r.stderr.toString().trim());
}

function gitInit(dir) {
  const r = spawnSync('git', ['init'], { cwd: dir });
  if (r.status !== 0) throw new Error(r.stderr.toString().trim());
}

function gitConfigLocal(repoPath, key, value) {
  const r = spawnSync('git', ['config', '--local', key, value], { cwd: repoPath });
  if (r.status !== 0) throw new Error(r.stderr.toString().trim());
}

function gitConfigGet(repoPath, key) {
  const r = spawnSync('git', ['config', '--local', key], { cwd: repoPath });
  return r.status === 0 ? r.stdout.toString().trim() : null;
}

async function setupGitIdentity(repoPath) {
  const DEFAULT_NAME  = 'muhammaddev-1';
  const DEFAULT_EMAIL = 'muhammad.engineer.ai@gmail.com';

  const existingName  = gitConfigGet(repoPath, 'user.name');
  const existingEmail = gitConfigGet(repoPath, 'user.email');

  console.log('\n👤  Git identity setup');

  if (existingName || existingEmail) {
    console.log(`    Current: ${existingName || '(none)'} <${existingEmail || 'none'}>`);
    const keep = await ask('    Keep existing identity? (Y/n): ');
    if (!keep || keep.toLowerCase() === 'y' || keep.toLowerCase() === 'yes') {
      console.log('    Keeping existing git identity.\n');
      return;
    }
  }

  const nameInput  = await ask(`    Author name  [${DEFAULT_NAME}]: `);
  const emailInput = await ask(`    Author email [${DEFAULT_EMAIL}]: `);

  const name  = nameInput  || DEFAULT_NAME;
  const email = emailInput || DEFAULT_EMAIL;

  gitConfigLocal(repoPath, 'user.name',  name);
  gitConfigLocal(repoPath, 'user.email', email);

  console.log(`    Set: ${name} <${email}>\n`);
}

// ── Repo scanning ────────────────────────────────────────────────────────────

const IGNORE_DIRS = new Set([
  '.git', 'node_modules', '__pycache__', '.next', 'dist', 'build',
  'coverage', '.cache', 'vendor', 'target', '.tox', 'venv', '.venv',
]);

const SOURCE_EXTS = new Set([
  '.js', '.ts', '.jsx', '.tsx', '.py', '.go', '.rs', '.java', '.rb',
  '.php', '.c', '.cpp', '.h', '.cs', '.swift', '.kt', '.vue', '.svelte',
  '.css', '.scss', '.html', '.sh', '.yaml', '.yml', '.toml', '.json',
  '.md', '.txt',
]);

function walkTree(dir, repoRoot, depth = 0, maxDepth = 3) {
  if (depth > maxDepth) return [];
  const results = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return results; }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.gitignore') continue;
    if (IGNORE_DIRS.has(e.name)) continue;
    const rel = path.relative(repoRoot, path.join(dir, e.name));
    if (e.isDirectory()) {
      results.push(rel + '/');
      results.push(...walkTree(path.join(dir, e.name), repoRoot, depth + 1, maxDepth));
    } else {
      results.push(rel);
    }
  }
  return results;
}

function readKeyFiles(repoPath, tree) {
  const priority = ['README.md', 'README.txt', 'package.json', 'requirements.txt',
    'setup.py', 'Cargo.toml', 'go.mod', 'pom.xml', 'Makefile', '.gitignore'];
  const out = {};

  // Priority files first
  for (const name of priority) {
    if (!fs.existsSync(path.join(repoPath, name))) continue;
    try {
      out[name] = fs.readFileSync(path.join(repoPath, name), 'utf8').slice(0, 2500);
    } catch {}
  }

  // Source files (pick up to 6, prefer smaller ones)
  const sourceFiles = tree
    .filter(f => !f.endsWith('/') && SOURCE_EXTS.has(path.extname(f)) && !priority.includes(f))
    .slice(0, 12);

  const withSize = sourceFiles.map(f => {
    try { return { f, size: fs.statSync(path.join(repoPath, f)).size }; } catch { return null; }
  }).filter(Boolean).sort((a, b) => a.size - b.size);

  for (const { f } of withSize.slice(0, 6)) {
    if (out[f]) continue;
    try {
      out[f] = fs.readFileSync(path.join(repoPath, f), 'utf8').slice(0, 2000);
    } catch {}
  }

  return out;
}

// ── Date generation ──────────────────────────────────────────────────────────

function spreadDates(startStr, endStr, count) {
  const start = new Date(startStr).getTime();
  const end   = new Date(endStr).getTime();
  const segLen = (end - start) / count;

  return Array.from({ length: count }, (_, i) => {
    const segStart = start + i * segLen;
    const t = segStart + Math.random() * segLen;
    const d = new Date(t);
    // Business-hours feel: 9 AM – 6 PM UTC
    d.setUTCHours(9 + Math.floor(Math.random() * 9), Math.floor(Math.random() * 60), Math.floor(Math.random() * 60), 0);
    return d;
  }).sort((a, b) => a - b);
}

// ── Claude: commit plan ───────────────────────────────────────────────────────

async function generateCommitPlan(fileTree, keyFiles) {
  const filesContext = Object.entries(keyFiles)
    .map(([name, content]) => `=== ${name} ===\n${content}`)
    .join('\n\n---\n\n');

  const prompt = `You are generating a realistic git commit history for a software project.

REPOSITORY FILE TREE:
${fileTree.join('\n')}

KEY FILE CONTENTS:
${filesContext}

Generate exactly 7 realistic commits that a developer would have made while working on this project. Each commit makes one small, focused change to a SINGLE existing file.

RULES:
1. Only modify files that appear in the file tree above
2. Each change must be small and targeted (1-15 lines)
3. Choose "replace" to swap existing text, or "append" to add content at the end
4. For "replace": old_text must be a verbatim substring of the file content shown above (copy exactly, including whitespace)
5. For "append": new_text will be added at the very end of the file
6. Commit messages: imperative mood, ≤72 chars, no period at end
7. Make changes realistic: fix bugs, improve docs, add comments, refactor small sections, update configs, improve error handling, etc.
8. Vary the types of changes across commits

Return ONLY valid JSON — no markdown fences, no explanation — matching this schema exactly:
[
  {
    "message": "Fix off-by-one error in pagination",
    "file": "src/utils/paginate.js",
    "change": {
      "type": "replace",
      "old_text": "return page * limit",
      "new_text": "return (page - 1) * limit"
    }
  },
  {
    "message": "Add usage examples to README",
    "file": "README.md",
    "change": {
      "type": "append",
      "new_text": "\n## Examples\n\nBasic usage:\n\n\`\`\`js\nconst result = run();\n\`\`\`\n"
    }
  }
]`;

  const r = spawnSync('claude', ['-p', prompt], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  if (r.status !== 0 || r.error) {
    throw new Error('claude CLI failed: ' + (r.stderr || r.error?.message || 'unknown error'));
  }

  const text = r.stdout ?? '';
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) throw new Error('Claude did not return valid JSON array.\n\nRaw response:\n' + text.slice(0, 500));
  return JSON.parse(match[0]);
}

// ── Apply a single file change ────────────────────────────────────────────────

function applyChange(repoPath, filePath, change) {
  const full = path.join(repoPath, filePath);
  if (!fs.existsSync(full)) throw new Error(`File not found: ${filePath}`);

  let content = fs.readFileSync(full, 'utf8');

  if (change.type === 'replace') {
    if (!content.includes(change.old_text)) {
      throw new Error(`old_text not found in ${filePath}`);
    }
    // Replace only the first occurrence
    content = content.replace(change.old_text, change.new_text);
  } else if (change.type === 'append') {
    content = content + change.new_text;
  } else if (change.type === 'prepend') {
    content = change.new_text + content;
  } else {
    throw new Error(`Unknown change type: ${change.type}`);
  }

  fs.writeFileSync(full, content, 'utf8');
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════╗');
  console.log('║   GitHub Backdated Commit Generator  ║');
  console.log('╚══════════════════════════════════════╝\n');

  // Verify claude CLI is available
  checkClaudeCLI();

  // Collect inputs
  let repoPath   = process.argv[2] || await ask('Local repo path: ');
  let startDate  = process.argv[3] || await ask('Start date (YYYY-MM-DD): ');
  let endDate    = process.argv[4] || await ask('End date   (YYYY-MM-DD): ');

  repoPath = path.resolve(repoPath.replace(/^~/, process.env.HOME));

  // Validate path and dates
  if (!fs.existsSync(repoPath)) { console.error('Error: path does not exist:', repoPath); process.exit(1); }
  if (isNaN(Date.parse(startDate))) { console.error('Error: invalid start date. Use YYYY-MM-DD'); process.exit(1); }
  if (isNaN(Date.parse(endDate)))   { console.error('Error: invalid end date.   Use YYYY-MM-DD'); process.exit(1); }
  if (new Date(startDate) >= new Date(endDate)) { console.error('Error: start date must be before end date'); process.exit(1); }

  // Init git repo if needed
  if (!isGitRepo(repoPath)) {
    console.log('\n🔧  No git repo found — running git init...');
    try {
      gitInit(repoPath);
      console.log('    git init complete.');
    } catch (err) {
      console.error('Error: git init failed:', err.message);
      process.exit(1);
    }
  }

  // Set up local git identity (name + email)
  await setupGitIdentity(repoPath);

  // If no commits yet, make an initial commit with all existing files
  if (!hasCommits(repoPath)) {
    console.log('\n📦  No commits found — creating initial commit with all existing files...');
    try {
      const initDate = new Date(startDate);
      initDate.setUTCHours(10, 0, 0, 0);
      makeInitialCommit(repoPath, initDate);
      console.log('    Initial commit created.\n');
    } catch (err) {
      console.error('Error: initial commit failed:', err.message);
      process.exit(1);
    }
  }

  // Scan repo
  console.log('\n📂  Scanning repository...');
  const fileTree = walkTree(repoPath, repoPath);
  const keyFiles = readKeyFiles(repoPath, fileTree);
  console.log(`    Found ${fileTree.filter(f => !f.endsWith('/')).length} files, read ${Object.keys(keyFiles).length} for context\n`);

  // Generate commit plan
  console.log('🤖  Asking Claude to generate commit plan...');
  let plan;
  try {
    plan = await generateCommitPlan(fileTree, keyFiles);
  } catch (err) {
    console.error('\nFailed to generate commit plan:', err.message);
    process.exit(1);
  }
  console.log(`    Claude proposed ${plan.length} commits\n`);

  // Spread dates
  const dates = spreadDates(startDate, endDate, plan.length);

  // Execute
  console.log(`📝  Creating ${plan.length} commits between ${startDate} and ${endDate}:\n`);

  let ok = 0, failed = 0;
  for (let i = 0; i < plan.length; i++) {
    const { message, file, change } = plan[i];
    const date = dates[i];
    const dateLabel = date.toISOString().slice(0, 10);

    try {
      applyChange(repoPath, file, change);
      gitAdd(repoPath, file);
      gitCommit(repoPath, message, date);
      console.log(`  ✅  [${dateLabel}] ${message}`);
      console.log(`        → ${file} (${change.type})`);
      ok++;
    } catch (err) {
      console.log(`  ❌  [${dateLabel}] ${message}`);
      console.log(`        → SKIPPED: ${err.message}`);
      // Restore the file to HEAD to avoid dirty state
      try { gitRestoreFile(repoPath, file); } catch {}
      failed++;
    }
    console.log('');
  }

  console.log('─'.repeat(44));
  console.log(`✨  Done!  ${ok} committed, ${failed} skipped`);
  if (ok > 0) {
    console.log(`\nRun \`git log --oneline\` in ${repoPath} to verify.`);
  }
}

main().catch(err => {
  console.error('\nFatal:', err.message);
  process.exit(1);
});
