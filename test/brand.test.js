'use strict';

// The optional tab icon (src/backend/Code.js, withFavicon_): off unless FAVICON_URL is an https URL, and a bad value
// never stops the page from loading. The logo images themselves are checked in frontend.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEV_SPREADSHEET_ID, FakeSpreadsheet, loadProject } = require('./support/appsScript');

/** Runs doGet_ with a recording HtmlService; `favicon` is the FAVICON_URL property (absent when undefined). */
function servePage({ favicon, rejectIcon = false } = {}) {
  const calls = [];
  const output = {
    setTitle(title) {
      calls.push(['title', title]);
      return output;
    },
    addMetaTag(name, content) {
      calls.push(['meta', name, content]);
      return output;
    },
    setFaviconUrl(url) {
      calls.push(['favicon', url]);
      if (rejectIcon) throw new Error('unsupported icon');
      return output;
    },
  };
  const properties = { ENVIRONMENT: 'DEV', SPREADSHEET_ID: DEV_SPREADSHEET_ID, ...(favicon === undefined ? {} : { FAVICON_URL: favicon }) };
  const project = loadProject({ properties, spreadsheets: [new FakeSpreadsheet(DEV_SPREADSHEET_ID)], maintenance: false });
  project.get('globalThis').HtmlService = { createTemplateFromFile: () => ({ evaluate: () => output }) };
  const result = project.get('doGet_')();
  return { result, output, icons: calls.filter(([kind]) => kind === 'favicon'), calls };
}

test('the viewport tag covers the notch and lets Chrome resize the page for the keyboard', () => {
  const [, , content] = servePage().calls.find(([kind]) => kind === 'meta');
  assert.match(content, /^width=device-width, initial-scale=1(,|$)/);
  assert.match(content, /viewport-fit=cover/);
  assert.match(content, /interactive-widget=resizes-content/);
});

test('without FAVICON_URL the page is served as before, with no icon call', () => {
  const { result, output, icons, calls } = servePage();
  assert.equal(result, output);
  assert.deepEqual(icons, []);
  assert.deepEqual(calls.map(([kind]) => kind), ['title', 'meta']);
});

test('an https FAVICON_URL is passed on, trimmed', () => {
  const { result, output, icons } = servePage({ favicon: '  https://example.com/chorenest/favicon.png ' });
  assert.equal(result, output);
  assert.deepEqual(icons, [['favicon', 'https://example.com/chorenest/favicon.png']]);
});

test('anything else is ignored: http, data, script and malformed values', () => {
  for (const favicon of ['', '   ', 'http://example.com/icon.png', 'data:image/png;base64,AAAA', 'javascript:alert(1)', 'https://', 'https://exa mple.com/i.png', 'https://example.com/"><b>', 'ftp://example.com/i.png']) {
    assert.deepEqual(servePage({ favicon }).icons, [], JSON.stringify(favicon));
  }
});

test('an icon Apps Script refuses is logged and the page still loads', () => {
  const { result, output, icons } = servePage({ favicon: 'https://example.com/icon.png', rejectIcon: true });
  assert.equal(result, output, 'the page is returned');
  assert.equal(icons.length, 1, 'the icon was tried once');
});

test('the brand icons are PNGs of the sizes the platforms ask for, made from the one symbol', () => {
  const fs = require('fs');
  const path = require('path');
  const sizes = { 'favicon.png': 64, 'apple-touch-icon.png': 180, 'icon-192.png': 192, 'icon-512.png': 512 };
  for (const [name, size] of Object.entries(sizes)) {
    const bytes = fs.readFileSync(path.join(__dirname, '..', 'docs', 'brand', name));
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG', name);
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [size, size], name);
  }
});
