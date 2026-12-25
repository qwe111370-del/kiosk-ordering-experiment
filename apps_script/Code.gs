// 綁定自助點餐實驗的 Google 試算表。所有寫入都在同一把指令碼鎖內完成。
const GROUPS = ['Aa', 'Ab', 'Ba', 'Bb'];
const NUMBER_HEADER = ['id', 'group', 'seq', 'token', 'mode', 'assigned_at', 'completed_at', 'host', 'gender'];
const GENDERS = ['女', '男', '其他', '不願回答'];
const ACTION_HEADER = ['受試者編號', '介面組別', '裝置', '任務', '任務內秒數', '操作', '數值', '自動判定偏離'];
const MAX_FIELDS = 100, MAX_ACTIONS = 3000, MAX_TEXT = 2000;

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// 只提供主持人名單給網頁選單，不提供任何作答資料。
function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'config') {
    try { return out({ok: true, hosts: getHosts(SpreadsheetApp.getActiveSpreadsheet())}); }
    catch (err) { return out({ok: false, error: String(err.message || err)}); }
  }
  return out({ok: true, msg: '自助點餐實驗服務運作中'});
}

// 主持人名單：experimenters 工作表，A2 起每列一位，增減人員直接改試算表。
function getHosts(ss) {
  const sheet = ss.getSheetByName('experimenters'), n = sheet ? sheet.getLastRow() - 1 : 0;
  return n > 0 ? sheet.getRange(2, 1, n, 1).getValues().map(r => String(r[0]).trim()).filter(String) : [];
}

function withLock(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return work();
  } finally {
    try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
  }
}

function doPost(e) {
  try {
    return out(withLock(() => {
      const body = JSON.parse(e.postData.contents);
      if (!body || !['formal', 'test'].includes(body.station)) throw Error('invalid_station');
      if (!['assign', 'submit', 'admin'].includes(body.action)) throw Error('invalid_action');
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const prefix = body.station === 'test' ? 'test_' : '';
      if (body.action === 'admin') return admin(ss, prefix, body);
      if (body.action === 'assign') {
        if (typeof body.token !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.token)) throw Error('invalid_token');
        if (body.group !== '' && !GROUPS.includes(body.group)) throw Error('invalid_group');
        if (!GENDERS.includes(body.gender)) throw Error('invalid_gender');
        setupSheetsLocked(ss);
        const hosts = getHosts(ss);
        if (hosts.length && !hosts.includes(body.host)) throw Error('invalid_host');
        return assign(ss.getSheetByName(prefix + 'numbering'), body);
      }
      return submit(ss, prefix, body);
    }));
  } catch (err) {
    return out({ok: false, error: String(err.message || err)});
  }
}

function ensureSheet(ss, name, header) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(header);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// 編輯器手動執行時自行取得鎖，取號時沿用 doPost 的鎖。
function setupSheets() {
  withLock(() => setupSheetsLocked(SpreadsheetApp.getActiveSpreadsheet()));
}

function setupSheetsLocked(ss) {
  for (const prefix of ['', 'test_']) {
    ensureSheet(ss, prefix + 'numbering', NUMBER_HEADER);
    ensureSheet(ss, prefix + 'data', ['受試者編號', 'received_at']);
    ensureSheet(ss, prefix + 'actions', ACTION_HEADER);
  }
  ensureSheet(ss, 'experimenters', ['實驗主持人（每列一位，從 A2 開始）']);
  if (ss.getSheetByName('後台總覽')) return;
  const overview = ensureSheet(ss, '後台總覽', ['組別', '已分配', '已完成', '未完成', '最後編號', '女（已完成）', '男（已完成）']);
  const rows = GROUPS.map((group, i) => {
    const n = i + 2;
    return [group, '=COUNTIF(numbering!B:B,A' + n + ')',
      '=COUNTIFS(numbering!B:B,A' + n + ',numbering!G:G,"<>")',
      '=B' + n + '-C' + n,
      '=IF(B' + n + '=0,"",A' + n + '&"-"&MAXIFS(numbering!C:C,numbering!B:B,A' + n + '))',
      ...['女', '男'].map(g => '=COUNTIFS(numbering!B:B,A' + n + ',numbering!G:G,"<>",numbering!I:I,"' + g + '")')];
  });
  rows.push(['合計', '=SUM(B2:B5)', '=SUM(C2:C5)', '=SUM(D2:D5)', '', '=SUM(F2:F5)', '=SUM(G2:G5)']);
  overview.getRange(2, 1, rows.length, 7).setValues(rows);
}

function assignments(sheet) {
  const n = sheet.getLastRow() - 1;
  return n > 0 ? sheet.getRange(2, 1, n, NUMBER_HEADER.length).getValues() : [];
}

