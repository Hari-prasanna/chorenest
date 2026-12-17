const SPREADSHEET_ID_PATTERN = /^[A-Za-z0-9_-]{25,}$/;
const ENVIRONMENT_METADATA_KEY = 'chorenest_environment';
// IANA links that follow the same rules as their target. Sheets reports its Berlin setting as Longyearbyen.
const TIME_ZONE_LINKS = { 'Arctic/Longyearbyen': 'Europe/Berlin' };

/**
 * Data access for the ChoreNest spreadsheet. Requires setupDatabase() to have run in this environment.
 * Kept as an object so google.script.run cannot call these methods from the browser.
 */
const SheetDb = {
  list: function (sheetName) {
    return monitorTimed_('sheets', function () {
      return readRecords_(openDatabase_(), sheetName);
    });
  },

  /** Reads several sheets with one spreadsheet open. Returns records keyed by sheet name. */
  listMany: function (sheetNames) {
    return monitorTimed_('sheets', function () {
      const spreadsheet = openDatabase_();
      const records = {};
      sheetNames.forEach(function (sheetName) {
        records[sheetName] = readRecords_(spreadsheet, sheetName);
      });
      return records;
    });
  },

  /**
   * Sets fields of the row with this ID. Only schema columns can change, never the ID or created_at, and rows are
   * never deleted: this is how a record is retired (for example a cancelled vacation).
   */
  update: function (sheetName, id, changes) {
    return monitorTimed_('sheets', function () {
      return updateRecord_(sheetName, id, changes);
    });
  },

  /**
   * Validates and appends a record, assigning its ID and created_at. Returns the stored record. A caller that must find
   * the row again after a lost answer passes its own `id`; it is then that caller's job to check, under its lock, that
   * the ID is not stored yet.
   */
  insert: function (sheetName, record, id) {
    return monitorTimed_('sheets', function () {
      return insertRecord_(sheetName, record, id);
    });
  },
};

/** Sets fields of the row with this ID (see SheetDb.update). */
function updateRecord_(sheetName, id, changes) {
  const schema = getSchema_(sheetName);
  Object.keys(changes).forEach(function (field) {
    if (schema.columns.indexOf(field) === -1 || field === schema.idColumn || field === CREATED_AT_COLUMN) {
      throw new Error(sheetName + ': ' + field + ' cannot be changed.');
    }
    const value = changes[field];
    if (!isBlank_(value) && !isCellValue_(value)) throw new Error(sheetName + ': ' + field + ' must be a string, number, boolean or date.');
    if (typeof value === 'string' && FORMULA_START_PATTERN.test(value)) throw new Error(sheetName + ': ' + field + ' must not start with = + - @ or a tab.');
  });
  const table = readTable_(openDatabase_(), sheetName);
  // Blank rows are skipped when reading, so find the real row number in the raw values of the same read.
  const idColumn = table.headers.indexOf(schema.idColumn);
  const index = table.values.findIndex(function (row, i) {
    return i > 0 && row[idColumn] === id;
  });
  if (index === -1) throw appError_('RECORD_NOT_FOUND', sheetName + ': no row with that ID.');
  const current = table.values[index];
  const fields = Object.keys(changes);
  // The row as it will be stored must itself be valid, so a half-applied or inconsistent row never reaches the Sheet.
  const before = {};
  const merged = {};
  table.headers.forEach(function (header, column) {
    before[header] = current[column];
    merged[header] = current[column];
  });
  fields.forEach(function (field) {
    merged[field] = isBlank_(changes[field]) ? '' : changes[field];
  });
  assertRowUpdate_(sheetName, before, merged);
  if (fields.length === 0) return;
  // One write for the whole change, so a failure can never leave some columns changed and others not. It covers the columns
  // from the first to the last changed one, with the unchanged ones in between written back as they are.
  const columns = fields.map(function (field) {
    return table.headers.indexOf(field);
  });
  const first = Math.min.apply(null, columns);
  const last = Math.max.apply(null, columns);
  const row = [];
  for (let column = first; column <= last; column++) {
    const field = table.headers[column];
    row.push(fields.indexOf(field) !== -1 ? (isBlank_(changes[field]) ? '' : changes[field]) : (current[column] === undefined ? '' : current[column]));
  }
  table.sheet.getRange(index + 1, first + 1, 1, last - first + 1).setValues([row]);
}

/** Validates and appends a record (see SheetDb.insert). */
function insertRecord_(sheetName, record, id) {
  validateRecord_(sheetName, record);
  if (id !== undefined && (typeof id !== 'string' || !ID_PATTERN.test(id))) throw new Error(sheetName + ': the ID is not a usable row ID.');
  // Appending needs only the header order; every read of this sheet still checks its rows.
  const table = readTable_(openDatabase_(), sheetName, true);
  const stored = Object.assign({}, record);
  stored[getSchema_(sheetName).idColumn] = id === undefined ? Utilities.getUuid() : id;
  stored[CREATED_AT_COLUMN] = new Date();
  table.sheet.appendRow(recordToRow_(table.headers, stored));
  return stored;
}

