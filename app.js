(() => {
  'use strict';
  const C = window.Core;
  const HOME_AREA_CODE = '03'; // 市外局番のない電話番号にかけるときに付ける
  const base = window.APP_CONFIG || {};
  const DEMO = !!base.demo;

  // ------------------------------------------------------------ 基本部品
  const $ = (s) => document.querySelector(s);
  const PRE = DEMO ? 'mochidemo.' : 'mochi.'; // 受注表などと同じサイトに置いても混ざらないように
  const store = {
    get(k, d) { try { const v = localStorage.getItem(PRE + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(PRE + k, JSON.stringify(v)); } catch (e) { /* 保存できなくても動作は続ける */ } }
  };
  const pad = (n) => String(n).padStart(2, '0');
  const dstr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => dstr(new Date());
  const ymd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = ymd(s); d.setDate(d.getDate() + n); return dstr(d); };
  const WD = '日月火水木金土';
  const fmtDate = (s) => { const d = ymd(s); return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`; };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const full = (it) => it.n + (it.n2 ? ' ' + it.n2 : '');
  const clone = (r) => Object.assign({}, r, { items: r.items.map((i) => Object.assign({}, i)) });

  // ------------------------------------------------------------ 状態
  const cfg = Object.assign({ apiUrl: '', key: '', user: '' }, store.get('cfg', {}));
  if (!cfg.apiUrl) cfg.apiUrl = base.apiUrl || '';
  let rows = DEMO ? window.DEMO_ROWS() : store.get('rows', []);
  let queue = DEMO ? [] : store.get('queue', []); // まだサーバーに送れていない操作
  let rev = store.get('rev', '');
  let backupAt = store.get('backup', '');
  const ui = Object.assign({ open: true, void: false, zero: false, kind: '' }, store.get('ui', {}), { tab: 'cust' }); // 起動したときは、いつも「お客様」から
  const saveUi = () => store.set('ui', ui);
  let viewDate = today(), picked = false; // 'all' は全日
  let expanded = '', query = '';
  let status = 'idle', lastSync = 0, lastFull = 0;
  const persist = () => { if (DEMO) return; store.set('rows', rows); store.set('queue', queue); store.set('rev', rev); store.set('backup', backupAt); };

  // 今日の注文がないときは、次に注文のある日を開く（人が日付を選んだ後は動かさない）
  function autoDate() {
    if (picked) return;
    const ds = rows.filter((r) => !r.void).map((r) => r.date).sort(), t = today();
    viewDate = ds.includes(t) ? t : ds.find((d) => d > t) || t;
  }

  // ------------------------------------------------------------ 通信
  async function api(body) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 60000);
    try { // ヘッダーを付けずに送る（Apps Script はプリフライトを受け付けないため）
      const res = await fetch(cfg.apiUrl, { method: 'POST', body: JSON.stringify(Object.assign({ key: cfg.key }, body)), signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally { clearTimeout(timer); }
  }
  function overlay(list, ops) { // 未送信の操作を一覧の上に重ねる
    if (!ops.length) return list;
    const out = list.map(clone), idx = new Map(out.map((r) => [r.id, r]));
    for (const op of ops) {
      if (op.t === 'create') { if (!idx.has(op.row.id)) { const r = clone(op.row); idx.set(r.id, r); out.push(r); } }
      else if (idx.has(op.id)) C.applyChanges(idx.get(op.id), op.changes);
    }
    return out;
  }
  function queueOps(ops) {
    ops.forEach((o) => { o.user = cfg.user; });
    rows = overlay(rows, ops);
    if (!DEMO) queue.push(...ops);
    persist(); render(); sync();
  }
  let syncing = false, again = false, asked = false;
  async function sync(manual) {
    if (DEMO) { status = 'ok'; lastSync = Date.now(); setStatus(); return; }
    if (!cfg.apiUrl || !cfg.key || !cfg.user) { if (manual || !asked) openCfg(); asked = true; return; }
    if (syncing) { again = true; return; }
    syncing = true; status = 'sync'; setStatus();
    const sent = queue.slice(0, 150);
    const fullRead = manual || Date.now() - lastFull > 300000; // 5分に1回は、変更の有無にかかわらず全部読み直す
    let more = false;
    try {
      const res = await api({ ops: sent, rev: fullRead ? '' : rev });
      if (!res.ok) {
        if (res.error === 'auth') { status = 'off'; toast('合言葉が違います'); openCfg(); return; }
        throw new Error(res.message || res.error);
      }
      queue = queue.slice(sent.length);
      if ((res.results || []).some((r) => !r.ok)) toast('台帳にない注文への操作がありました。一覧を確認してください');
      if (res.rows) { rows = overlay(res.rows, queue); lastFull = Date.now(); }
      rev = res.rev; backupAt = res.backup || ''; lastSync = Date.now(); status = 'ok';
      persist();
      more = again || queue.length > 0;
    } catch (e) {
      status = 'off';
      if (manual) toast('サーバーにつながりません。電波と、設定のURL（…/exec）を確認してください');
    } finally {
      syncing = false; again = false;
      autoDate(); render();
      if (more) sync();
    }
  }
  function setStatus() {
    const b = $('#syncBtn'), n = queue.length;
    b.classList.toggle('off', status === 'off');
    const d = new Date(lastSync);
    b.textContent = DEMO ? '見本' : status === 'sync' ? (n ? `送信中…${n}` : '同期中…') : status === 'off' ? `⚠ オフライン${n ? `（未送信${n}）` : ''}` : status === 'ok' ? `● ${pad(d.getHours())}:${pad(d.getMinutes())} 同期済` : '同期';
  }

  // ------------------------------------------------------------ 表示
  const inDate = (r) => viewDate === 'all' || r.date === viewDate;
  const inKind = (r) => !ui.kind || r.kind === ui.kind;
  const dateTitle = () => (viewDate === 'all' ? '全日' : fmtDate(viewDate));

  // 画面を作り直しても、見ていたカードの位置がずれないようにする
  function keepPlace(fn) {
    const top = $('#head').offsetHeight;
    let id = '', y = 0;
    for (const el of document.querySelectorAll('#cList .card, #gList .card')) {
      const b = el.getBoundingClientRect();
      if (b.height && b.bottom > top) { id = el.dataset.id; y = b.top; break; }
    }
    fn();
    if (!id || window.scrollY < 10) return;
    const el = [...document.querySelectorAll('#cList .card, #gList .card')].find((e) => e.dataset.id === id);
    if (el) window.scrollBy(0, el.getBoundingClientRect().top - y);
  }
  let touching = false, dirty = false;
  function render() { // 指が触れている間に並びが動くと押し間違えるので、離れてから描く
    setStatus();
    if (touching) { dirty = true; return; }
    keepPlace(draw);
  }
  function draw() {
    document.body.className = ui.tab;
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
    const day = rows.filter(inDate), live = day.filter((r) => !r.void);
    const cnt = (k) => live.filter((r) => (!k || r.kind === k) && C.isOpen(r)).length;
    $('#kinds').innerHTML = ['', ...C.KINDS].map((k) => `<button type="button" data-kind="${k}" class="${ui.kind === k ? 'on' : ''}" aria-pressed="${ui.kind === k}">${k || '全部'}<b><small>残</small> ${cnt(k)}<small>件</small></b></button>`).join('');
    const sun = viewDate !== 'all' && ymd(viewDate).getDay() === 0;
    $('#dateLabel').innerHTML = `${sun ? '<span class="hol">' : '<span>'}${esc(dateTitle())}</span>`;
    $('#todayBtn').classList.toggle('on', viewDate === today());
    $('#dateInput').value = viewDate === 'all' ? '' : viewDate;
    $('#allBtn').classList.toggle('on', viewDate === 'all');
    const old = rows.filter((r) => r.date < today() && C.isOpen(r));
    $('#past').hidden = !old.length || viewDate === 'all' || old.every(inDate);
    $('#past').textContent = `⚠ 昨日までの未完了が ${old.length}件 あります`;
    $('#warn').hidden = DEMO || status !== 'ok' || !backupAt || Date.now() - new Date(backupAt.replace(' ', 'T')) < 3 * 86400000;
    $('#warn').textContent = 'バックアップが3日以上とれていません。Apps Script の initialize を実行してください';
    drawGoods(live.filter(inKind));
    drawCust(day.filter(inKind));
  }
  function drawGoods(list) {
    const all = C.totals(list), left = all.filter((t) => t.left), show = ui.zero ? all : left;
    $('#fltZero').checked = ui.zero;
    $('#gSummary').textContent = `${dateTitle()}・${ui.kind || '全部'}：渡し終わっていない商品 ${left.length}種類・合計 ${left.reduce((s, t) => s + t.left, 0)}個`;
    $('#gList').innerHTML = show.map((t) => {
      const by = ui.kind ? '' : C.KINDS.map((k) => `<span>${k} <b>${t.by[k]}</b></span>`).join('');
      const prep = t.prep ? `<span>うち準備済 <b>${t.prep}</b></span>` : '';
      const wait = expanded === t.key && t.left ? `<div class="wait">${t.wait.map(({ r, q }) => `<button type="button" data-open="${esc(r.id)}" class="${r.prep ? 'p' : ''}"><span>${esc(r.name)}</span>${viewDate === 'all' ? `<span>${fmtDate(r.date)}</span>` : ''}<span class="k k${r.kind}">${r.kind}</span><b>×${q}</b></button>`).join('')}</div>` : '';
      return `<article class="card pc${t.left ? '' : ' zero'}" data-id="g:${esc(t.key)}"><button type="button" data-exp="${esc(t.key)}" aria-expanded="${!!wait}">
        <span class="pn">${esc(t.n)}${t.n2 ? `<small>${esc(t.n2)}</small>` : ''}</span><span class="pl"><b>${t.left}</b><small>全${t.all}のうち</small></span>
        ${by || prep ? `<span class="pk">${by}${prep}</span>` : ''}</button>${wait}</article>`;
    }).join('') || `<p class="empty">${all.length ? '全部渡し終わりました' : 'この日の注文はありません'}</p>`;
  }
  const hay = (r) => C.kanaKey(r.kana) + '\n' + C.kanaKey(r.name) + '\n' + r.code + '\n' + String(r.phone).replace(/\D/g, '');
  function drawCust(list) {
    $('#fltOpen').checked = ui.open; $('#fltVoid').checked = ui.void;
    const live = list.filter((r) => !r.void), open = live.filter(C.isOpen);
    $('#cSummary').textContent = `全${live.length}件／ 完了${live.length - open.length}・残り${open.length}`;
    const q = C.kanaKey(query).replace(/(\d)-(?=\d)/g, '$1');
    const show = (q ? list.filter((r) => hay(r).includes(q)) : list.filter((r) => (ui.void || !r.void) && (!ui.open || r.void || !r.done))).sort(C.byKana);
    let html = '', g = '';
    const has = new Set();
    for (const r of show) {
      const y = C.gyoOf(r.kana);
      if (y !== g) { g = y; has.add(y); html += `<div class="dayhead gyoh" data-gyo="${y}">${y === '他' ? 'フリガナなし・その他' : y + '行'}</div>`; }
      html += cardHtml(r);
    }
    $('#cList').innerHTML = html || `<p class="empty">${q ? '見つかりません（日付・区分の絞り込みも確認してください）' : live.length ? '全員 完了しました' : 'この日の注文はありません'}</p>`;
    $('#gyo').innerHTML = C.GYOS.map((y) => `<button type="button" data-g="${y}"${has.has(y) ? '' : ' disabled'}>${y}</button>`).join('');
  }
  function cardHtml(r) {
    const place = [viewDate === 'all' ? `<b>${fmtDate(r.date)}</b>` : '', esc(r.area), r.time ? `<span class="time">${esc(r.time)}</span>` : ''].filter(Boolean).join(' ・ ');
    const on = (c) => (c ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"');
    return `<article class="card${r.void ? ' void' : r.done ? ' done' : r.prep ? ' prep' : ''}" data-id="${esc(r.id)}">
      <div class="top"><span class="place">${place}</span><span class="k k${r.kind}">${r.kind}</span></div>
      <div class="nameline"><span class="name">${esc(r.name)}</span><span class="kn">${esc(r.kana)}</span></div>
      <div class="goods">${r.items.map((i) => `<div class="${i.h && !r.done ? 'h' : ''}"><span>${esc(i.n)}${i.n2 ? ` <small>${esc(i.n2)}</small>` : ''}</span><b>×${i.q}</b></div>`).join('')}</div>
      ${r.note ? `<div class="note">${esc(r.note)}</div>` : ''}
      ${r.void ? `<div class="note">取消：${esc(r.reason)}</div>` : `<div class="act"><button type="button" data-act="prep"${on(r.prep || r.done)}>商品</button><button type="button" data-act="paid"${on(r.paid)}>入金</button><button type="button" data-act="done"${on(r.done)}>完了</button></div>`}
    </article>`;
  }

  // ------------------------------------------------------------ 操作
  const find = (id) => rows.find((r) => r.id === id);
  const change = (id, changes) => queueOps([{ t: 'update', id, changes }]);
  // 入金は、確認してから変える
  let askFn = null;
  function askPaid(r, to, fn) {
    $('#askTitle').textContent = to ? '入金済みにしますか？' : '未入金に戻しますか？';
    $('#askText').innerHTML = `<b>${esc(r.name)} 様</b>（${r.kind}・${fmtDate(r.date)}）<br>${r.items.map((i) => `${esc(full(i))} ×${i.q}`).join('<br>')}`;
    $('#askYes').textContent = to ? '入金済みにする' : '未入金に戻す';
    $('#askYes').classList.toggle('back', !to);
    askFn = fn;
    $('#askDlg').showModal();
  }
  $('#askYes').addEventListener('click', () => { const f = askFn; askFn = null; $('#askDlg').close(); if (f) f(); });
  let lastDone = 0;
  function act(id, a) {
    const r = find(id);
    if (!r || r.void) return;
    if (a === 'paid') askPaid(r, !r.paid, () => { change(id, { paid: !r.paid }); if ($('#detDlg').open) drawDet(); });
    else if (a === 'prep') { if (r.done) toast('先に「完了」を外してください'); else change(id, { prep: !r.prep }); }
    else if (a === 'done') {
      lastDone = Date.now();
      const was = r.done;
      change(id, { done: !was });
      toast(was ? `${r.name}様を未完了に戻しました` : `${r.name}様を完了にしました${r.paid ? '' : '（入金はまだです）'}`, () => change(id, { done: was }));
    }
  }
  $('#cList').addEventListener('click', (e) => {
    const card = e.target.closest('.card');
    if (!card || Date.now() - lastDone < 700) return; // 完了で一覧が詰まった直後の2度押しが、次のお客様に当たらないように
    const b = e.target.closest('[data-act]');
    if (b) act(card.dataset.id, b.dataset.act); else openDet(card.dataset.id);
  });
  $('#gList').addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]'), x = e.target.closest('[data-exp]');
    if (o) openDet(o.dataset.open);
    else if (x) { expanded = expanded === x.dataset.exp ? '' : x.dataset.exp; render(); }
  });

  // ------------------------------------------------------------ お客様の詳細
  let detId = '';
  function drawDet() {
    const r = find(detId);
    if (!r) { $('#detDlg').close(); return; }
    const tel = String(r.phone || '').replace(/\D/g, '');
    $('#det').innerHTML = `<h2>${esc(r.name)} 様 <span class="k k${r.kind}">${r.kind}</span></h2>
      <p class="sub">${[r.kana, fmtDate(r.date), r.time, r.area, r.code && 'コード ' + r.code].filter(Boolean).map(esc).join(' ・ ')}</p>
      ${r.note ? `<p>${esc(r.note)}</p>` : ''}
      ${tel ? `<a class="tel" href="tel:${tel.startsWith('0') ? tel : HOME_AREA_CODE + tel}">📞 ${esc(r.phone)}</a>` : ''}
      ${r.void ? `<p>取消：${esc(r.reason)}</p>` : `<p class="hint">一部だけ渡したときは、渡した商品を押してください。全部渡すと完了になります。</p>
      ${r.items.map((i, n) => { const h = r.done || i.h; return `<button type="button" class="ih${h ? ' on' : ''}" data-hand="${n}" aria-pressed="${!!h}"><span class="in">${esc(i.n)}<small>${esc(i.n2)}</small></span><b>×${i.q}</b><i>${h ? '渡した' : 'まだ'}</i></button>`; }).join('')}
      <div class="card" style="border:0;padding:0;background:none"><div class="act"><button type="button" data-act="prep" class="${r.prep || r.done ? 'on' : ''}">商品</button><button type="button" data-act="paid" class="${r.paid ? 'on' : ''}">入金</button><button type="button" data-act="done" class="${r.done ? 'on' : ''}">完了</button></div></div>`}
      <div class="vbox">${r.void ? '<button type="button" class="small" data-d="restore">取消を戻す</button>' : '<div class="row"><select id="reason"><option>お客様都合</option><option>重複入力</option><option>内容の誤り</option></select><button type="button" class="danger" data-d="void">取消にする</button></div>'}</div>
      ${r.updatedBy ? `<p class="hint">最終更新：${esc(r.updatedAt)}　${esc(r.updatedBy)}</p>` : ''}
      <div class="actions"><button type="button" data-close>閉じる</button><button type="button" data-d="edit">内容を直す</button></div>`;
  }
  function openDet(id) { detId = id; drawDet(); if (!$('#detDlg').open) $('#detDlg').showModal(); }
  $('#det').addEventListener('click', (e) => {
    const r = find(detId), b = e.target.closest('button');
    if (!b || !r) return;
    if (b.dataset.act) { act(detId, b.dataset.act); drawDet(); }
    else if (b.dataset.hand) {
      const hand = {}, n = Number(b.dataset.hand);
      r.items.forEach((i, x) => { hand[C.itemKey(i)] = x === n ? !(r.done || i.h) : !!(r.done || i.h); });
      change(detId, { hand }); drawDet();
    } else if (b.dataset.d === 'edit') { $('#detDlg').close(); openForm(r); }
    else if (b.dataset.d === 'restore') { change(detId, { void: false, reason: '' }); $('#detDlg').close(); }
    else if (b.dataset.d === 'void') {
      const id = detId;
      change(id, { void: true, reason: $('#reason').value }); $('#detDlg').close();
      toast(`${r.name}様を取消にしました`, () => change(id, { void: false, reason: '' }));
    }
  });

  // ------------------------------------------------------------ 追加・修正
  let editing = null, fItems = [];
  const products = () => C.totals(rows);
  $('#fKinds').innerHTML = C.KINDS.map((k) => `<label><input type="radio" name="fKind" value="${k}"><span>${k}</span></label>`).join('');
  function drawItems() {
    const ps = products();
    $('#fItems').innerHTML = fItems.map((it, i) => {
      const key = C.itemKey(it), known = it.n && ps.some((p) => p.key === key);
      return `<div class="fi" data-i="${i}"><select aria-label="商品"><option value="">商品を選ぶ</option>${ps.map((p) => `<option value="${esc(p.key)}"${known && p.key === key ? ' selected' : ''}>${esc(full(p))}</option>`).join('')}<option value="*"${it.oth || (it.n && !known) ? ' selected' : ''}>その他（手入力）</option></select>
        ${it.oth || (it.n && !known) ? `<input class="oth" placeholder="商品名" value="${esc(it.n)}">` : ''}
        <button type="button" class="del" data-x="del">この商品を消す</button><button type="button" data-x="-1" aria-label="減らす">−</button><input class="qty" inputmode="numeric" aria-label="個数" value="${it.q}"><button type="button" data-x="1" aria-label="増やす">＋</button></div>`;
    }).join('');
  }
  $('#fItems').addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]'); if (!b) return;
    const i = Number(b.closest('.fi').dataset.i);
    if (b.dataset.x === 'del') fItems.splice(i, 1); else fItems[i].q = Math.max(1, (Number(fItems[i].q) || 0) + Number(b.dataset.x));
    drawItems();
  });
  $('#fItems').addEventListener('change', (e) => {
    const it = fItems[Number(e.target.closest('.fi').dataset.i)];
    if (e.target.matches('select')) {
      const p = products().find((x) => x.key === e.target.value);
      it.n = p ? p.n : ''; it.n2 = p ? p.n2 : ''; it.oth = e.target.value === '*';
      drawItems();
    } else if (e.target.matches('.oth')) { it.n = e.target.value.trim(); it.n2 = ''; it.oth = true; }
    else it.q = Number(C.norm(e.target.value));
  });
  $('#fAdd').addEventListener('click', () => { fItems.push({ n: '', n2: '', q: 1 }); drawItems(); });
  function openForm(r) {
    editing = r;
    $('#formTitle').textContent = r ? '内容を直す' : '注文を追加';
    document.querySelector(`input[name=fKind][value="${r ? r.kind : ui.kind || '店頭'}"]`).checked = true;
    $('#fDate').value = r ? r.date : viewDate === 'all' ? today() : viewDate;
    for (const [id, k] of [['#fName', 'name'], ['#fKana', 'kana'], ['#fPhone', 'phone'], ['#fTime', 'time'], ['#fArea', 'area'], ['#fNote', 'note']]) $(id).value = r ? r[k] || '' : '';
    $('#fPaid').checked = !!(r && r.paid);
    fItems = r ? r.items.map(({ n, n2, q }) => ({ n, n2, q })) : [{ n: '', n2: '', q: 1 }];
    drawItems();
    $('#formDlg').showModal();
  }
  $('#form').addEventListener('submit', (e) => {
    e.preventDefault();
    const items = [];
    for (const it of fItems) {
      if (!it.n) continue;
      if (!(it.q > 0)) { toast(`「${it.n}」の個数を確かめてください`); return; }
      const s = items.find((x) => C.itemKey(x) === C.itemKey(it));
      if (s) s.q += it.q; else items.push({ n: it.n, n2: it.n2 || '', q: it.q });
    }
    if (!items.length) { toast('商品を選んでください'); return; }
    const v = { kind: document.querySelector('input[name=fKind]:checked').value, date: $('#fDate').value, name: $('#fName').value.trim(), kana: C.toKata(C.norm($('#fKana').value)),
      phone: $('#fPhone').value.trim(), time: $('#fTime').value.trim(), area: $('#fArea').value.trim(), note: $('#fNote').value.trim(), paid: $('#fPaid').checked };
    let msg = '保存しました';
    if (editing) {
      const cur = find(editing.id) || editing, ch = {};
      for (const k in v) if (v[k] !== (editing[k] === undefined ? (k === 'paid' ? false : '') : editing[k])) ch[k] = v[k];
      if (JSON.stringify(items) !== JSON.stringify(editing.items.map(({ n, n2, q }) => ({ n, n2: n2 || '', q })))) {
        ch.items = items;
        if (cur.done) { ch.done = false; msg = '商品が変わったので、未完了に戻しました'; }
      }
      const save = () => { if (Object.keys(ch).length) queueOps([{ t: 'update', id: cur.id, changes: ch }]); $('#formDlg').close(); toast(msg); };
      if (ch.paid !== undefined) askPaid(Object.assign({}, cur, v, { items }), ch.paid, save); else save();
      return;
    } else {
      queueOps([{ t: 'create', row: Object.assign({ id: 'app_' + uid(), code: '', items: items.map((i) => Object.assign({ h: 0 }, i)), prep: false, done: false, void: false, reason: '', src: '' }, v) }]);
    }
    $('#formDlg').close();
    toast(msg);
  });

  // ------------------------------------------------------------ 取り込み
  let tables = [], plan = [];
  $('#impOpen').addEventListener('click', () => {
    $('#impFile').value = ''; tables = []; plan = [];
    $('#impKind').value = ''; $('#impKindBox').hidden = true;
    drawPlan([]);
    $('#cfgDlg').close(); $('#impDlg').showModal();
  });
  $('#impFile').addEventListener('change', async () => {
    const bad = [];
    tables = [];
    for (const f of [...$('#impFile').files].sort((a, b) => a.lastModified - b.lastModified)) {
      try { tables.push({ name: f.name, table: await window.OrderImport.readFile(f) }); } catch (e) { bad.push(`${f.name}：読み込めませんでした（${e.message}）`); }
    }
    makePlan(bad);
  });
  $('#impKind').addEventListener('change', () => makePlan([]));
  function makePlan(bad) {
    const warn = [...bad], files = [];
    let nk = 0;
    for (const t of tables) {
      const r = C.buildOrders(t.table, { kind: $('#impKind').value });
      warn.push(...r.problems.map((p) => (tables.length > 1 ? `${t.name}：${p}` : p)));
      nk += r.noKind; files.push({ name: t.name, orders: r.orders });
    }
    if (nk) $('#impKindBox').hidden = false;
    const m = C.mergeFiles(files);
    warn.push(...m.problems);
    const nokana = m.orders.filter((o) => !o.kana).length;
    if (nokana) warn.push(`フリガナのないお客様が ${nokana}件 あります。五十音順では最後にまとめて並びます`);
    plan = C.planImport(rows, m.orders);
    drawPlan(warn);
  }
  const LABEL = { new: '新しい注文', update: '内容が変わった注文', missing: 'ファイルにない注文', same: '変更なし' };
  function drawPlan(warn) {
    $('#impWarn').hidden = !warn.length;
    $('#impWarn').innerHTML = warn.map((w) => '⚠ ' + esc(w)).join('<br>');
    const n = (t) => plan.filter((p) => p.type === t).length;
    const fresh = plan.filter((p) => p.type === 'new'), qty = fresh.reduce((s, p) => s + p.o.items.reduce((x, i) => x + i.q, 0), 0);
    $('#impSummary').textContent = plan.length ? `新しい注文 ${n('new')}件（${C.KINDS.map((k) => k + fresh.filter((p) => p.o.kind === k).length).join('・')}、商品 計${qty}個）／変更 ${n('update')}件／変更なし ${n('same')}件${n('missing') ? `／ファイルにない ${n('missing')}件` : ''}` : '';
    $('#impList').hidden = !plan.length;
    $('#impList').innerHTML = ['missing', 'update', 'new', 'same'].map((t) => {
      const ps = plan.map((p, i) => [p, i]).filter(([p]) => p.type === t).sort((a, b) => a[0].o.date.localeCompare(b[0].o.date) || C.byKana(a[0].o, b[0].o));
      return ps.length ? `<div class="imd">${LABEL[t]}　${ps.length}件</div>` + ps.map(([p, i]) => `<label>${t === 'same' ? '<span></span>' : `<input type="checkbox" data-p="${i}"${p.on ? ' checked' : ''}>`}<span><b>${esc(p.o.name)}</b> <small>${esc(p.o.kana)}　${fmtDate(p.o.date)} ${p.o.kind}${p.o.area ? '　' + esc(p.o.area) : ''}${p.o.paid ? '　入金済' : ''}</small><br>${p.o.items.map((x) => `${esc(full(x))} ×${x.q}`).join('、')}${p.ch && p.ch.items ? `<br><small>変更前：${p.r.items.map((x) => `${esc(full(x))} ×${x.q}`).join('、')}</small>` : ''}${p.warn ? `<em>⚠ ${esc(p.warn)}</em>` : ''}</span></label>`).join('') : '';
    }).join('');
    updGo();
  }
  function updGo() { const k = plan.filter((p) => p.on).length; $('#impGo').disabled = !k; $('#impGo').textContent = k ? `${k}件を登録する` : '登録する'; }
  $('#impList').addEventListener('change', (e) => { const p = plan[e.target.dataset.p]; if (p) { p.on = e.target.checked; updGo(); } });
  $('#impGo').addEventListener('click', () => {
    const on = plan.filter((p) => p.on);
    if (!on.length) return;
    plan = [];
    $('#impDlg').close();
    picked = true; viewDate = on.map((p) => p.o.date).sort()[0]; ui.kind = ''; saveUi();
    queueOps(on.map((p) => (p.type === 'new'
      ? { t: 'create', row: Object.assign({ prep: false, done: false, void: false, reason: '', src: C.srcOf(p.o) }, p.o, { items: p.o.items.map((i) => Object.assign({ h: 0 }, i)) }) }
      : { t: 'update', id: p.r.id, changes: p.type === 'missing' ? { void: true, reason: '取り込みファイルになし' } : p.ch })));
    toast(`${on.length}件を登録しました`);
  });

  // ------------------------------------------------------------ 印刷・共有
  const openRows = () => rows.filter((r) => inDate(r) && inKind(r) && C.isOpen(r)).sort(C.byKana);
  $('#outBtn').addEventListener('click', () => {
    const list = openRows(), now = new Date();
    $('#outTitle').textContent = `${dateTitle()}・${ui.kind || '全部'} の残り`;
    $('#outText').value = [`餅 ${dateTitle()}・${ui.kind || '全部'} の残り（${pad(now.getHours())}:${pad(now.getMinutes())}現在）`, '', '【商品】', ...C.totals(list).filter((t) => t.left).map((t) => `${full(t)}　${t.left}`),
      '', `【お客様】${list.length}件`, ...list.map((r) => `${r.name}${ui.kind ? '' : `（${r.kind}）`}${r.time ? ' ' + r.time : ''}　${C.leftItems(r).map((i) => `${full(i)}×${i.q}`).join('、')}${r.paid ? '' : '　未入金'}`)].join('\n');
    $('#outPrint').hidden = DEMO;
    $('#outDlg').showModal();
  });
  $('#outCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#outText').value); } catch (e) { $('#outText').select(); document.execCommand('copy'); }
    toast('コピーしました');
  });
  $('#outPrint').addEventListener('click', () => {
    const list = openRows(), h = `${dateTitle()}・${ui.kind || '全部'}`;
    $('#printSheet').innerHTML = `<h1>${esc(h)} 残りの商品</h1><table><thead><tr><th>商品</th><th class="r">残り</th>${ui.kind ? '' : C.KINDS.map((k) => `<th class="r">${k}</th>`).join('')}</tr></thead><tbody>${C.totals(list).filter((t) => t.left).map((t) => `<tr><td>${esc(full(t))}</td><td class="r"><b>${t.left}</b></td>${ui.kind ? '' : C.KINDS.map((k) => `<td class="r">${t.by[k] || ''}</td>`).join('')}</tr>`).join('')}</tbody></table>
      <h1>${esc(h)} 未完了のお客様（${list.length}件・五十音順）</h1><table><thead><tr><th>お名前</th><th class="nw">区分</th><th>商品</th><th>備考</th><th>電話</th><th class="nw">入金</th><th class="nw">完了</th></tr></thead><tbody>${list.map((r) => `<tr><td><small>${esc(r.kana)}</small><br><b>${esc(r.name)}</b></td><td class="nw">${r.kind}${viewDate === 'all' ? '<br>' + fmtDate(r.date) : ''}</td><td>${C.leftItems(r).map((i) => `${esc(full(i))} <b>×${i.q}</b>`).join('<br>')}</td><td>${esc([r.time, r.area, r.note].filter(Boolean).join(' '))}</td><td class="nw">${esc(r.phone)}</td><td>${r.paid ? '済' : '☐'}</td><td>☐</td></tr>`).join('')}</tbody></table>`;
    window.print();
  });

  // ------------------------------------------------------------ 設定・共通
  function openCfg() {
    if (document.querySelector('dialog[open]')) return;
    $('#cUser').value = cfg.user; $('#cKey').value = cfg.key; $('#cUrl').value = cfg.apiUrl;
    $('#backupInfo').textContent = DEMO ? 'これは見本です。設定は保存されず、操作はこの画面の中だけで消えます。' : `最終バックアップ：${backupAt || 'まだありません'}`;
    $('#cfgDlg').showModal();
  }
  $('#cfgForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (DEMO) { $('#cfgDlg').close(); return; }
    const url = $('#cUrl').value.trim();
    if (!/^https?:\/\/\S+$/.test(url)) { toast('サーバーのURLを入れてください（https://script.google.com/…/exec）'); return; }
    Object.assign(cfg, { user: $('#cUser').value.trim(), key: $('#cKey').value.trim(), apiUrl: url });
    store.set('cfg', cfg); rev = '';
    $('#cfgDlg').close(); sync(true);
  });
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-close]'); if (b) b.closest('dialog').close(); });
  $('#cfgBtn').addEventListener('click', openCfg);
  $('#syncBtn').addEventListener('click', () => sync(true));
  $('#fab').addEventListener('click', () => openForm(null));
  $('#kinds').addEventListener('click', (e) => { const b = e.target.closest('[data-kind]'); if (b) { ui.kind = b.dataset.kind; saveUi(); render(); } });
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => { ui.tab = b.dataset.tab; saveUi(); render(); window.scrollTo(0, 0); }));
  $('#gyo').addEventListener('click', (e) => { const b = e.target.closest('[data-g]'); const h = b && document.querySelector(`[data-gyo="${b.dataset.g}"]`); if (h) h.scrollIntoView({ block: 'start' }); });
  const go = (d) => { picked = true; viewDate = d; render(); };
  const step = (n) => go(addDays(viewDate === 'all' ? today() : viewDate, n));
  $('#prevDay').addEventListener('click', () => step(-1));
  $('#nextDay').addEventListener('click', () => step(1));
  $('#todayBtn').addEventListener('click', () => go(today()));
  $('#allBtn').addEventListener('click', () => go('all'));
  $('#dateInput').addEventListener('change', (e) => { if (e.target.value) go(e.target.value); });
  $('#past').addEventListener('click', () => { ui.kind = ''; ui.tab = 'cust'; ui.open = true; saveUi(); go(rows.filter((r) => r.date < today() && C.isOpen(r)).map((r) => r.date).sort()[0]); });
  for (const [id, k] of [['#fltOpen', 'open'], ['#fltVoid', 'void'], ['#fltZero', 'zero']]) $(id).addEventListener('change', (e) => { ui[k] = e.target.checked; saveUi(); render(); });
  $('#q').addEventListener('input', (e) => { query = e.target.value; render(); });

  let toastTimer, undo = null;
  function toast(msg, fn) {
    const el = $('#toast');
    (document.querySelector('dialog[open]') || document.body).appendChild(el); // ダイアログは最前面なので、その中に出す
    el.firstElementChild.textContent = msg;
    undo = fn || null;
    el.lastElementChild.hidden = !fn;
    el.classList.toggle('act', !!fn); el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show', 'act'), fn ? 6000 : 3500);
  }
  $('#toast button').addEventListener('click', () => { const f = undo; undo = null; $('#toast').classList.remove('show', 'act'); if (f) { f(); if ($('#detDlg').open) drawDet(); } });
  document.querySelectorAll('dialog').forEach((d) => d.addEventListener('close', () => (document.querySelector('dialog[open]') || document.body).appendChild($('#toast'))));

  // ------------------------------------------------------------ 起動
  const release = () => setTimeout(() => { touching = false; if (dirty) { dirty = false; render(); } }, 60);
  document.addEventListener('pointerdown', (e) => { if (e.target.closest('main')) touching = true; });
  document.addEventListener('click', () => { touching = false; if (dirty) { dirty = false; render(); } }, true);
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);
  window.addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  setInterval(() => { if (!document.hidden) sync(); }, 15000);
  if (!DEMO && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  autoDate(); render(); sync();
})();
