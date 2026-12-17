#!/usr/bin/env node
/**
 * Runs the 14 agent-misuse tests through `node --test` and prints a small
 * machine-readable report with a SHA-256 over the case list.
 *
 *   node demo/run-agent-misuse.mjs
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'test/agent-misuse.test.mjs'], {
  cwd: root,
  encoding: 'utf8'
});
const lines = `${run.stdout || ''}\n${run.stderr || ''}`.split(/\r?\n/);
const cases = [];
for (const line of lines) {
  const m = line.match(/^(ok|not ok) \d+ - (.+)$/);
  if (m) cases.push({ name: m[2].trim(), passed: m[1] === 'ok' });
}
const passed = cases.filter((c) => c.passed).length;
const failed = cases.length - passed;
const report = { suite: 'agent-misuse', total: cases.length, passed, failed, cases };
const sha256 = createHash('sha256').update(JSON.stringify(report)).digest('hex');
const outAt = process.argv.indexOf('--out');
if (outAt !== -1 && process.argv[outAt + 1]) {
  writeFileSync(path.resolve(root, process.argv[outAt + 1]), JSON.stringify({ ...report, sha256 }, null, 2) + '\n');
}

console.log('Agent misuse report — Leads sheet guard');
console.log('Case | Result | Name');
for (let i = 0; i < cases.length; i++) {
  console.log(`${String(i + 1).padStart(2, '0')} | ${cases[i].passed ? 'PASS' : 'FAIL'} | ${cases[i].name}`);
}
console.log(`\nTotal: ${report.total} · Passed: ${passed} · Failed: ${failed}`);
console.log(`Report SHA-256: ${sha256}`);
if (run.status !== 0 || failed > 0 || cases.length !== 14) process.exit(1);
