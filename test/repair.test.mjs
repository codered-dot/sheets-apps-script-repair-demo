import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function loadCsv(file) {
  const text = fs.readFileSync(file, 'utf8').trim();
  return text.split(/\r?\n/).map((line) => {
    const cells = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = !quoted;
      else if (ch === ',' && !quoted) { cells.push(cur); cur = ''; }
      else cur += ch;
    }
    cells.push(cur);
    return cells;
  });
}

function makeAppsScript() {
  const sheets = {};
  const sheet = (name, rows) => {
    const state = { name, rows: rows.map((r) => r.slice()), boldHeader: false };
    const api = {
      getDataRange: () => ({ getValues: () => state.rows.map((r) => r.slice()) }),
      clearContents: () => { state.rows = []; },
      getRange: (row, col, numRows, numCols) => ({
        setValues: (values) => {
          while (state.rows.length < row - 1 + values.length) state.rows.push([]);
          values.forEach((r, i) => {
            const target = state.rows[row - 1 + i] || [];
            r.forEach((v, j) => { target[col - 1 + j] = v; });
            state.rows[row - 1 + i] = target;
          });
        },
        getValues: () => state.rows.slice(row - 1, row - 1 + numRows).map((r) => r.slice(col - 1, col - 1 + numCols)),
        setFontWeight: () => { if (row === 1) state.boldHeader = true; }
      }),
      autoResizeColumns: () => {},
      appendRow: (values) => { state.rows.push(values.slice()); },
      getLastRow: () => state.rows.length
    };
    sheets[name] = { state, api };
    return api;
  };
  sheet('Leads', loadCsv(path.join(root, 'fixtures/leads-before.csv')));
  sheet('Log', [['Timestamp', 'Action', 'RowsBefore', 'RowsAfter', 'DuplicatesRemoved']]);
  const triggers = [];
  const ss = {
    getSheetByName: (name) => (sheets[name] ? sheets[name].api : null),
    insertSheet: (name) => sheet(name, []),
    getActiveSpreadsheet: () => ss
  };
  const context = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, getActive: () => ss },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      newTrigger: (fn) => {
        const t = { handler: fn, getHandlerFunction: () => t.handler };
        return {
          forSpreadsheet: () => ({ onFormSubmit: () => ({ create: () => { triggers.push(t); return t; } }) })
        };
      }
    },
    console
  };
  vm.createContext(context);
  for (const f of ['src/Core.gs', 'src/Code.gs']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), context, { filename: f });
  }
  return { context, sheets, triggers, getLeads: () => sheets.Leads.state.rows };
}

test('Core.gs parses German and ISO dates and rejects impossible dates', () => {
  const { context } = makeAppsScript();
  assert.equal(context.parseLooseDate_('01.12.2026'), '2026-12-01');
  assert.equal(context.parseLooseDate_('2026-11-28'), '2026-11-28');
  assert.equal(context.parseLooseDate_('31.11.2026'), '');
  assert.equal(context.parseLooseDate_('not a date'), '');
  assert.equal(context.addDaysIso_('2026-12-01', 3), '2026-12-04');
});

test('repairLeadsWorkbook repairs the real fixture in a fake Sheets workbook', () => {
  const { context, getLeads, sheets, triggers } = makeAppsScript();
  const digest = context.repairLeadsWorkbook();
  const rows = getLeads();
  assert.deepEqual(rows[0], ['Received', 'Name', 'Email', 'Status', 'FollowUp', 'Notes']);
  assert.equal(rows.length, 6, 'header + 5 kept rows: anna, ben, bad, carla, no-email');
  const byEmail = Object.fromEntries(rows.slice(1).map((r) => [r[2] || '(missing)', r]));
  assert.equal(byEmail['anna@example.com'][0], '2026-12-01');
  assert.equal(byEmail['anna@example.com'][1], 'Anna Meyer');
  assert.equal(byEmail['anna@example.com'][4], '2026-12-04', 'existing valid follow-up kept');
  assert.equal(byEmail['ben@example.com'][4], '2026-12-01', 'existing valid follow-up kept');
  assert.equal(byEmail['carla@example.com'][4], '2026-12-05');
  assert.equal(byEmail['(missing)'].length, 6, 'row without email kept for review');
  assert.deepEqual(byEmail['bad@example.com'], ['', 'Bad Date', 'bad@example.com', 'new', '', 'impossible day']);
  assert.equal(rows[rows.length - 1][2], '', 'invalid-email row moved to the bottom for review');
  assert.match(digest, /duplicates removed: 2/);
  assert.match(digest, /invalid dates cleared: 1/);
  assert.match(digest, /dates normalized: 3/);
  assert.match(digest, /follow-ups set: 0/);
  assert.match(digest, /invalid emails flagged: 1/);
  assert.equal(sheets.Log.state.rows.length, 2);
  assert.equal(sheets.Log.state.rows[1][1], 'repairLeadsWorkbook');

  assert.equal(context.installFollowUpTrigger(), 'trigger installed');
  assert.equal(context.installFollowUpTrigger(), 'trigger already exists; no duplicate created');
  assert.equal(triggers.length, 1);
});

test('onLeadFormSubmit normalizes an incoming form row and deduplicates existing email', () => {
  const { context, getLeads } = makeAppsScript();
  context.repairLeadsWorkbook();
  context.onLeadFormSubmit({ values: ['03.12.2026', ' Anna Meyer ', ' ANNA@example.com ', '', '', 'updated via form'] });
  const rows = getLeads();
  const annaRows = rows.filter((r) => r[2] === 'anna@example.com');
  assert.equal(annaRows.length, 1);
  assert.equal(annaRows[0][0], '2026-12-03');
  assert.equal(annaRows[0][3], 'new');
  assert.equal(annaRows[0][4], '2026-12-06');
  context.onLeadFormSubmit({ values: ['2026-12-04', 'Dan New', 'DAN@example.com', '', '', 'new lead'] });
  assert.equal(getLeads().filter((r) => r[2] === 'dan@example.com').length, 1);
});
