'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createBackend} = require('./mock_server');

function assign(db, group = '', station = 'formal', token = randomUUID(), gender = '不願回答') {
  const result = db.post({action:'assign', station, token, group, gender});
  assert.equal(result.ok, true, result.error);
  return {...result, station, token};
}
function send(db, {station, token, id}, row = {}, actions = []) {
  return db.post({action:'submit', station, token, id, row, actions});
}
const click = ['假編號','Bb','電腦',1,0.123,'choose_burger','番茄片',0];

test('首次取號建表、凍結首列，重跑設定保留資料與總覽', () => {
  const db = createBackend();
  assign(db, 'Aa');
  assert.deepEqual(Object.keys(db.snapshot()).sort(), ['actions','data','experimenters','numbering','test_actions','test_data','test_numbering','後台總覽']);
  for (const sheet of db.sheets.values()) assert.equal(sheet.frozen, 1);
  const rows = db.snapshot()['後台總覽'];
  assert.deepEqual(rows.map(r => r[0]), ['組別','Aa','Ab','Ba','Bb','合計']);
  assert.match(rows[1][2], /numbering!G:G/);
  assert.equal(rows[5][1], '=SUM(B2:B5)');
  rows[1][1] = '保留';
  const before = JSON.stringify(db.snapshot());
  db.setup();
  assert.equal(JSON.stringify(db.snapshot()), before);
  assert.deepEqual(Object.keys(db.get()).sort(), ['msg','ok']);
});

test('主持人名單可讀取、必須在名單內，並寫入取號與作答資料', () => {
  const db = createBackend(), token = randomUUID();
  db.setHosts(['甲', '乙']);
  assert.deepEqual(db.get({action:'config'}), {ok:true, hosts:['甲','乙']});
  const body = {action:'assign', station:'formal', token, group:'Aa', gender:'女'};
  assert.equal(db.post({...body, host:'外人'}).error, 'invalid_host');
  assert.equal(db.post(body).error, 'invalid_host');
  const p = db.post({...body, host:'甲'});
  assert.equal(db.post({...body, host:'乙'}).id, p.id);
  assert.equal(db.snapshot().numbering[1][7], '乙');
  assert.ok(send(db, {station:'formal', token, id:p.id}, {實驗主持人:'偽造'}).ok);
  const [header, row] = db.snapshot().data;
  assert.equal(row[header.indexOf('實驗主持人')], '乙');
});

test('同一 token 重送取號回原組別與編號', () => {
  const db = createBackend();
  const p = assign(db, 'Ab');
  assert.deepEqual(assign(db, 'Ba', 'formal', p.token), p);
  assert.equal(db.snapshot().numbering.length, 2);
});

test('連續 40 次自動分配，每組 10 人', () => {
  const db = createBackend(), counts = {Aa:0, Ab:0, Ba:0, Bb:0};
  for (let i = 0; i < 40; i++) {
    const p = assign(db);
    assert.equal(p.id, p.condition + '-' + ++counts[p.condition]);
  }
  assert.deepEqual(counts, {Aa:10, Ab:10, Ba:10, Bb:10});
  assert.ok(db.snapshot().numbering.slice(1).every(r => r[4] === 'auto'));
});

test('不論報到順序，男女各 20 人時每組都是 5 男 5 女', () => {
  for (let run = 0; run < 50; run++) {
    const db = createBackend();
    const people = [...Array(20).fill('女'), ...Array(20).fill('男')];
    if (run) people.sort(() => Math.random() - 0.5);
    for (const g of people) assign(db, '', 'formal', randomUUID(), g);
    const count = {};
    for (const r of db.snapshot().numbering.slice(1)) count[r[1] + r[8]] = (count[r[1] + r[8]] || 0) + 1;
    assert.deepEqual(Object.values(count), Array(8).fill(5));
  }
});