// 分組：女、男各自在四組間平均分配，同數時取總人數最少的組，再同數就隨機抽。
// 其他性別選項只看總人數。人數＝已完成＋60 分鐘內已分配但未完成。
function assign(sheet, body) {
  const now = new Date(), cutoff = now.getTime() - 60 * 60000;
  const counts = {Aa:0, Ab:0, Ba:0, Bb:0}, maxima = {...counts}, sameGender = {...counts};
  const host = clean(body.host);
  for (const [i, [id, group, seq, token, , assigned, completed, oldHost, gender]] of assignments(sheet).entries()) {
    if (token === body.token) {
      if (!completed && (oldHost !== host || gender !== body.gender)) sheet.getRange(i + 2, 8, 1, 2).setValues([[host, body.gender]]);
      return {ok: true, id, condition: group};
    }
    // 逾時只釋放分組名額，歷來的流水號一律保留。
    maxima[group] = Math.max(maxima[group], Number(seq));
    if (completed || new Date(assigned).getTime() > cutoff) {
      counts[group]++;
      if (gender === body.gender) sameGender[group]++;
    }
  }
  const least = (groups, n) => groups.filter(g => n[g] === Math.min(...groups.map(x => n[x])));
  const choices = least(['女', '男'].includes(body.gender) ? least(GROUPS, sameGender) : GROUPS, counts);
  const condition = body.group || choices[Math.floor(Math.random() * choices.length)];
  const seq = maxima[condition] + 1;
  const id = (body.station === 'test' ? 'TEST-' : '') + condition + '-' + seq;
  sheet.appendRow([id, condition, seq, body.token, body.group ? 'manual' : 'auto', now, '', host, body.gender]);
  return {ok: true, id, condition};
}

function allValues(sheet) {
  return sheet && sheet.getLastRow() ? sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues() : [];
}

// 後台查詢，只讀不寫，不需密碼（研究者決定）。不回傳 token，以免有人拿去覆寫作答。
function admin(ss, prefix, body) {
  const data = allValues(ss.getSheetByName(prefix + 'data'));
  if (body.view === 'data') return {ok: true, rows: data};
  if (body.view === 'actions') return {ok: true, rows: allValues(ss.getSheetByName(prefix + 'actions'))};
  const header = data[0] || [], results = {};
  const pick = (row, name) => header.includes(name) ? row[header.indexOf(name)] : '';
  for (const row of data.slice(1)) results[row[0]] = {correct: pick(row, '正確完成任務數'), seconds: pick(row, '任務總秒數')};
  const numbering = ss.getSheetByName(prefix + 'numbering'), cutoff = Date.now() - 60 * 60000;
  const people = (numbering ? assignments(numbering) : []).map(([id, group, , , mode, assigned, completed, host, gender]) => ({
    id, group, mode, assigned, completed, host, gender, ...results[id],
    status: completed ? 'done' : new Date(assigned).getTime() > cutoff ? 'active' : 'expired'
  }));
  return {ok: true, people};
}

function findId(sheet, id) {
  const n = sheet.getLastRow() - 1;
  if (n < 1) return 0;
  const index = sheet.getRange(2, 1, n, 1).getValues().findIndex(row => row[0] === id);
  return index < 0 ? 0 : index + 2;
}

function submit(ss, prefix, body) {
  const {id, token, row, actions} = body;
  const numbering = ensureSheet(ss, prefix + 'numbering', NUMBER_HEADER);
  const list = assignments(numbering);
  const index = list.findIndex(r => r[0] === id && r[3] === token);
  if (index < 0) throw Error('unknown_id');
  const group = list[index][1];
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('invalid_row');
  if (!Array.isArray(actions)) throw Error('invalid_actions');
  if (actions.length > MAX_ACTIONS) throw Error('too_many_actions');
  if (actions.some(a => !Array.isArray(a) || a.length !== ACTION_HEADER.length)) throw Error('invalid_actions');

  const data = ensureSheet(ss, prefix + 'data', ['受試者編號', 'received_at']);
  const logs = ensureSheet(ss, prefix + 'actions', ACTION_HEADER);
  const header = data.getRange(1, 1, 1, data.getLastColumn()).getValues()[0].map(String);
  const previous = header.length;
  const record = {...row, '受試者編號': id, '介面組別': group, '實驗主持人': list[index][7], received_at: new Date()};
  for (const key of Object.keys(record)) {
    if (!key || key.length > MAX_TEXT || /^[=+@'-]/.test(key)) throw Error('invalid_column');
    if (!header.includes(key)) header.push(key);
    if (header.length > MAX_FIELDS) throw Error('too_many_columns');
  }

  // 分段補寫，若先前在寫入途中中斷，重送時不重複追加操作紀錄。
  if (actions.length && !findId(logs, id)) {
    const values = actions.map(a => [id, group, ...a.slice(2).map(clean)]);
    const last = logs.getLastRow(), capacity = logs.getMaxRows();
    if (last + values.length > capacity) logs.insertRowsAfter(capacity, last + values.length - capacity);
    logs.getRange(last + 1, 1, values.length, ACTION_HEADER.length).setValues(values);
  }
  if (header.length > previous) {
    const capacity = data.getMaxColumns();
    if (header.length > capacity) data.insertColumnsAfter(capacity, header.length - capacity);
    data.getRange(1, 1, 1, header.length).setValues([header]);
  }
  const target = findId(data, id) || data.getLastRow() + 1;
  if (target > data.getMaxRows()) data.insertRowsAfter(target - 1, 1);
  const values = header.map(k => Object.prototype.hasOwnProperty.call(record, k) ? clean(record[k]) : '');
  data.getRange(target, 1, 1, header.length).setValues([values]);
  if (!list[index][6]) numbering.getRange(index + 2, 7).setValue(new Date());
  return {ok: true, id};
}

// 避免公式注入，保留日期、數字及布林值。
function clean(v) {
  if (v === undefined || v === null) return '';
  if (v instanceof Date || typeof v === 'number' || typeof v === 'boolean') return v;
  let s = String(v).slice(0, MAX_TEXT);
  if (/^[=+\-@]/.test(s) && isNaN(Number(s))) s = "'" + s.slice(0, MAX_TEXT - 1);
  return s;
}
