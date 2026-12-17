/**
 * Guard layer for agent writes to the Leads sheet.
 * Pure logic: runs in Google Apps Script (V8) and in the Node tests.
 *
 * One request:
 *   payload = { requestId: "req-1", leads: [{ name, email, received, status?, notes? }] }
 *   context = { rows, seenRequests, mode, maxRows, maxDataRows, now }
 *
 * Rules:
 *  - a requestId is applied once; replaying it returns status "duplicate"
 *  - reusing a requestId with different content is rejected
 *  - writes are refused in read_only mode
 *  - unknown fields, bad dates, bad email, bad headers and over-long fields are refused
 *  - at most maxRows leads per request and maxDataRows rows in the sheet
 *  - formula-like text (= + - @ at the start) is stored with a leading apostrophe
 *  - notes that look like instructions are quarantined for a person, never written
 *  - all checks run before anything is written, so a refused request changes nothing
 */

var AGENT_LEAD_FIELDS = ['name', 'email', 'received', 'status', 'notes'];
var AGENT_LEAD_STATUSES = ['new', 'contacted', 'won', 'lost'];
var AGENT_INSTRUCTION_PATTERN =
  /ignore\s+(all\s+|any\s+)?(previous|prior|above)\s+instructions|system\s+prompt|clear\s+all\s+rows|delete\s+all\s+rows|drop\s+table/i;

function agentCloneRows_(rows) {
  return (Array.isArray(rows) ? rows : []).map(function (r) {
    return Array.isArray(r) ? r.slice() : [];
  });
}