test('性別人數不整除時，每組同性別與總人數最多差距合理', () => {
  for (let run = 0; run < 200; run++) {
    const db = createBackend();
    for (let i = 0; i < 40; i++) assign(db, '', 'formal', randomUUID(), ['女','男','其他'][Math.floor(Math.random() * 2.2)]);
    const rows = db.snapshot().numbering.slice(1), n = f => ['Aa','Ab','Ba','Bb'].map(g => rows.filter(r => r[1] === g && f(r)).length);
    const spread = a => Math.max(...a) - Math.min(...a);
    assert.ok(spread(n(r => r[8] === '女')) <= 1);
    assert.ok(spread(n(r => r[8] === '男')) <= 1);
    assert.ok(spread(n(() => true)) <= 3); // 混入其他性別時偶爾會差到 3，只有男女時差距為 0
  }
});

test('指定組別，過期的最大編號也不重用', () => {
  const db = createBackend();
  assert.equal(assign(db, 'Ba').id, 'Ba-1');
  const rows = db.snapshot().numbering;
  assert.equal(rows[1][4], 'manual');
  rows[1][5] = new Date(Date.now() - 61 * 60000);
  assert.equal(assign(db, 'Ba').id, 'Ba-2');
});

test('未完成滿 60 分鐘釋放名額，已完成和 59 分鐘內仍計入', () => {
  const db = createBackend();
  for (const g of ['Aa','Ab','Ba','Bb']) {
    const p = assign(db, g);
    if (g === 'Bb') assert.ok(send(db, p).ok);
    db.snapshot().numbering.at(-1)[5] = new Date(Date.now() - (g === 'Aa' || g === 'Bb' ? 60 : 59) * 60000);
  }
  assert.equal(assign(db).id, 'Aa-2');
});

test('重送僅覆寫 data，保留首次完成時間及操作，強制修正編號和組別', () => {
  const db = createBackend(), p = assign(db, 'Aa');
  const row = {受試者編號:'偽造', 介面組別:'Bb', 年齡:26};
  assert.ok(send(db, p, row, [click, click]).ok);
  const {numbering, data, actions} = db.snapshot();
  assert.ok(numbering[1][6]);
  const completed = numbering[1][6];
  assert.ok(send(db, p, {...row, 年齡:27, 訪談1:'好'}, [click]).ok);
  assert.equal(numbering[1][6], completed);
  assert.equal(data.length, 2);
  assert.deepEqual(data[0], ['受試者編號','received_at','介面組別','年齡','實驗主持人','訪談1']);
  assert.equal(data[1][0], p.id);
  assert.deepEqual(data[1].slice(2), ['Aa',27,'','好']);
  assert.equal(actions.length, 3);
  for (const a of actions.slice(1)) assert.deepEqual(a, [p.id,'Aa',...click.slice(2)]);
});

test('錯誤 token 或編號無法送出', () => {
  const db = createBackend(), p = assign(db), other = assign(db);
  for (const invalid of [{...p,token:other.token},{...p,id:'Aa-999'}]) {
    assert.deepEqual(send(db, invalid, {}, [click]), {ok:false,error:'unknown_id'});
  }
  assert.equal(db.snapshot().data.length, 1);
  assert.equal(db.snapshot().actions.length, 1);
  assert.equal(db.snapshot().numbering[1][6], '');
});

test('公式注入防護涵蓋欄名、作答與操作，保留數字並限制文字長度', () => {
  const db = createBackend(), p = assign(db);
  assert.equal(send(db, p, {'=1+2':'值'}).ok, false);
  assert.ok(send(db, p, {訪談1:'=1+2',訪談2:'@x',訪談3:'-x',訪談4:'字'.repeat(2001),分數:-1},
    [[...click.slice(0,6), '+x', 0], [...click.slice(0,6), '=' + 'x'.repeat(2000), 0]]).ok);
  const {data, actions} = db.snapshot();
  assert.deepEqual(data[1].slice(2,7), ["'=1+2","'@x","'-x",'字'.repeat(2000),-1]);
  assert.equal(actions[1][6], "'+x");
  assert.equal(actions[2][6], "'=" + 'x'.repeat(1998));
});

