/**
 * Pure repair logic for the Google Sheets follow-up tracker.
 * Runs in Google Apps Script (V8) and is loaded by the Node tests through vm.
 */

var REQUIRED_HEADERS = ['Received', 'Name', 'Email', 'Status', 'FollowUp', 'Notes'];

function pad2_(n) {
  return String(n).padStart(2, '0');
}

function isoFromDate_(d) {
  return d.getFullYear() + '-' + pad2_(d.getMonth() + 1) + '-' + pad2_(d.getDate());
}

/** Accepts Date, ISO YYYY-MM-DD, or German DD.MM.YYYY. Returns YYYY-MM-DD or ''. */
function parseLooseDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return isoFromDate_(value);
  var text = String(value == null ? '' : value).trim();
  if (!text) return '';
  var m = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    var iso = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (iso.getUTCFullYear() === +m[1] && iso.getUTCMonth() + 1 === +m[2] && iso.getUTCDate() === +m[3]) return text;
    return '';
  }
  m = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) {
    var d = +m[1], mo = +m[2], y = +m[3];
    var check = new Date(Date.UTC(y, mo - 1, d));
    if (check.getUTCFullYear() === y && check.getUTCMonth() + 1 === mo && check.getUTCDate() === d) return y + '-' + pad2_(mo) + '-' + pad2_(d);
    return '';
  }
  return '';
}

function addDaysIso_(iso, days) {
  if (!iso) return '';
  var parts = iso.split('-').map(Number);
  var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return d.getUTCFullYear() + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate());
}

function normalizeHeader_(value) {
  return String(value == null ? '' : value).trim().toLowerCase().replace(/[\s_-]+/g, '');
}

/**
 * Repairs the Leads sheet rows (header row first).
 * Rules:
 *  - trim text, lowercase and validate email
 *  - parse Received and FollowUp dates to YYYY-MM-DD (blank if invalid)
 *  - drop exact duplicate emails, keeping the newest Received row
 *  - set FollowUp to Received + 3 days for open leads without a valid FollowUp
 * Returns { rows, notes, stats }. Never changes a row with no email; it flags it.
 */