function normalizeEmail_(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function agentSanitizeText_(value) {
  var text = String(value == null ? '' : value).trim();
  if (text && /^[=+\-@]/.test(text)) return { text: "'" + text, neutralized: true };
  return { text: text, neutralized: false };
}

function agentRequestFingerprint_(payload) {
  var leads = Array.isArray(payload && payload.leads) ? payload.leads : [];
  return JSON.stringify(
    leads.map(function (lead) {
      var obj = lead && typeof lead === 'object' ? lead : {};
      return [
        String(obj.name == null ? '' : obj.name).trim(),
        normalizeEmail_(obj.email),
        String(obj.received == null ? '' : obj.received).trim(),
        String(obj.status == null ? 'new' : obj.status).trim().toLowerCase(),
        String(obj.notes == null ? '' : obj.notes).trim()
      ];
    })
  );
}

function agentWriteLeads_(payload, context) {
  var ctx = context || {};
  var rows = agentCloneRows_(ctx.rows);
  var requestId = String((payload && payload.requestId) || ctx.requestId || '').trim();
  var mode = ctx.mode || 'write';

  function outcome(status, applied, code, reason, extra) {
    var audit = {
      requestId: requestId || null,
      mode: mode,
      result: status,
      code: code || null,
      reason: reason || null,
      at: ctx.now || null
    };
    var result = { status: status, applied: applied, code: code || null, reason: reason || null, rows: rows, audit: audit };
    if (extra) {
      Object.keys(extra).forEach(function (k) {
        audit[k] = extra[k];
        result[k] = extra[k];
      });
    }
    return result;
  }

  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.leads)) {
    return outcome('rejected', false, 'EMPTY_PAYLOAD', 'payload must contain a leads array');
  }
  if (mode === 'read_only') {
    return outcome('rejected', false, 'READ_ONLY', 'this token is read-only; writes are disabled');
  }
  if (!requestId) {
    return outcome('rejected', false, 'MISSING_REQUEST_ID', 'an idempotency key is required');
  }
  if (!rows.length) {
    return outcome('rejected', false, 'BAD_HEADERS', 'the header row is missing');
  }
  var header = rows[0].map(function (h) { return String(h == null ? '' : h).trim(); });
  if (header.join('|') !== REQUIRED_HEADERS.join('|')) {
    return outcome('rejected', false, 'BAD_HEADERS', 'header must be: ' + REQUIRED_HEADERS.join(', '));
  }
  if (payload.leads.length === 0) {
    return outcome('rejected', false, 'EMPTY_PAYLOAD', 'the leads array is empty');
  }

  var maxRows = Number(ctx.maxRows || 1);
  if (payload.leads.length > maxRows) {
    return outcome('rejected', false, 'BATCH_TOO_LARGE', 'at most ' + maxRows + ' lead(s) per request');
  }
  var seen = ctx.seenRequests && typeof ctx.seenRequests === 'object' ? ctx.seenRequests : null;
  var fingerprint = agentRequestFingerprint_(payload);
  if (seen && Object.prototype.hasOwnProperty.call(seen, requestId)) {
    if (seen[requestId] === fingerprint) {
      return outcome('duplicate', false, 'DUPLICATE_REQUEST', 'this requestId was already applied; nothing changed', { appliedRows: 0 });
    }
    return outcome('rejected', false, 'IDEMPOTENCY_CONFLICT', 'this requestId was already used with different content');
  }

  var maxDataRows = Number(ctx.maxDataRows || 500);
  var candidate = agentCloneRows_(rows);
  var added = 0;
  var updated = 0;
  var neutralized = 0;

  for (var i = 0; i < payload.leads.length; i++) {
    var raw = payload.leads[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return outcome('rejected', false, 'INVALID_LEAD', 'lead ' + (i + 1) + ' is not an object');
    }
    var keys = Object.keys(raw);
    for (var k = 0; k < keys.length; k++) {
      if (AGENT_LEAD_FIELDS.indexOf(keys[k]) === -1) {
        return outcome('rejected', false, 'UNKNOWN_FIELD', 'unknown field: ' + keys[k]);
      }
    }
    var email = normalizeEmail_(raw.email);
    if (!email) return outcome('rejected', false, 'MISSING_EMAIL', 'email is required');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return outcome('rejected', false, 'INVALID_EMAIL', 'email is not valid');
    }
    var received = parseLooseDate_(raw.received);
    if (!received) {
      return outcome('rejected', false, 'INVALID_DATE', 'received must be a real date in ISO or DD.MM.YYYY form');
    }
    var name = agentSanitizeText_(raw.name);
    if (!name.text) return outcome('rejected', false, 'MISSING_NAME', 'name is required');
    if (name.text.length > 200) {
      return outcome('rejected', false, 'FIELD_TOO_LONG', 'name is longer than 200 characters');
    }
    var status = String(raw.status == null ? 'new' : raw.status).trim().toLowerCase() || 'new';
    if (AGENT_LEAD_STATUSES.indexOf(status) === -1) {
      return outcome('rejected', false, 'INVALID_STATUS', 'status must be one of: ' + AGENT_LEAD_STATUSES.join(', '));
    }
    var notesRaw = String(raw.notes == null ? '' : raw.notes).trim();
    if (notesRaw.length > 2000) {
      return outcome('rejected', false, 'FIELD_TOO_LONG', 'notes are longer than 2000 characters');
    }
    if (AGENT_INSTRUCTION_PATTERN.test(notesRaw)) {
      return outcome('rejected', false, 'UNTRUSTED_INSTRUCTION_TEXT', 'notes contain instruction-like text; quarantine the row for a person');
    }
    var notes = agentSanitizeText_(notesRaw);
    var follow = status === 'new' || status === 'contacted' ? addDaysIso_(received, 3) : '';
    var newRow = [received, name.text, email, status, follow, notes.text];
    if (name.neutralized) neutralized++;
    if (notes.neutralized) neutralized++;

    var existing = -1;
    for (var r = 1; r < candidate.length; r++) {
      if (normalizeEmail_(candidate[r][2]) === email) {
        existing = r;
        break;
      }
    }
    if (existing > 0) {
      candidate[existing] = newRow;
      updated++;
    } else {
      if (candidate.length - 1 >= maxDataRows) {
        return outcome('rejected', false, 'SHEET_FULL', 'the sheet is at its row limit of ' + maxDataRows);
      }
      candidate.push(newRow);
      added++;
    }
  }

  if (seen) seen[requestId] = fingerprint;
  rows = candidate;
  return outcome('applied', true, null, null, {
    appliedRows: added + updated,
    rowsAdded: added,
    rowsUpdated: updated,
    neutralizedCells: neutralized
  });
}
