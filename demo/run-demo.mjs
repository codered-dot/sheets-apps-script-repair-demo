import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const csv = fs.readFileSync(path.join(root, 'fixtures/leads-before.csv'), 'utf8').trim().split(/\r?\n/).map((line) => {
  const cells = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && q && line[i + 1] === '"') { cur += '"'; i++; }
    else if (ch === '"') q = !q;
    else if (ch === ',' && !q) { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
});
const context = {};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/Core.gs'), 'utf8'), context);
const result = context.repairRows_(csv);
console.log('BEFORE (fixtures/leads-before.csv)');
console.log(csv.map((r) => r.join(' | ')).join('\n'));
console.log('\nAFTER (repairRows_)');
console.log(result.rows.map((r) => r.join(' | ')).join('\n'));
console.log('\n' + context.buildDigest_(result.stats, result.notes));