function repairRows_(rawRows) {
  var rows = Array.isArray(rawRows) ? rawRows.map(function (r) { return r.slice(); }) : [];
  var notes = [];
  var stats = { rowsBefore: Math.max(0, rows.length - 1), rowsAfter: 0, duplicatesRemoved: 0, invalidDates: 0, datesNormalized: 0, followUpsSet: 0, missingEmails: 0 };
  if (!rows.length) return { rows: [REQUIRED_HEADERS.slice()], notes: ['empty sheet; header written'], stats: stats };

  var headerMap = {};
  rows[0].forEach(function (h, i) { headerMap[normalizeHeader_(h)] = i; });
  var aliases = { received: ['received', 'datum', 'date', 'eingegangen'], email: ['email', 'e-mail', 'mail'], name: ['name', 'kontakt'], status: ['status', 'state'], followup: ['followup', 'follow-up', 'wiedervorlage'], notes: ['notes', 'notiz', 'notizen'] };
  function colIndex(key) {
    for (var i = 0; i < aliases[key].length; i++) {
      var idx = headerMap[normalizeHeader_(aliases[key][i])];
      if (idx != null) return idx;
    }
    return -1;
  }
  var cols = {};
  REQUIRED_HEADERS.forEach(function (h) { cols[h] = colIndex(h.toLowerCase()); });
  if (Object.keys(cols).some(function (k) { return cols[k] < 0; })) {
    notes.push('header repaired to canonical columns');
    rows[0] = REQUIRED_HEADERS.slice();
    cols = { Received: 0, Name: 1, Email: 2, Status: 3, FollowUp: 4, Notes: 5 };
  } else {
    rows[0] = REQUIRED_HEADERS.slice();
  }

  var seen = {};
  var kept = [];
  for (var r = 1; r < rows.length; r++) {
    var src = rows[r];
    if (!Array.isArray(src) || src.every(function (c) { return String(c == null ? '' : c).trim() === ''; })) continue;
    var receivedRaw = src[cols.Received];
    var received = parseLooseDate_(receivedRaw);
    if (received) {
      if (String(receivedRaw).trim() !== received && !(receivedRaw instanceof Date)) stats.datesNormalized++;
    } else if (String(receivedRaw == null ? '' : receivedRaw).trim()) {
      stats.invalidDates++;
      notes.push('row ' + (r + 1) + ': invalid Received date "' + String(receivedRaw).trim() + '" cleared');
    }
    var followRaw = src[cols.FollowUp];
    var follow = parseLooseDate_(followRaw);
    if (follow) {
      if (String(followRaw).trim() !== follow && !(followRaw instanceof Date)) stats.datesNormalized++;
    } else if (String(followRaw == null ? '' : followRaw).trim()) {
      stats.invalidDates++;
      notes.push('row ' + (r + 1) + ': invalid FollowUp date "' + String(followRaw).trim() + '" cleared');
    }
    var email = String(src[cols.Email] == null ? '' : src[cols.Email]).trim().toLowerCase();
    var name = String(src[cols.Name] == null ? '' : src[cols.Name]).trim();
    var status = String(src[cols.Status] == null ? '' : src[cols.Status]).trim().toLowerCase();
    var note = String(src[cols.Notes] == null ? '' : src[cols.Notes]).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      stats.missingEmails++;
      notes.push('row ' + (r + 1) + ': invalid or missing email; row kept for manual review');
      kept.push({ received: received, name: name, email: email, status: status, follow: follow, note: note, invalidEmail: true, order: r });
      continue;
    }
    var generatedFollow = false;
    if (!follow && received && (status === '' || status === 'new' || status === 'contacted' || status === 'open')) {
      follow = addDaysIso_(received, 3);
      generatedFollow = true;
    }
    var rowObj = { received: received, name: name, email: email, status: status, follow: follow, note: note, invalidEmail: false, order: r, followSet: generatedFollow };
    if (seen[email] != null) {
      var prev = kept[seen[email]];
      var prevTime = prev.received || '';
      var nextTime = rowObj.received || '';
      if (nextTime > prevTime || (nextTime === prevTime && rowObj.order > prev.order)) {
        kept[seen[email]] = rowObj;
        notes.push('duplicate email ' + email + ': kept row ' + (r + 1) + ', replaced row ' + (prev.order + 1));
      } else {
        notes.push('duplicate email ' + email + ': dropped row ' + (r + 1));
      }
      stats.duplicatesRemoved++;
    } else {
      seen[email] = kept.length;
      kept.push(rowObj);
    }
  }

  kept.sort(function (a, b) {
    if (a.invalidEmail !== b.invalidEmail) return a.invalidEmail ? 1 : -1;
    if ((a.received || '') !== (b.received || '')) return (a.received || '') < (b.received || '') ? 1 : -1;
    return a.order - b.order;
  });
  var out = [rows[0]];
  stats.followUpsSet = kept.filter(function (row) { return row.followSet; }).length;
  kept.forEach(function (row) { out.push([row.received, row.name, row.email, row.status, row.follow, row.note]); });
  stats.rowsAfter = kept.length;
  return { rows: out, notes: notes, stats: stats };
}

function buildDigest_(stats, notes) {
  var lines = [
    'Repair summary',
    '- rows before: ' + stats.rowsBefore,
    '- rows after: ' + stats.rowsAfter,
    '- duplicates removed: ' + stats.duplicatesRemoved,
    '- dates normalized: ' + stats.datesNormalized,
    '- invalid dates cleared: ' + stats.invalidDates,
    '- follow-ups set: ' + stats.followUpsSet,
    '- invalid emails flagged: ' + stats.missingEmails
  ];
  if (notes && notes.length) lines.push('', 'Notes', notes.map(function (n) { return '- ' + n; }).join('\n'));
  return lines.join('\n');
}
