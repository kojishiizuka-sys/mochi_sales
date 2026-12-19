/** 餅販売アプリの計算部分（画面にも通信にも関係しない）。残数・五十音順・取り込みの差分 */
(function (root) {
  'use strict';
  const KINDS = ['配達', '店頭', '郵送'];

  /*SHARED-BEGIN（gas/Code.gs にも同じものが入っています。片方だけ直さないこと）*/
  const FIELDS = ['date', 'kind', 'name', 'kana', 'code', 'phone', 'area', 'time', 'note', 'paid', 'prep', 'done', 'void', 'reason', 'src'];
  function itemKey(it) { return it.n + '|' + (it.n2 || ''); }
  // 1件の注文に変更を重ねる。「準備・入金・完了」は別々の印なので、複数の人が同時に押しても打ち消し合わない
  function applyChanges(row, ch) {
    FIELDS.forEach(function (k) { if (ch[k] !== undefined) row[k] = ch[k]; });
    if (ch.items) {
      const old = {};
      (row.items || []).forEach(function (it) { old[itemKey(it)] = it; });
      row.items = ch.items.map(function (it) {
        const o = old[itemKey(it)];
        return { n: it.n, n2: it.n2 || '', q: it.q, h: o && o.h && o.q >= it.q ? 1 : 0 };
      });
    }
    if (ch.hand) { // 商品ごとの「渡した」。全部渡したら完了になる
      row.items.forEach(function (it) { const v = ch.hand[itemKey(it)]; if (v !== undefined) it.h = v ? 1 : 0; });
      row.done = row.items.length > 0 && row.items.every(function (it) { return it.h; });
    } else if (ch.done === false && row.items.every(function (it) { return it.h; })) {
      row.items.forEach(function (it) { it.h = 0; });
    }
    return row;
  }
  /*SHARED-END*/

  // ------------------------------------------------ フリガナ・五十音
  const norm = (s) => String(s == null ? '' : s).normalize('NFKC').trim();
  const toKata = (s) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  const kanaKey = (s) => toKata(norm(s)).replace(/[\s・]/g, '').replace(/^\(?(?:カ|ユ|シャ|ザイ|シュウ|シユウ)\)/, '');
  const GYO = { ア: 'アイウエオァィゥェォヴ', カ: 'カキクケコヵヶ', サ: 'サシスセソ', タ: 'タチツテトッ', ナ: 'ナニヌネノ', ハ: 'ハヒフヘホ', マ: 'マミムメモ', ヤ: 'ヤユヨャュョ', ラ: 'ラリルレロ', ワ: 'ワヲンヮ' };
  const GYOS = [...Object.keys(GYO), '他'];
  function gyoOf(kana) {
    const c = kanaKey(kana).normalize('NFD').charAt(0);
    for (const g in GYO) if (c && GYO[g].includes(c)) return g;
    return '他';
  }
  const coll = new Intl.Collator('ja', { numeric: true });
  // 五十音順。フリガナのないお客様は最後にまとめる
  function byKana(a, b) {
    const ga = GYOS.indexOf(gyoOf(a.kana)), gb = GYOS.indexOf(gyoOf(b.kana));
    return (ga - gb) || coll.compare(kanaKey(a.kana), kanaKey(b.kana)) || coll.compare(a.name, b.name)
      || String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id));
  }

  // ------------------------------------------------ 残数
  const isOpen = (r) => !r.void && !r.done;
  const leftItems = (r) => (isOpen(r) ? r.items.filter((it) => !it.h) : []);
  function totals(rows) {
    const m = new Map();
    for (const r of rows) {
      if (r.void) continue;
      for (const it of r.items) {
        const k = itemKey(it);
        let t = m.get(k);
        if (!t) m.set(k, (t = { key: k, n: it.n, n2: it.n2 || '', all: 0, left: 0, prep: 0, by: { 配達: 0, 店頭: 0, 郵送: 0 }, wait: [] }));
        t.all += it.q;
        if (isOpen(r) && !it.h) {
          t.left += it.q; t.by[r.kind] += it.q;
          if (r.prep) t.prep += it.q;
          t.wait.push({ r, q: it.q });
        }
      }
    }
    const out = [...m.values()].sort((a, b) => coll.compare(a.n, b.n) || coll.compare(a.n2, b.n2));
    out.forEach((t) => t.wait.sort((a, b) => byKana(a.r, b.r)));
    return out;
  }

  // ------------------------------------------------ 取り込み（表 → 注文）
  const str = (v) => (v == null ? '' : String(v).trim());
  const truthy = (v) => v === true || v === 1 || v === -1 || /^(?:true|yes|はい|○|済|レ|-1|1)$/i.test(norm(v));
  function kindOf(v) {
    v = norm(v);
    if (/郵|発送|宅配|宅急|ゆうパック|ヤマト|佐川/.test(v)) return '郵送';
    if (/店|来|引取|引き取/.test(v)) return '店頭';
    if (/配/.test(v)) return '配達';
    return '';
  }
  // 住所の見せ方：文京区内は町名から、都内のほかの区市は区市名から、都外は全部
  const HOME_WARD = '文京区';
  function addrOf(v) {
    let s = norm(v).replace(/\s+/g, ' ').replace(/(\d)\s*[-‐‑‒–—―−ー]\s*(?=\d)/g, '$1-').replace(/^東京都\s*/, '');
    if (s.startsWith(HOME_WARD)) s = s.slice(HOME_WARD.length).trim();
    return s;
  }
  const fmtPhone = (v) => (norm(v).match(/\d+/g) || []).join('-');
  // 列名は多少ちがっても拾う（全角・半角の違いは無視）
  const COLS = {
    date: [/^日付$/, /^(受渡|受取|配達|お渡し|引渡).*日$/], code: [/^(得意先|顧客)(コード|ID|番号)$/i], name: [/^(得意先|顧客)名$/, /^お?名前$/],
    kana: [/(フリガナ|ふりがな|フリカナ|カナ|かな|ヨミ|よみ)/], addr: [/^住所/], phone: [/^(電話|TEL)/i], note: [/^備考/], paid: [/^(領収|入金)/],
    n: [/^商品名1?$/], n2: [/^商品名2$/], q: [/^(個数|数量)$/], kind: [/^受渡(し)?方法2$/, /^受渡(し)?方法/, /^区分$/], time: [/^(受取|受渡|配達|来店)?時(間|刻)/], no: [/^(受付|予約|受注|注文)(番号|No\.?|ID)$/i]
  };
  function findCols(head) {
    const hs = head.map((h) => norm(h).replace(/\s/g, '')), col = {};
    for (const k in COLS) for (const re of COLS[k]) { if (col[k] == null) { const i = hs.findIndex((h) => h && re.test(h)); if (i >= 0) col[k] = i; } }
    return col;
  }
  function buildOrders(table, opts) {
    const { toDate } = root.OrderImport || opts.lib;
    const problems = [];
    const hi = table.findIndex((r) => { if (!r) return false; const c = findCols([...r]); return c.date != null && c.name != null && c.n != null; });
    if (hi < 0) return { orders: [], problems: ['見出しの行（日付・得意先名・商品名）が見つかりません'], noKind: 0 };
    const col = findCols([...table[hi]]);
    for (const [k, label] of [['q', '個数'], ['kind', '受渡方法２']]) if (col[k] == null) problems.push(`「${label}」の列が見つかりません`);
    const map = new Map();
    let noKind = 0;
    for (let i = hi + 1; i < table.length; i++) {
      const r = table[i] || [];
      if (![...r].some((v) => v != null && str(v) !== '')) continue;
      const g = (k) => (col[k] == null ? '' : r[col[k]]);
      const name = str(g('name')), date = toDate(g('date')), n = str(g('n')), q = Number(norm(g('q')).replace(/,/g, ''));
      const bad = !name ? 'お名前' : !date ? '日付' : !n ? '商品名' : !(q > 0) ? '個数' : '';
      if (bad) { problems.push(`${i + 1}行目${name ? `（${name}様）` : ''}：${bad}が読めないため、この行は取り込みません`); continue; }
      const kind = kindOf(g('kind')) || opts.kind || '';
      if (!kind) { noKind++; continue; }
      const code = str(g('code')).replace(/\.0+$/, ''), phone = fmtPhone(g('phone')), no = str(g('no'));
      // コードが共通（その他のお客様など）でも別の人を混ぜないよう、名前と電話も合わせて1人とみなす
      const id = ['mochi', date, kind, code, name.replace(/\s/g, ''), phone, no].join('_').slice(0, 120);
      let o = map.get(id);
      if (!o) map.set(id, (o = { id, date, kind, name, kana: toKata(norm(g('kana'))), code, phone, area: addrOf(g('addr')), time: str(g('time')), note: '', paid: true, items: [] }));
      const n2 = str(g('n2')), same = o.items.find((x) => x.n === n && x.n2 === n2);
      if (same) same.q += q; else o.items.push({ n, n2, q });
      const note = str(g('note'));
      if (note && !o.note.split('　').includes(note)) o.note = o.note ? o.note + '　' + note : note;
      if (!truthy(g('paid'))) o.paid = false;
    }
    if (noKind) problems.push(`受渡方法が「配達・店頭・郵送」のどれか読めない行が ${noKind} 行あります。上の欄で区分を選ぶと取り込めます`);
    return { orders: [...map.values()], problems, noKind };
  }
  const SRC = ['date', 'kind', 'name', 'kana', 'code', 'phone', 'area', 'time', 'note', 'paid', 'items'];
  const srcOf = (o) => JSON.stringify(Object.fromEntries(SRC.map((k) => [k, o[k]])));

  // 複数のファイルをまとめる。同じ注文が2つのファイルにあっても、数は足さない
  function mergeFiles(list) {
    const m = new Map(), problems = [];
    for (const f of list) for (const o of f.orders) {
      const p = m.get(o.id);
      if (p && srcOf(p) !== srcOf(o)) problems.push(`「${o.name}」様の同じ注文が、内容の違う2つのファイルにあります。新しいほうのファイル（${f.name}）を使います`);
      m.set(o.id, o);
    }
    return { orders: [...m.values()], problems };
  }

  // 今の台帳と比べて、新規・変更・変更なし・ファイルにない、に分ける
  function planImport(rows, orders) {
    const have = new Map(rows.map((r) => [r.id, r])), plan = [], scope = new Set(), ids = new Set();
    for (const o of orders) {
      scope.add(o.date + o.kind); ids.add(o.id);
      const r = have.get(o.id), src = srcOf(o);
      if (!r) { plan.push({ type: 'new', o, on: true, warn: '' }); continue; }
      const old = r.src ? JSON.parse(r.src) : {};
      const ch = {};
      for (const k of SRC) if (JSON.stringify(old[k]) !== JSON.stringify(o[k])) ch[k] = o[k]; // Access 側で変わった項目だけ（アプリで直した分は残す）
      if (!Object.keys(ch).length) { plan.push({ type: 'same', o, on: false, warn: '' }); continue; }
      const appEdited = old.items && JSON.stringify(old.items) !== JSON.stringify(r.items.map(({ n, n2, q }) => ({ n, n2, q })));
      const warn = r.void ? 'アプリでは取消になっています' : ch.items && r.done ? 'すでに完了しています。商品が変わっているので確認してください'
        : ch.items && appEdited ? 'アプリでも商品を直しています。登録するとファイルの内容になります' : '';
      ch.src = src;
      plan.push({ type: 'update', o, r, ch, on: !warn, warn });
    }
    for (const r of rows) {
      if (!r.src || r.void || r.done || ids.has(r.id)) continue;
      const s = JSON.parse(r.src);
      if (scope.has(s.date + s.kind)) plan.push({ type: 'missing', o: r, r, on: false, warn: 'ファイルにありません（Access で取消・日付変更をした？）。チェックすると取消にします' });
    }
    return plan;
  }

  const api = { KINDS, GYOS, itemKey, applyChanges, norm, toKata, kanaKey, gyoOf, byKana, isOpen, leftItems, totals, kindOf, addrOf, fmtPhone, buildOrders, mergeFiles, planImport, srcOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Core = api;
})(typeof window !== 'undefined' ? window : this);