test('formal 與 test 即使 token 相同也分開編號和寫入', () => {
  const db = createBackend(), p = assign(db,'Bb'), t = assign(db,'Bb','test',p.token);
  assert.equal(p.id, 'Bb-1');
  assert.equal(t.id, 'TEST-Bb-1');
  assert.equal(send(db, {...p,station:'test'}).error, 'unknown_id');
  assert.ok(send(db, p, {}, [click]).ok);
  assert.ok(send(db, t, {}, [click]).ok);
  for (const name of ['numbering','data','actions']) {
    assert.deepEqual(db.snapshot()[name].slice(1).map(r => r[0]), [p.id]);
    assert.deepEqual(db.snapshot()['test_'+name].slice(1).map(r => r[0]), [t.id]);
  }
});

test('操作欄數錯誤或超過 3000 筆整批拒收，剛好 3000 筆可寫入', () => {
  const db = createBackend(), p = assign(db);
  assert.equal(send(db, p, {}, [[1]]).ok, false);
  assert.equal(send(db, p, {}, Array(3001).fill(click)).error, 'too_many_actions');
  assert.equal(db.snapshot().actions.length, 1);
  assert.equal(db.snapshot().data.length, 1);
  assert.equal(db.snapshot().numbering[1][6], '');
  assert.ok(send(db, p, {}, Array(3000).fill(click)).ok);
  assert.equal(db.snapshot().actions.length, 3001);
});

test('動態擴欄含固定欄最多 100 欄，超限不寫入操作', () => {
  const db = createBackend(), p = assign(db);
  const row = Object.fromEntries(Array.from({length:96}, (_,i) => ['欄'+i, i]));
  assert.ok(send(db, p, row).ok);
  assert.equal(db.snapshot().data[0].length, 100);
  assert.equal(send(db, p, {多一欄:1}, [click]).error, 'too_many_columns');
  assert.equal(db.snapshot().actions.length, 1);
});

test('無效 JSON、站別、組別、UUID 與動作都回傳錯誤', () => {
  const db = createBackend();
  assert.equal(db.postRaw('{').ok, false);
  for (const field of [{station:'other'},{group:'aa'},{token:'abc'},{action:'read'},{gender:'x'}]) {
    const result = db.post({action:'assign', station:'formal', group:'', gender:'女', token:randomUUID(), ...field});
    assert.equal(result.ok, false);
    assert.ok(result.error);
  }
});

test('後台回傳狀態與成績、不含 token，正式與測試分開，且不寫入', () => {
  const db = createBackend();
  const ask = (station, view) => db.post({action:'admin', station, view});
  assert.deepEqual(ask('formal'), {ok:true, people:[]});
  const p = assign(db, 'Aa', 'formal', randomUUID(), '女');
  assign(db, 'Ab'); assign(db, 'Ab');
  db.snapshot().numbering[2][5] = new Date(Date.now() - 61 * 60000);
  send(db, p, {正確完成任務數:4, 任務總秒數:88.5}, [click]);
  assign(db, 'Bb', 'test');
  const before = JSON.stringify(db.snapshot()), formal = ask('formal');
  assert.deepEqual(formal.people.map(x => [x.id, x.status]), [['Aa-1','done'],['Ab-1','expired'],['Ab-2','active']]);
  assert.deepEqual([formal.people[0].correct, formal.people[0].seconds, formal.people[0].gender], [4, 88.5, '女']);
  assert.deepEqual(ask('test').people.map(x => x.id), ['TEST-Bb-1']);
  assert.equal(ask('formal', 'data').rows.length, 2);
  assert.equal(ask('formal', 'actions').rows.length, 2);
  assert.ok(![formal, ask('formal','data'), ask('formal','actions')].some(r => JSON.stringify(r).includes(p.token)));
  assert.equal(JSON.stringify(db.snapshot()), before);
});
