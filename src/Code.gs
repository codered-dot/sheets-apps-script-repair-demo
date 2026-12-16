/**
 * Apps Script entry point for the follow-up tracker repair demo.
 * Copy Core.gs and Code.gs into a test copy of the spreadsheet (Extensions > Apps Script),
 * then run repairLeadsWorkbook once from the editor.
 */

var LEADS_SHEET = 'Leads';
var LOG_SHEET = 'Log';
var FOLLOWUP_HANDLER = 'onLeadFormSubmit';

function repairLeadsWorkbook() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(LEADS_SHEET);
  if (!sheet) throw new Error('Sheet "' + LEADS_SHEET + '" not found');
  var values = sheet.getDataRange().getValues();
  var result = repairRows_(values);
  sheet.clearContents();
  sheet.getRange(1, 1, result.rows.length, result.rows[0].length).setValues(result.rows);
  sheet.getRange(1, 1, 1, REQUIRED_HEADERS.length).setFontWeight('bold');
  sheet.autoResizeColumns(1, REQUIRED_HEADERS.length);
  var log = ss.getSheetByName(LOG_SHEET) || ss.insertSheet(LOG_SHEET);
  log.appendRow([new Date(), 'repairLeadsWorkbook', result.stats.rowsBefore, result.stats.rowsAfter, result.stats.duplicatesRemoved]);
  return buildDigest_(result.stats, result.notes);
}

/**
 * Form submit handler. Rewrites the Leads block through repairRows_ so the
 * newest submission wins for an existing email and only one row remains.
 * Run installFollowUpTrigger once to install the single trigger.
 */
function onLeadFormSubmit(e) {
  if (!e || !e.values) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(LEADS_SHEET);
  if (!sheet) throw new Error('Sheet "' + LEADS_SHEET + '" not found');
  var values = e.values;
  var received = parseLooseDate_(values[0]) || parseLooseDate_(new Date());
  var email = String(values[2] == null ? '' : values[2]).trim().toLowerCase();
  if (!email) return;
  var data = sheet.getDataRange().getValues();
  if (!data.length) data = [REQUIRED_HEADERS.slice()];
  var next = data.filter(function (row, i) {
    return i === 0 || String(row[2] == null ? '' : row[2]).trim().toLowerCase() !== email;
  });
  next.push([received, String(values[1] || '').trim(), email, 'new', addDaysIso_(received, 3), String(values[5] || '').trim()]);
  var result = repairRows_(next);
  sheet.clearContents();
  sheet.getRange(1, 1, result.rows.length, result.rows[0].length).setValues(result.rows);
  return buildDigest_(result.stats, result.notes);
}

function installFollowUpTrigger() {
  var existing = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === FOLLOWUP_HANDLER;
  });
  if (existing.length) return 'trigger already exists; no duplicate created';
  ScriptApp.newTrigger(FOLLOWUP_HANDLER).forSpreadsheet(SpreadsheetApp.getActive()).onFormSubmit().create();
  return 'trigger installed';
}
