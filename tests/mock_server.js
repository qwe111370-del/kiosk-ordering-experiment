'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const script = new vm.Script(fs.readFileSync(path.join(root, 'apps_script/Code.gs'), 'utf8'), {filename:'Code.gs'});

class Sheet {
  rows = [];
  frozen = 0;
  height = 1000;
  width = 26;
  getLastRow() { return this.rows.length; }
  getLastColumn() { return this.rows.reduce((max, row) => Math.max(max, row.length), 0); }
  getMaxRows() { return this.height; }
  getMaxColumns() { return this.width; }
  insertRowsAfter(n, count) { assert.equal(n, this.height); this.height += count; }
  insertColumnsAfter(n, count) { assert.equal(n, this.width); this.width += count; }
  setFrozenRows(n) { this.frozen = n; }
  appendRow(row) {
    if (this.rows.length === this.height) this.height++;
    this.getRange(this.rows.length + 1, 1, 1, row.length).setValues([row]);
  }
  getRange(row, col, h = 1, w = 1) {
    assert.ok(row > 0 && col > 0 && h > 0 && w > 0);
    assert.ok(row + h - 1 <= this.height && col + w - 1 <= this.width, '超過工作表範圍');
    const rows = this.rows;
    return {
      getValues() {
        return Array.from({length:h}, (_, i) =>
          Array.from({length:w}, (_, j) => rows[row - 1 + i]?.[col - 1 + j] ?? ''));
      },
      setValues(values) {
        assert.equal(values.length, h);
        values.forEach((cells, i) => {
          assert.equal(cells.length, w);
          const target = rows[row - 1 + i] ??= [];
          cells.forEach((cell, j) => { target[col - 1 + j] = cell; });
        });
      },
      setValue(value) { this.setValues([[value]]); }
    };
  }
}

function createBackend() {
  const sheets = new Map();
  const book = {
    getSheetByName: name => sheets.get(name) || null,
    insertSheet(name) {
      assert.ok(!sheets.has(name));
      const sheet = new Sheet();
      sheets.set(name, sheet);
      return sheet;
    }
  };
  let held = false, flushed = false, reading = false;
  const lock = {
    waitLock() { assert.ok(!held); held = true; flushed = false; },
    releaseLock() { assert.ok(held && flushed); held = false; }
  };
  const ctx = vm.createContext({
    SpreadsheetApp: {
      getActiveSpreadsheet() { assert.ok(held || reading); return book; },
      flush() { assert.ok(held); flushed = true; }
    },
    LockService: {getScriptLock: () => lock},
    ContentService: {
      MimeType: {JSON: 'application/json'},
      createTextOutput(content) {
        return {setMimeType(type) { assert.equal(type, 'application/json'); return this; }, getContent: () => content};
      }
    }
  });
  script.runInContext(ctx);
  function postRaw(contents) {
    const response = ctx.doPost({postData:{contents, type:'text/plain'}}).getContent();
    assert.ok(!held && flushed);
    return JSON.parse(response);
  }
  return {
    sheets, postRaw, post: body => postRaw(JSON.stringify(body)),
    setup: () => ctx.setupSheets(), get(parameter = {}) {
      reading = true;
      try { return JSON.parse(ctx.doGet({parameter}).getContent()); } finally { reading = false; }
    },
    setHosts(names) { ctx.setupSheets(); names.forEach(n => sheets.get('experimenters').appendRow([n])); },
    snapshot: () => Object.fromEntries(Array.from(sheets, ([name, sheet]) => [name, sheet.rows]))
  };
}

function createServer() {
  const backend = createBackend();
  // 真實姓名放在不進版控的 hosts.local.json，沒有這個檔就用代稱。
  const hostFile = path.join(__dirname, 'hosts.local.json');
  backend.setHosts(fs.existsSync(hostFile) ? JSON.parse(fs.readFileSync(hostFile, 'utf8')) : ['主持人甲', '主持人乙']);
  let fail = false;
  return http.createServer(async (req, res) => {
    function send(data, status = 200) {
      res.writeHead(status, {'Content-Type':'application/json;charset=utf-8'});
      res.end(JSON.stringify(data));
    }
    try {
      const url = new URL(req.url, 'http://127.0.0.1:8787');
      if (req.method === 'GET' && ['/', '/index.html', '/admin.html'].includes(url.pathname)) {
        const html = fs.readFileSync(path.join(root, url.pathname === '/admin.html' ? 'admin.html' : 'index.html'), 'utf8');
        res.writeHead(200, {'Content-Type':'text/html;charset=utf-8'});
        return res.end(html.replace(/const CLOUD_URL='[^']*'/, "const CLOUD_URL='/exec'"));
      }
      if (req.method === 'GET' && url.pathname === '/walkthrough.js') {
        res.writeHead(200, {'Content-Type':'text/javascript;charset=utf-8'});
        return res.end(fs.readFileSync(path.join(__dirname, 'walkthrough.js')));
      }
      if (req.method === 'GET' && /^\/assets\/[a-z]+\.webp$/.test(url.pathname)) {
        res.writeHead(200, {'Content-Type':'image/webp'});
        return res.end(fs.readFileSync(path.join(root, url.pathname)));
      }
      if (req.method === 'GET' && url.pathname === '/__sheets') return send(backend.snapshot());
      if (req.method === 'POST' && url.pathname === '/__fail') {
        fail = url.searchParams.get('on') === '1';
        return send({ok:true, fail});
      }
      if (url.pathname === '/exec') {
        if (req.method === 'GET') return send(backend.get(Object.fromEntries(url.searchParams)));
        if (req.method === 'POST') {
          if (fail) return send({ok:false, error:'offline'}, 500);
          let body = '';
          req.setEncoding('utf8');
          for await (const chunk of req) body += chunk;
          return send(backend.postRaw(body));
        }
      }
      send({ok:false, error:'not_found'}, 404);
    } catch (err) {
      send({ok:false, error:err.message}, 500);
    }
  });
}

module.exports = {createBackend, createServer};
if (require.main === module) {
  createServer().listen(8787, '127.0.0.1', () => console.log('http://127.0.0.1:8787'));
}