/** Opens this project's configured spreadsheet. Fails before opening anything if configuration is invalid. */
function openSpreadsheet_() {
  const environment = getEnvironment_();
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!SPREADSHEET_ID_PATTERN.test(spreadsheetId || '')) {
    throw appError_('CONFIG_INVALID', 'Invalid SPREADSHEET_ID Script Property. Use the ID from the spreadsheet URL, not the full URL.');
  }
  let spreadsheet;
  try {
    spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  } catch (error) {
    logError_(error);
    throw appError_('SPREADSHEET_UNAVAILABLE', 'The spreadsheet in SPREADSHEET_ID cannot be opened. Check the ID and sharing.');
  }
  return { environment: environment, spreadsheet: spreadsheet };
}

function getEnvironmentMarker_(spreadsheet) {
  const entry = spreadsheet.getDeveloperMetadata().filter(function (metadata) {
    return metadata.getKey() === ENVIRONMENT_METADATA_KEY;
  })[0];
  return entry ? entry.getValue() : null;
}

// The spreadsheet that passed the checks below, reused for the rest of this execution only: Apps Script starts every
// execution with fresh globals. Only the handle is kept, never row data, and a failed check keeps nothing.
let openedDatabase_ = null;

// The marker written by setupDatabase() stops one environment using another's spreadsheet
// if SPREADSHEET_ID is copied between projects by mistake.
function openDatabase_() {
  if (openedDatabase_) return openedDatabase_;
  const db = openSpreadsheet_();
  const marker = getEnvironmentMarker_(db.spreadsheet);
  if (marker === null) {
    throw appError_('DATABASE_NOT_SET_UP', 'Spreadsheet is not set up. Run setupDatabase().');
  }
  if (marker !== db.environment) {
    throw appError_('DATABASE_ENVIRONMENT_MISMATCH', 'Spreadsheet belongs to ' + marker + ', not ' + db.environment + '. Check SPREADSHEET_ID.');
  }
  // Sheets converts Dates through the spreadsheet's time zone; a different script time zone shifts them.
  const spreadsheetTimeZone = db.spreadsheet.getSpreadsheetTimeZone();
  const scriptTimeZone = Session.getScriptTimeZone();
  if (!timeZonesMatch_(spreadsheetTimeZone, scriptTimeZone)) {
    throw appError_('TIMEZONE_MISMATCH', 'Spreadsheet time zone ' + spreadsheetTimeZone + ' does not match script time zone ' + scriptTimeZone + '.');
  }
  openedDatabase_ = db.spreadsheet;
  return db.spreadsheet;
}

function timeZonesMatch_(first, second) {
  const canonical = function (timeZone) {
    return Object.prototype.hasOwnProperty.call(TIME_ZONE_LINKS, timeZone) ? TIME_ZONE_LINKS[timeZone] : timeZone;
  };
  return canonical(first) === canonical(second);
}

function readTable_(spreadsheet, sheetName, headerOnly) {
  getSchema_(sheetName);
  const sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) throw appError_('DATABASE_NOT_SET_UP', 'Missing sheet: ' + sheetName + '. Run setupDatabase().');
  const inspection = inspectSheet_(sheet, sheetName, headerOnly);
  const problems = inspection.errors.concat(inspection.missing.map(function (column) {
    return 'missing column: ' + column;
  }));
  // Missing columns are fixed by re-running setupDatabase(); other header problems need manual repair.
  if (problems.length) throw appError_(inspection.errors.length ? 'SCHEMA_INVALID' : 'DATABASE_NOT_SET_UP', sheetName + ': ' + problems.join('; '));
  return { sheet: sheet, headers: inspection.headers, rows: inspection.rows, values: inspection.values };
}

function readRecords_(spreadsheet, sheetName) {
  const table = readTable_(spreadsheet, sheetName);
  return table.rows.map(function (row) {
    return rowToRecord_(table.headers, row);
  });
}

/** Reads a sheet's header row and non-blank data rows (or only the header row), and reports schema problems. */
function inspectSheet_(sheet, sheetName, headerOnly) {
  const values = sheet.getLastRow() === 0 ? []
    : headerOnly ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()
    : sheet.getDataRange().getValues();
  const headers = (values[0] || []).map(String);
  while (headers.length && headers[headers.length - 1] === '') headers.pop();

  const result = checkHeaders_(sheetName, headers);
  const rows = values.slice(1).filter(function (row) {
    return !isBlankRow_(row);
  });
  const hasUnlabelledData = rows.some(function (row) {
    return !isBlankRow_(row.slice(headers.length));
  });
  if (hasUnlabelledData) result.errors.push('data in a column without a header');

  return { headers: headers, rows: rows, values: values, missing: result.missing, errors: result.errors };
}
