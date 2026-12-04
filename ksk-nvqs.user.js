// ==UserScript==
// @name         HIS - Khám NVQS: Auto khám → Chỉ định CLS → Ký số
// @namespace    https://bvbacgiang.vncare.vn/nvqs/
// @version      0.1.1
// @description  Luồng khám nghĩa vụ quân sự: (đăng nhập → Thiết lập phòng) → Khám bệnh (ICD Z00.0 + chẩn đoán) → Khác ▸ Nhập KSK trên 18 tuổi ▸ Chỉ định CLS theo phiếu mẫu → tab CĐHA ký số từng phiếu (SmartCA/e-Seal). Chạy cho bệnh nhân đang chọn hoặc cả danh sách.
// @author       sosadsonar
// @match        https://bvbacgiang.vncare.vn/vnpthis/*
// @match        https://bvbacgiang.vncare.vn/vnpthis
// @match        https://ausca.vnpt.vn/Account/Login*
// @updateURL    https://raw.githubusercontent.com/sosadsonar/Auto-KSK/main/ksk-nvqs.user.js
// @downloadURL  https://raw.githubusercontent.com/sosadsonar/Auto-KSK/main/ksk-nvqs.user.js
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// ==/UserScript==

// Script ĐỘC LẬP với ksk-autofill.user.js (khóa lưu trữ, nút, id đều có tiền tố "nvqs").
// Nên bật MỘT trong hai script trên cùng trình duyệt vì cả hai cùng gắn vào các trang HIS.
(function () {
  'use strict';

  // ───────────────────────────── Lưu trữ / cấu hình ─────────────────────────────
  const K = {
    cfg: 'nvqs.cfg.v1',
    flow: 'nvqs.flow.v1', // {stage:'room'|'kb', t}
    done: 'nvqs.done.v1', // [khóa dòng bệnh nhân đã làm xong]
    sign: 'nvqs.sign.v1', // {t}: đang ký số → script ở trang SmartCA / hộp e-Seal tự điền
    caTry: 'nvqs.caTry.v1',
    bar: 'nvqs.bar.v1',
    profiles: 'nvqs.profiles.v1', // [{label, hisUser, hisPass, caUser, caPass, kham, cls, cdha, xn}]
    cur: 'nvqs.cur.v1',           // {hisUser} bác sĩ vừa đăng nhập bằng nút 🔑
  };
  const DEFAULT_CFG = {
    // Thiết lập phòng: chọn theo value (id) của ô Khoa / Phòng, không dò theo chữ
    deptId: '139535', // Khoa khám bệnh đa khoa
    subId: '148460',  // PHÒNG KHÁM NGHĨA VỤ QUÂN SỰ 2027
    // Khám bệnh
    icdCode: 'Z00.0',
    icdName: 'Khám nghĩa vụ quân sự 2027',
    chanDoan: 'Khám nghĩa vụ quân sự 2027',         // Chẩn đoán ban đầu
    lyDo: 'Khám nghĩa vụ quân sự năm 2027',         // Hỏi bệnh ▸ Lý do vào viện (chỉ điền khi trống)
    quaTrinh: 'Khám nghĩa vụ quân sự 2027',         // Hỏi bệnh ▸ Quá trình bệnh lý
    overwrite: false,                               // false = chỉ điền ô đang trống (trừ ICD)
    // Chỉ định CLS
    tplName: '',                                    // tên phiếu chỉ định mẫu (bắt buộc, khớp một phần tên là được)
    inPhieu: false,                                 // true = bấm Lưu&In(F3) (Chrome sẽ mở hộp In, phải bấm tay); false = Lưu(F4)
  };
  const FLOW_TTL = 15 * 60 * 1000;
  const SIGN_TTL = 20 * 60 * 1000;
  const URL_SELDEPT = 'https://bvbacgiang.vncare.vn/vnpthis/main/manager.jsp?func=../admin/SelDept';
  const URL_KB = 'https://bvbacgiang.vncare.vn/vnpthis/main/manager.jsp?func=../ngoaitru/NGT02K001_KB_MHC_vs2&type=1';

  const readJSON = (k, def) => { try { const v = GM_getValue(k, ''); return v ? JSON.parse(v) : def; } catch (e) { return def; } };
  const writeJSON = (k, v) => GM_setValue(k, JSON.stringify(v));
  const loadCfg = () => Object.assign({}, DEFAULT_CFG, readJSON(K.cfg, {}));
  const saveCfg = (c) => writeJSON(K.cfg, c);
  // Bác sĩ: mỗi người có tài khoản HIS + CA và các bước được giao (kham / cls / cdha = ký CĐHA / xn = ký Xét nghiệm)
  const getProfiles = () => readJSON(K.profiles, []) || [];
  const curProf = () => {
    const ps = getProfiles();
    const cur = readJSON(K.cur, null);
    return (cur && ps.find((p) => p.hisUser === cur.hisUser)) || (ps.length === 1 ? ps[0] : null);
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const compact = (s) => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();
  const norm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').replace(/\s+/g, ' ').trim().toUpperCase();
  const visible = (el) => { try { return !!el && el.getClientRects().length > 0; } catch (e) { return false; } };

  // ───────────────────────────── Trang SmartCA (ausca.vnpt.vn) ─────────────────────────────
  if (location.hostname === 'ausca.vnpt.vn') {
    (async () => {
      const s = readJSON(K.sign, null);
      if (!s || Date.now() - s.t > SIGN_TTL) return;
      const prof = curProf();
      if (!prof || !prof.caUser || !prof.caPass) return; // thiếu tài khoản CA → để bạn tự đăng nhập
      const last = readJSON(K.caTry, null);
      if (last && last.u === prof.caUser && Date.now() - last.t < 90000) return; // chống lặp khi sai mật khẩu
      let u = null;
      for (let i = 0; i < 50 && !u; i++) { u = document.getElementById('Username'); if (!u) await sleep(300); }
      const pw = document.getElementById('txtPassword');
      const b = document.getElementById('button');
      if (!u || !pw || !b) return;
      writeJSON(K.caTry, { u: prof.caUser, t: Date.now() });
      u.value = prof.caUser; pw.value = prof.caPass;
      ['input', 'change'].forEach((t) => { u.dispatchEvent(new Event(t, { bubbles: true })); pw.dispatchEvent(new Event(t, { bubbles: true })); });
      b.click();
    })();
    return;
  }

  // Chỉ khung ngoài cùng của HIS điều khiển; popup / iframe được truy cập từ đây (cùng nguồn gốc)
  if (window.top !== window) return;
  if (window.__nvqs) return;
  window.__nvqs = true;

  const IS_LOGIN = /\/login\/login\.jsp|\/vnpthis\/?$|\/vnpthis\/(index|login)[^/]*$/i.test(location.pathname);
  const IS_SEL = /func=\.\.\/admin\/SelDept/.test(location.search);
  const IS_KB = /func=\.\.\/ngoaitru\/NGT02K001_KB_MHC_vs2/.test(location.search);
  const IS_DENIED = /\/login\/NotAuthorized\.jsp/i.test(location.pathname); // HIS báo "Bạn không đủ quyền truy nhập chức năng này"

  // ───────────────────────────── Duyệt mọi khung (popup có thể là iframe) ─────────────────────────────
  function allDocs() {
    const out = [];
    const walk = (w) => {
      try {
        const d = w.document;
        if (!d) return;
        out.push(d);
        for (let i = 0; i < w.frames.length; i++) walk(w.frames[i]);
      } catch (e) { /* khung khác nguồn gốc */ }
    };
    walk(window.top);
    return out;
  }
  // Tài liệu nằm trong một phần tử (kể cả iframe lồng bên trong)
  function innerDocs(root) {
    const out = [];
    const walk = (r) => {
      let ifs = [];
      try { ifs = [...r.querySelectorAll('iframe')]; } catch (e) { /* bỏ qua */ }
      ifs.forEach((f) => { try { const d = f.contentDocument; if (d) { out.push(d); walk(d); } } catch (e) { /* khác nguồn gốc */ } });
    };
    walk(root);
    return out;
  }
  const rootsOf = (root) => (root ? [root, ...innerDocs(root)] : allDocs());
  const findAll = (sel, root) => {
    const res = [];
    rootsOf(root).forEach((r) => { try { res.push(...r.querySelectorAll(sel)); } catch (e) { /* bỏ qua */ } });
    return res;
  };
  const findId = (id) => { for (const d of allDocs()) { const e = d.getElementById(id); if (e) return e; } return null; };

  const BTN_SEL = 'button,a,input[type=button],input[type=submit],span.btn,div.btn,li';
  const textOf = (e) => compact(e.value || e.textContent);
  // Nút/liên kết đang hiện, khớp (đã bỏ khoảng trắng + chữ thường) với re
  function findBtn(re, root) {
    for (const e of findAll(BTN_SEL, root)) if (visible(e) && re.test(textOf(e))) return e;
    return null;
  }
  // Phần tử "tiêu đề" (nhỏ nhất) đang hiện có chữ khớp re
  function titleEl(re) {
    let best = null, bl = 1e9;
    for (const e of findAll('div,span,td,th,h1,h2,h3,h4,h5,legend,label,a,b,strong,p')) {
      if (e.children.length > 3 || !visible(e)) continue;
      const t = clean(e.textContent);
      if (t.length < 80 && t.length < bl && re.test(t)) { best = e; bl = t.length; }
    }
    return best;
  }
  // Leo từ tiêu đề lên các phần tử cha, chạy fn(root) tới khi có kết quả (xác định "cửa sổ" chứa tiêu đề)
  function inWindow(titleRe, fn) {
    const t = titleEl(titleRe);
    if (!t) return null;
    for (let p = t, i = 0; p && i < 12; p = p.parentElement, i++) { const r = fn(p); if (r) return r; }
    return null;
  }
  const btnNear = (titleRe, btnRe) => inWindow(titleRe, (p) => findBtn(btnRe, p));
  // Leo từ một phần tử, tìm nút khớp ở các cấp cha
  function nearBtn(el, re, up = 6) {
    for (let p = el, i = 0; p && i < up; p = p.parentElement, i++) { const b = findBtn(re, p); if (b) return b; }
    return null;
  }
  // Gốc của một cửa sổ chứa nút: tài liệu iframe riêng, hoặc hộp thoại, hoặc cả trang
  function rootFor(btn) {
    const d = btn.ownerDocument;
    if (d !== document) return d.body;
    return btn.closest('.ui-dialog,.modal,[role=dialog],.bootbox,.window') || d.body;
  }

  // ───────────────────────────── Thao tác trên phần tử ─────────────────────────────
  const viewOf = (el) => el.ownerDocument.defaultView;
  const fire = (el, t) => el.dispatchEvent(new (viewOf(el).Event)(t, { bubbles: true }));
  function press(el, type, k, code) {
    el.dispatchEvent(new (viewOf(el).KeyboardEvent)(type, { key: k, keyCode: code, which: code, bubbles: true, cancelable: true }));
  }
  function clickEl(el) {
    const w = viewOf(el);
    ['mousedown', 'mouseup'].forEach((t) => el.dispatchEvent(new w.MouseEvent(t, { bubbles: true, cancelable: true, view: w })));
    el.click();
  }
  function rightClick(el) {
    const w = viewOf(el);
    const r = el.getBoundingClientRect();
    const x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 2;
    const o = { bubbles: true, cancelable: true, view: w, clientX: x, clientY: y, screenX: x, screenY: y, button: 2, buttons: 2 };
    ['mousedown', 'mouseup', 'contextmenu'].forEach((t) => el.dispatchEvent(new w.MouseEvent(t, o)));
  }
  function setField(el, v) {
    el.focus();
    el.value = v;
    ['input', 'keyup', 'change'].forEach((t) => fire(el, t));
    el.blur();
  }

  // Ô nhập đi sau nhãn (theo thứ tự tài liệu) trong root: nhãn khớp re → n ô nhập kế tiếp đang hiện
  function labelEl(root, re) {
    let best = null, bl = 1e9;
    for (const e of findAll('label,td,th,span,div,b,strong,p', root)) {
      if (e.children.length > 2 || !visible(e)) continue;
      const t = clean(e.textContent);
      if (t.length < 70 && t.length < bl && re.test(t)) { best = e; bl = t.length; }
    }
    return best;
  }
  function ctrlsAfter(root, labelRe, n = 1) {
    const lab = labelEl(root, labelRe);
    if (!lab) return [];
    const doc = lab.ownerDocument;
    const cs = [...doc.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]),textarea,select')];
    return cs.filter((c) => visible(c) && !c.disabled && !c.readOnly && !lab.contains(c) && (lab.compareDocumentPosition(c) & 4)).slice(0, n);
  }
  function fillAfter(root, labelRe, value, overwrite) {
    if (!value) return 'bỏ qua (chưa cấu hình)';
    const c = ctrlsAfter(root, labelRe, 1)[0];
    if (!c) return 'không thấy ô';
    if (!overwrite && clean(c.value)) return 'đã có sẵn';
    setField(c, value);
    return 'đã điền';
  }

  // ───────────────────────────── Hộp thoại alertify ─────────────────────────────
  function acceptAlerts() {
    const msgs = [];
    allDocs().forEach((d) => {
      const box = d.getElementById('alertify'), ok = d.getElementById('alertify-ok');
      if (box && ok && !box.classList.contains('alertify-hidden')) {
        const m = box.querySelector('.alertify-message');
        msgs.push(m ? clean(m.textContent) : '(hộp thoại)');
        ok.click();
      }
    });
    return msgs;
  }
  // Chờ hộp thoại: trả {ok, msg}; ok = có câu khớp okRe; hộp khác (lỗi) → ok=false kèm nội dung
  async function waitAlert(okRe, timeout) {
    const t0 = Date.now();
    const all = [];
    while (Date.now() - t0 < timeout) {
      checkAbort();
      const ms = acceptAlerts();
      all.push(...ms);
      if (ms.some((m) => okRe.test(m))) return { ok: true, msg: ms.join(' | ') };
      if (ms.length) { await sleep(600); const more = acceptAlerts(); all.push(...more); return { ok: false, msg: all.join(' | ') }; }
      await sleep(400);
    }
    return { ok: false, msg: all.length ? all.join(' | ') : 'hết thời gian chờ' };
  }

  // ───────────────────────────── Điều khiển luồng ─────────────────────────────
  let aborted = false;
  const checkAbort = () => { if (aborted) throw new Error('đã dừng theo yêu cầu'); };
  async function waitFor(fn, timeout = 30000, step = 250) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { checkAbort(); const r = fn(); if (r) return r; await sleep(step); }
    return null;
  }

  // ───────────────────────────── Giao diện ─────────────────────────────
  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    kids.flat().forEach((c) => e.append(c && c.nodeType ? c : document.createTextNode(String(c))));
    return e;
  };
  const maxBoxH = () => Math.max(280, Math.floor((window.innerHeight - 60) * 0.92));
  const btn = (txt, fn, title) => h('button', { type: 'button', class: 'btn btn-sm btn-warning', style: 'margin:2px;cursor:pointer', title: title || '', onclick: fn }, txt);

  let toastEl;
  const say = (lines, ms = 12000) => {
    if (!toastEl) {
      toastEl = h('div', {
        id: 'nvqsToast',
        style: 'position:fixed;left:50%;top:140px;transform:translateX(-50%);max-width:80vw;z-index:2147483000;background:#222;color:#fff;' +
          'padding:10px 14px;border-radius:6px;font-size:13px;line-height:1.5;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.4);display:none',
        onclick: () => { toastEl.style.display = 'none'; },
      });
      document.body.appendChild(toastEl);
    }
    toastEl.replaceChildren(...[].concat(lines).map((l) => h('div', {}, l)));
    toastEl.style.display = 'block';
    clearTimeout(say.t);
    say.t = setTimeout(() => { toastEl.style.display = 'none'; }, ms);
  };

  // Thanh nổi kéo được, thu gọn được
  function bar(kids) {
    const st = readJSON(K.bar, {}) || {};
    const body = h('div', { style: 'overflow-y:auto;max-height:' + Math.max(200, maxBoxH() - 60) + 'px' }, kids);
    const tgl = h('span', { style: 'cursor:pointer;padding:0 6px;font-weight:700;font-size:14px', title: 'Thu gọn / mở rộng' });
    const head = h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;cursor:move;user-select:none;font-weight:700;font-size:12px;color:#555;margin-bottom:4px', title: 'Kéo để di chuyển' },
      h('span', {}, '⠿ NVQS Auto'), tgl);
    const el = h('div', { id: 'nvqsBar', style: 'position:fixed;z-index:2147482000;background:rgba(255,255,255,.96);border:1px solid #888;border-radius:6px;padding:6px 8px;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.3);max-width:400px;color:#222' }, head, body);
    const place = (x, y) => {
      el.style.left = Math.min(Math.max(0, x), Math.max(0, window.innerWidth - 60)) + 'px';
      el.style.top = Math.min(Math.max(0, y), Math.max(0, window.innerHeight - 30)) + 'px';
      el.style.right = 'auto'; el.style.bottom = 'auto';
    };
    if (typeof st.x === 'number' && typeof st.y === 'number') place(st.x, st.y); else { el.style.right = '12px'; el.style.bottom = '60px'; }
    const collapse = (c) => { body.style.display = c ? 'none' : ''; tgl.textContent = c ? '▸' : '▾'; };
    collapse(!!st.c);
    tgl.addEventListener('click', (e) => { e.stopPropagation(); const c = body.style.display !== 'none'; collapse(c); writeJSON(K.bar, Object.assign(readJSON(K.bar, {}) || {}, { c })); });
    head.addEventListener('mousedown', (e) => {
      if (e.target === tgl || e.button !== 0) return;
      const r = el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (ev) => place(ev.clientX - dx, ev.clientY - dy);
      const up = () => {
        document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
        const r2 = el.getBoundingClientRect();
        writeJSON(K.bar, Object.assign(readJSON(K.bar, {}) || {}, { x: Math.round(r2.left), y: Math.round(r2.top) }));
      };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
      e.preventDefault();
    });
    document.body.appendChild(el);
    return body;
  }

  // ───────────────────────────── Bệnh nhân trong danh sách ─────────────────────────────
  const gridEl = () => findId('grdDSBenhNhan');
  const listRows = () => { const g = gridEl(); return g ? [...g.querySelectorAll('tr.jqgrow')] : []; };
  const isSelected = (r) => !!r && (r.getAttribute('aria-selected') === 'true' || r.classList.contains('ui-state-highlight'));
  const rowKey = (r) => [...r.cells].map((c) => clean(c.textContent)).filter(Boolean).join('|');
  const rowName = (r) => {
    const nc = r.querySelector('td[aria-describedby$="_TENBENHNHAN"]'); // cột Họ tên của lưới
    if (nc && clean(nc.textContent)) return clean(nc.textContent);
    const t = [...r.cells].map((c) => clean(c.textContent)).filter((x) => /\S+\s+\S+/.test(x) && !/\d/.test(x)).sort((a, b) => b.length - a.length)[0];
    return t || rowKey(r).slice(0, 40);
  };
  const selectedRow = () => listRows().find(isSelected) || null;
  async function selectRow(r) {
    const td = [...r.cells].find((c) => clean(c.textContent) === rowName(r)) || r.cells[r.cells.length - 1];
    for (let i = 0; i < 3; i++) {
      clickEl(td);
      await sleep(900);
      if (isSelected(r)) return true;
    }
    return false;
  }
  // Về tab "Danh sách bệnh nhân" nếu danh sách đang bị che
  async function gotoListTab() {
    const g = gridEl();
    if (g && visible(g)) return true;
    const t = findId('tabHanhChinhTab');
    if (t) { clickEl(t); await sleep(800); }
    const g2 = gridEl();
    return !!(g2 && visible(g2));
  }

  // ───────────────────────────── Bước 1: Khám bệnh ─────────────────────────────
  async function fillIcd(root, cfg) {
    const [codeEl, nameEl] = ctrlsAfter(root, /^ICD chính/i, 2);
    if (!codeEl) throw new Error('không thấy ô "ICD chính" trong cửa sổ Khám bệnh');
    if (clean(codeEl.value).toUpperCase() !== cfg.icdCode.toUpperCase()) {
      codeEl.focus();
      codeEl.value = cfg.icdCode;
      ['input', 'keyup'].forEach((t) => fire(codeEl, t));
      await sleep(900);
      // Nếu HIS hiện danh sách gợi ý thì bấm dòng có đúng mã; không thì Enter để HIS tự nạp tên bệnh
      const cell = findAll('td', root).concat(findAll('td')).find((c) => visible(c) && c !== codeEl.parentElement && clean(c.textContent).toUpperCase() === cfg.icdCode.toUpperCase());
      if (cell) clickEl(cell.closest('tr') || cell);
      else { press(codeEl, 'keydown', 'Enter', 13); press(codeEl, 'keypress', 'Enter', 13); press(codeEl, 'keyup', 'Enter', 13); }
      await sleep(1200);
      fire(codeEl, 'change');
    }
    if (clean(codeEl.value).toUpperCase().indexOf(cfg.icdCode.toUpperCase()) !== 0) throw new Error('không điền được mã ICD ' + cfg.icdCode + ' (ô đang là "' + codeEl.value + '")');
    if (cfg.icdName && nameEl) setField(nameEl, cfg.icdName); // thay tên mặc định của HIS bằng tên cấu hình
  }

  async function stepKham(cfg, rep) {
    say('Bước 1: Khám bệnh…', 60000);
    const toolbar = findId('toolbarIdbtnExam');
    if (!toolbar) throw new Error('không thấy nút "Khám bệnh" trên thanh công cụ (đã chọn bệnh nhân chưa?)');
    clickEl(toolbar);
    const save = await waitFor(() => findBtn(/^lưu&đóng\(f4\)$/), 25000);
    if (!save) throw new Error('cửa sổ Khám bệnh không mở (không thấy nút "Lưu & Đóng (F4)")');
    await sleep(800);
    const root = rootFor(save);

    await fillIcd(root, cfg);
    rep.push('ICD chính ' + cfg.icdCode);
    rep.push('Chẩn đoán ban đầu: ' + fillAfter(root, /^Chẩn đoán ban đầu/i, cfg.chanDoan, cfg.overwrite));

    const tab = findBtn(/^hỏibệnh$/, root);
    if (tab) {
      clickEl(tab);
      await sleep(700);
      rep.push('Lý do vào viện: ' + fillAfter(root, /^Lý do vào viện/i, cfg.lyDo, cfg.overwrite));
      rep.push('Quá trình bệnh lý: ' + fillAfter(root, /^Quá trình bệnh lý/i, cfg.quaTrinh, cfg.overwrite));
    } else rep.push('⚠ không thấy tab "Hỏi bệnh" nên bỏ qua Lý do vào viện / Quá trình bệnh lý');

    checkAbort();
    clickEl(save);
    const closed = await waitFor(() => { acceptAlerts(); return !visible(save) || !save.isConnected; }, 25000);
    if (!closed) throw new Error('bấm "Lưu & Đóng (F4)" nhưng cửa sổ Khám bệnh vẫn mở (thiếu ô bắt buộc?)');
    await sleep(1200);
    rep.push('Đã lưu Khám bệnh');
  }

  // ───────────────────────────── Bước 2: Chỉ định CLS theo phiếu mẫu ─────────────────────────────
  const tplRowsIn = (root) => findAll('tr', root).filter((r) => visible(r) && r.cells.length && clean(r.cells[0].textContent + (r.cells[1] ? r.cells[1].textContent : '')).length);
  async function stepCls(cfg, rep) {
    say('Bước 2: Khác → Nhập KSK trên 18 tuổi → Chỉ định CLS…', 60000);
    if (!cfg.tplName) throw new Error('chưa đặt "Tên phiếu chỉ định mẫu" trong ⚙ Cài đặt');
    const toggle = findId('toolbarIdbtnKHAC');
    const item = findAll('#toolbarIdbtnKSKTREN18TUOI a').find(visible); // id bị trùng (bản ẩn)
    if (!toggle || !item) throw new Error('không thấy menu Khác → Nhập KSK trên 18 tuổi');
    clickEl(toggle);
    await sleep(300);
    clickEl(item);
    const cls = await waitFor(() => { const b = findId('btn_ChiDinhCls'); return b && visible(b) && b; }, 40000);
    if (!cls) throw new Error('phiếu KSK không mở (không thấy nút "Chỉ định CLS")');
    await sleep(1200);
    clickEl(cls);

    // Cửa sổ "Tạo phiếu chỉ định dịch vụ" → Phiếu mẫu
    const pm = await waitFor(() => btnNear(/^Tạo phiếu chỉ định dịch vụ$/i, /^phiếumẫu$/) || findBtn(/^phiếumẫu$/), 25000);
    if (!pm) throw new Error('không mở được cửa sổ "Tạo phiếu chỉ định dịch vụ" (không thấy nút "Phiếu mẫu")');
    await sleep(500);
    clickEl(pm);
    await waitFor(() => titleEl(/^Phiếu chỉ định mẫu$/i), 15000);
    await sleep(800);

    // Chọn dòng theo tên mẫu
    const want = norm(cfg.tplName);
    const find = () => inWindow(/^Phiếu chỉ định mẫu$/i, (p) => {
      const rows = tplRowsIn(p);
      return rows.length ? { rows, row: rows.find((r) => norm(r.textContent).includes(want)) } : null;
    });
    const got = await waitFor(find, 15000);
    if (!got) throw new Error('không thấy danh sách phiếu chỉ định mẫu');
    if (!got.row) throw new Error('không có phiếu mẫu tên "' + cfg.tplName + '". Hiện có: ' + got.rows.map((r) => clean(r.cells[0].textContent) || clean(r.textContent).slice(0, 30)).filter(Boolean).join(' · '));
    const cell = [...got.row.cells].find((c) => norm(c.textContent).includes(want)) || got.row.cells[0];
    clickEl(cell);
    await sleep(1200);
    const closeTpl = btnNear(/^Phiếu chỉ định mẫu$/i, /^đóng$/);
    if (!closeTpl) throw new Error('không thấy nút Đóng của cửa sổ phiếu mẫu');
    clickEl(closeTpl);
    await sleep(1000);

    // Lưu (có / không In)
    const reSave = cfg.inPhieu ? /^lưu&in\(f3\)$/ : /^lưu\(f4\)$/;
    const save = btnNear(/^Tạo phiếu chỉ định dịch vụ$/i, reSave) || findBtn(reSave);
    if (!save) throw new Error('không thấy nút ' + (cfg.inPhieu ? 'Lưu&In(F3)' : 'Lưu(F4)'));
    checkAbort();
    clickEl(save);
    const r = await waitAlert(/thành công/i, 60000);
    if (!r.ok) throw new Error('Chỉ định CLS không báo thành công: ' + r.msg);
    rep.push('Chỉ định CLS: ' + r.msg + (cfg.inPhieu ? ' (Chrome mở hộp In: bấm In/Hủy bằng tay rồi đóng tab in)' : ''));
    await sleep(1000);

    // Đóng cửa sổ chỉ định + phiếu KSK
    const closeCls = btnNear(/^Tạo phiếu chỉ định dịch vụ$/i, /^đóng$/);
    if (closeCls) { clickEl(closeCls); await sleep(900); }
    const closeKsk = nearBtn(findId('btn_ChiDinhCls') || cls, /^đóng$/);
    if (closeKsk) { clickEl(closeKsk); await sleep(900); } else rep.push('⚠ không thấy nút Đóng của phiếu KSK (đóng tay)');
  }

  // ───────────────────────────── Bước 3-4: Ký số phiếu CĐHA / Xét nghiệm ─────────────────────────────
  // Cột 2 của lưới có ảnh ca.png khi phiếu đã được ký số
  const signedRow = (r) => !!r.querySelector('img[src*="ca.png"]');
  const idOfRow = (r) => (([...r.cells].map((c) => clean(c.textContent)).find((t) => /^\d{9,}$/.test(t))) || rowKey(r));
  const gridRows = (gridId) => { const g = findId(gridId); return g ? [...g.querySelectorAll('tr.jqgrow')].filter(visible) : []; };
  const menuItem = () => {
    for (const e of findAll('span,a,li')) {
      if (!visible(e)) continue;
      if (e.children.length === 0 && /^thựchiệnkýsố$/.test(compact(e.textContent))) return e;
    }
    return null;
  };

  // Ký lần lượt các phiếu chưa ký trong một tab (CĐHA hoặc Xét nghiệm)
  async function signTab(tabId, gridId, label, rep) {
    const tab = findId(tabId);
    if (!tab) throw new Error('không thấy tab ' + label);
    clickEl(tab);
    await sleep(2500);
    await waitFor(() => gridRows(gridId).length, 8000);
    const all = gridRows(gridId);
    if (!all.length) { rep.push(label + ': không có phiếu'); return; }
    const seen = new Set();
    let ok = 0, skipped = 0, bad = 0;
    for (let guard = 0; guard < 40; guard++) {
      checkAbort();
      const row = gridRows(gridId).find((r) => !seen.has(idOfRow(r)));
      if (!row) break;
      const id = idOfRow(row);
      seen.add(id);
      if (signedRow(row)) { skipped++; continue; }
      say(label + ': ký phiếu ' + id + '…', 120000);
      const cell = [...row.cells].find((c) => clean(c.textContent) === id) || row.cells[row.cells.length - 1];
      clickEl(cell);
      await sleep(600);
      rightClick(cell);
      const mi = await waitFor(menuItem, 6000);
      if (!mi) { bad++; rep.push('⚠ ' + label + ' ' + id + ': không mở được menu chuột phải → Thực hiện ký số'); continue; }
      clickEl(mi);
      const r = await waitAlert(/thành công/i, 150000);
      if (r.ok) ok++; else { bad++; rep.push('⚠ ' + label + ' ' + id + ': ' + r.msg); }
      await sleep(1500);
    }
    rep.push(label + ': đã ký ' + ok + (skipped ? ', đã ký từ trước ' + skipped : '') + (bad ? ', LỖI ' + bad : '') + ' / ' + seen.size + ' phiếu');
    if (bad) throw new Error(label + ' có phiếu chưa ký được');
  }
  const stepCdha = (cfg, rep) => signTab('tabCDHATab', 'tabCDHAgrdCDHA', 'CĐHA', rep);
  const stepXn = (cfg, rep) => signTab('tabXetNghiemTab', 'tabXetNghiemgrdXetNghiem', 'Xét nghiệm', rep);

  // ───────────────────────────── Chạy cho 1 bệnh nhân / cả danh sách ─────────────────────────────
  const STEPS = [['kham', '1 Khám bệnh', stepKham], ['cls', '2 Chỉ định CLS', stepCls], ['cdha', '3 Ký CĐHA', stepCdha], ['xn', '4 Ký Xét nghiệm', stepXn]];
  let running = false;
  async function doPatient(cfg, who, want) {
    const rep = [];
    const signing = want.cdha || want.xn;
    try {
      if (signing) writeJSON(K.sign, { t: Date.now() }); // báo cho watcher e-Seal / trang SmartCA tự điền
      for (const [key, , fn] of STEPS) if (want[key]) await fn(cfg, rep);
      return { ok: true, rep };
    } catch (e) {
      rep.push('⛔ ' + e.message);
      console.error('[NVQS]', who, e);
      return { ok: false, rep };
    } finally {
      if (signing) GM_setValue(K.sign, '');
    }
  }
  const wantOf = (p) => ({ kham: !!p.kham, cls: !!p.cls, cdha: !!p.cdha, xn: !!p.xn });
  const needProf = () => {
    const p = curProf();
    if (!p) say('Chưa biết bác sĩ nào đang dùng: đăng nhập bằng nút 🔑 ở trang đăng nhập (hoặc chỉ khai 1 bác sĩ trong ⚙).', 10000);
    return p;
  };

  async function guarded(fn) {
    if (running) return say('Đang chạy, bấm ⏹ để dừng trước.', 4000);
    running = true; aborted = false;
    try { await fn(); } finally { running = false; GM_setValue(K.sign, ''); }
  }

  const runOne = () => guarded(async () => {
    const p = needProf(); if (!p) return;
    const cfg = loadCfg(), want = wantOf(p);
    const r = selectedRow();
    const who = r ? rowName(r) : '(bệnh nhân đang chọn)';
    if (!r && (want.kham || want.cls)) { say('Hãy click chọn một dòng bệnh nhân trong danh sách trước.', 6000); return; }
    const res = await doPatient(cfg, who, want);
    say([(res.ok ? '✅ ' : '⛔ ') + who + ' — ' + (p.label || p.hisUser)].concat(res.rep), res.ok ? 20000 : 60000);
    if (res.ok && r) { const d = new Set(readJSON(K.done, [])); d.add(rowKey(r) + '#' + (p.hisUser || '')); writeJSON(K.done, [...d]); }
  });

  const runAll = () => guarded(async () => {
    const p = needProf(); if (!p) return;
    const cfg = loadCfg(), want = wantOf(p);
    const names = STEPS.filter(([k]) => want[k]).map(([, n]) => n.replace(/^\d /, ''));
    if (!names.length) return say('Bác sĩ ' + (p.label || p.hisUser) + ' chưa được tick bước nào trong ⚙.', 8000);
    if (!confirm('Chạy lần lượt TẤT CẢ bệnh nhân đang hiện trong danh sách (bỏ qua người bác sĩ này đã làm xong)?\nBác sĩ: ' + (p.label || p.hisUser) + '\nMỗi người: ' + names.join(' → ') + '.\nGặp lỗi ở ai sẽ dừng lại ở người đó.')) return;
    const done = new Set(readJSON(K.done, []));
    const tag = '#' + (p.hisUser || '');
    let n = 0;
    while (!aborted) {
      if (!(await gotoListTab())) { say('Không thấy danh sách bệnh nhân, dừng.', 10000); break; }
      const r = listRows().find((x) => !done.has(rowKey(x) + tag));
      if (!r) { say('Đã hết bệnh nhân chưa làm (' + n + ' người vừa xong).', 15000); break; }
      const who = rowName(r), key = rowKey(r) + tag;
      say('(' + (n + 1) + ') ' + who + '…', 60000);
      if (!(await selectRow(r))) { say('⛔ Không chọn được dòng ' + who + ', dừng.', 20000); break; }
      const res = await doPatient(cfg, who, want);
      if (!res.ok) { say(['⛔ Dừng ở ' + who].concat(res.rep), 90000); break; }
      done.add(key); writeJSON(K.done, [...done]);
      n++;
      await gotoListTab();
      await sleep(1200);
    }
  });

  const runStep = (name) => guarded(async () => {
    const res = await doPatient(loadCfg(), name, { [name]: true });
    say([res.ok ? '✅ Xong bước ' + name : '⛔ Lỗi bước ' + name].concat(res.rep), res.ok ? 15000 : 60000);
  });

  // ───────────────────────────── Dò các phần tử (để báo lỗi chính xác) ─────────────────────────────
  function probe() {
    const rows = [
      ['Danh sách bệnh nhân (#grdDSBenhNhan)', () => !!gridEl() && listRows().length + ' dòng'],
      ['Nút Khám bệnh (#toolbarIdbtnExam)', () => !!findId('toolbarIdbtnExam')],
      ['Menu Khác → Nhập KSK >18', () => !!findId('toolbarIdbtnKHAC') && !!findAll('#toolbarIdbtnKSKTREN18TUOI a').find(visible)],
      ['Nút Chỉ định CLS (#btn_ChiDinhCls)', () => { const b = findId('btn_ChiDinhCls'); return !!b && visible(b); }],
      ['Cửa sổ Khám bệnh (Lưu & Đóng F4)', () => !!findBtn(/^lưu&đóng\(f4\)$/)],
      ['Cửa sổ Chỉ định (Phiếu mẫu)', () => !!findBtn(/^phiếumẫu$/)],
      ['Tab CĐHA / Xét nghiệm', () => !!findId('tabCDHATab') && !!findId('tabXetNghiemTab')],
      ['Phiếu CĐHA', () => { const r = gridRows('tabCDHAgrdCDHA'); return r.length + ' phiếu, đã ký ' + r.filter(signedRow).length; }],
      ['Phiếu Xét nghiệm', () => { const r = gridRows('tabXetNghiemgrdXetNghiem'); return r.length + ' phiếu, đã ký ' + r.filter(signedRow).length; }],
      ['Menu chuột phải: Thực hiện ký số', () => !!menuItem()],
      ['Hộp e-Seal (#btnConfirm)', () => { const b = findId('btnConfirm'); return !!b && visible(b); }],
      ['Bác sĩ đang dùng', () => { const p = curProf(); return p ? (p.label || p.hisUser) : false; }],
    ];
    const out = rows.map(([n, f]) => { let v; try { v = f(); } catch (e) { v = 'lỗi: ' + e.message; } return (v ? '✔ ' : '✘ ') + n + (typeof v === 'string' || typeof v === 'number' ? ' — ' + v : ''); });
    console.log('[NVQS dò]\n' + out.join('\n'));
    say(out, 30000);
  }

  // ───────────────────────────── Watcher hộp e-Seal ─────────────────────────────
  // Hộp e-Seal là iframe (func=../danhmuc/CA_LOGIN_FORM) dùng lại cho mọi lần ký → chỉ hành động khi đang hiện
  const signing = () => { const s = readJSON(K.sign, null); return !!s && Date.now() - s.t < SIGN_TTL; };
  setInterval(async () => {
    if (!signing()) return;
    for (const d of allDocs()) {
      const bc = d.getElementById('btnConfirm'), pw = d.getElementById('password');
      if (!bc || !pw || !visible(bc)) { if (bc) delete bc.dataset.nvqsDone; continue; }
      if (bc.dataset.nvqsDone) continue;
      bc.dataset.nvqsDone = '1';
      const prof = curProf();
      if (!prof) continue;
      const un = d.getElementById('username');
      if (un && visible(un) && prof.caUser && !clean(un.value)) setField(un, prof.caUser);
      if (prof.caPass && !pw.value) setField(pw, prof.caPass);
      await sleep(300);
      if (pw.value) bc.click(); // chưa có mật khẩu → để bạn tự nhập và bấm Xác nhận
    }
  }, 1000);

  // ───────────────────────────── Cài đặt ─────────────────────────────
  const PSTEPS = [['kham', '1 Khám bệnh'], ['cls', '2 Chỉ định CLS'], ['cdha', '3 Ký CĐHA'], ['xn', '4 Ký Xét nghiệm']];
  function openSettings() {
    if (document.getElementById('nvqsModal')) return;
    const cfg = loadCfg();
    const inp = (val, ph, type) => { const i = h('input', { type: type || 'text', placeholder: ph || '', autocomplete: 'off', style: 'width:100%;box-sizing:border-box;padding:3px 6px' }); i.value = val || ''; return i; };
    const close = () => { const m = document.getElementById('nvqsModal'); if (m) m.remove(); };

    // Danh sách bác sĩ: mỗi bác sĩ 1 dòng + các bước được giao (giống script cũ: ✖ xóa, + thêm)
    const pRows = [];
    const pBox = h('div', {});
    const addRow = (p = {}) => {
      const r = {
        label: inp(p.label, 'Tên hiển thị'), hisUser: inp(p.hisUser, 'Tên đăng nhập HIS'), hisPass: inp(p.hisPass, 'Mật khẩu HIS', 'password'),
        caUser: inp(p.caUser, 'Tài khoản CA'), caPass: inp(p.caPass, 'Mật khẩu CA', 'password'),
      };
      r.chks = PSTEPS.map(([k, t]) => {
        const c = h('input', { type: 'checkbox' });
        c.checked = k in p ? !!p[k] : (k === 'cdha' || k === 'xn'); // bác sĩ mới: mặc định chỉ ký
        return { k, el: c, node: h('label', { style: 'margin:0 10px 0 0;font-weight:400;white-space:nowrap' }, c, ' ' + t) };
      });
      r.row = h('div', { style: 'border:1px solid #ddd;border-radius:4px;padding:6px;margin:6px 0' },
        h('div', { style: 'display:grid;grid-template-columns:repeat(5,1fr) 40px;gap:6px' }, r.label, r.hisUser, r.hisPass, r.caUser, r.caPass,
          h('button', { type: 'button', class: 'btn btn-sm btn-default', title: 'Xoá bác sĩ này', onclick: () => { r.row.remove(); pRows.splice(pRows.indexOf(r), 1); } }, '✖')),
        h('div', { style: 'margin-top:4px' }, h('b', {}, 'Phụ trách: '), ...r.chks.map((c) => c.node)));
      pRows.push(r);
      pBox.appendChild(r.row);
    };
    const ps0 = getProfiles();
    ps0.forEach(addRow);
    if (!ps0.length) addRow();

    // Phần còn lại gói trong <details> (mặc định đóng) để hộp thoại không chiếm màn hình
    const g = {
      tplName: inp(cfg.tplName, 'Tên phiếu chỉ định mẫu (khớp một phần tên)'),
      icdCode: inp(cfg.icdCode, 'Mã ICD'), icdName: inp(cfg.icdName, 'Tên bệnh ICD'),
      chanDoan: inp(cfg.chanDoan, 'Chẩn đoán ban đầu'), lyDo: inp(cfg.lyDo, 'Lý do vào viện'), quaTrinh: inp(cfg.quaTrinh, 'Quá trình bệnh lý'),
      deptId: inp(cfg.deptId, 'Khoa value'), subId: inp(cfg.subId, 'Phòng value'),
    };
    const chIn = h('input', { type: 'checkbox' }); chIn.checked = !!cfg.inPhieu;
    const chOw = h('input', { type: 'checkbox' }); chOw.checked = !!cfg.overwrite;
    const lab = (t, el) => h('label', { style: 'display:block;margin:0' }, h('div', { style: 'font-weight:600;font-size:12px' }, t), el);
    const more = h('details', { style: 'margin-top:8px' },
      h('summary', { style: 'cursor:pointer;font-weight:700' }, 'Khám bệnh / Chỉ định CLS / Thiết lập phòng (chỉ cần cho bác sĩ có bước 1-2 hoặc đăng nhập tự động)'),
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-top:6px' },
        lab('Tên phiếu chỉ định mẫu', g.tplName), lab('Mã ICD', g.icdCode), lab('Tên bệnh ICD', g.icdName),
        lab('Chẩn đoán ban đầu', g.chanDoan), lab('Lý do vào viện', g.lyDo), lab('Quá trình bệnh lý', g.quaTrinh),
        lab('Khoa (value/id)', g.deptId), lab('Phòng (value/id)', g.subId)),
      h('label', { style: 'display:block;margin:4px 0 0;font-weight:400' }, chIn, ' In phiếu sau khi lưu CLS (Lưu&In F3 — Chrome mở hộp In, phải bấm tay)'),
      h('label', { style: 'display:block;margin:0;font-weight:400' }, chOw, ' Ghi đè cả ô đã có nội dung'));

    const box = h('div', { style: 'background:#fff;width:min(1000px,95vw);max-height:' + maxBoxH() + 'px;overflow-y:scroll;margin:auto;border-radius:6px;padding:16px;font-size:13px;color:#222' },
      h('h4', { style: 'margin:0 0 8px' }, '⚙ NVQS Auto — bác sĩ & cài đặt'),
      h('div', { style: 'color:#666;margin-bottom:4px' }, 'Mỗi bác sĩ: tên · tài khoản HIS · mật khẩu HIS · tài khoản CA · mật khẩu CA. Mật khẩu lưu dạng chữ thường trong Tampermonkey của máy này.'),
      pBox,
      h('button', { type: 'button', class: 'btn btn-sm btn-default', onclick: () => addRow() }, '+ Thêm bác sĩ'),
      more,
      h('div', { style: 'margin-top:12px;display:flex;gap:8px;justify-content:space-between' },
        h('button', { type: 'button', class: 'btn btn-sm btn-default', onclick: () => { if (confirm('Xoá danh sách bệnh nhân đã làm xong?')) { writeJSON(K.done, []); say('Đã xoá danh sách đã làm.', 4000); } } }, 'Xoá danh sách "đã làm"'),
        h('span', {},
          h('button', { type: 'button', class: 'btn btn-sm btn-default', onclick: close }, 'Đóng'), ' ',
          h('button', {
            type: 'button', class: 'btn btn-sm btn-primary',
            onclick: () => {
              const ps = pRows.map((r) => {
                const p = { label: r.label.value.trim(), hisUser: r.hisUser.value.trim(), hisPass: r.hisPass.value, caUser: r.caUser.value.trim(), caPass: r.caPass.value };
                r.chks.forEach((c) => { p[c.k] = c.el.checked; });
                return p;
              }).filter((p) => p.label || p.hisUser || p.caUser);
              writeJSON(K.profiles, ps);
              const c = loadCfg();
              Object.keys(g).forEach((k) => { c[k] = g[k].value.trim(); });
              c.inPhieu = chIn.checked; c.overwrite = chOw.checked;
              saveCfg(c); close(); say('Đã lưu cài đặt.', 3000);
              if (typeof rerender === 'function') rerender();
            },
          }, 'Lưu'))));
    document.body.appendChild(h('div', { id: 'nvqsModal', style: 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.45);z-index:2147483100;display:flex;overflow:auto;padding:20px 0;box-sizing:border-box' }, box));
  }

  // ───────────────────────────── Đăng nhập / Thiết lập phòng ─────────────────────────────
  let rerender = () => {};
  const getFlow = () => { const f = readJSON(K.flow, null); return f && Date.now() - f.t < FLOW_TTL ? f : null; };
  const setFlow = (stage) => writeJSON(K.flow, { stage, t: Date.now() });
  const clearFlow = () => GM_setValue(K.flow, '');

  function findLoginEls() {
    let u = document.getElementById('login-username'), pw = document.getElementById('login-password'), b = document.getElementById('btn-login');
    if (!pw) pw = document.querySelector('input[type=password]');
    if (!u && pw) { const f = pw.form || document; u = [...f.querySelectorAll('input')].find((i) => ['text', 'email', ''].includes((i.type || '').toLowerCase()) && i !== pw); }
    if (!b && pw) { const f = pw.form || document; b = [...f.querySelectorAll('button,input[type=submit],input[type=button],a')].find((x) => /đăng nhập|dang nhap|login/i.test((x.textContent || x.value || '').trim())) || f.querySelector('button[type=submit],input[type=submit]'); }
    return { u, pw, b };
  }
  function loginAs(p) {
    const { u, pw, b } = findLoginEls();
    if (!u || !pw || !b) return say('Không thấy ô đăng nhập của HIS');
    if (!p.hisUser || !p.hisPass) return say('Bác sĩ này thiếu tên đăng nhập / mật khẩu HIS (vào ⚙ Cài đặt)');
    setFlow('room');
    writeJSON(K.cur, { hisUser: p.hisUser });
    setField(u, p.hisUser); setField(pw, p.hisPass);
    b.click();
  }
  const setSelValue = (sel, v) => {
    if (![...sel.options].some((o) => o.value === String(v))) return false;
    sel.value = String(v); fire(sel, 'change');
    return true;
  };
  // Tên người dùng HIS của tài khoản đang đăng nhập (thanh "Người dùng: Nguyễn Văn A - LGG.xxx"), để báo lỗi quyền cho dễ nhận ra nhầm tài khoản
  function rememberHisName() {
    const cur = readJSON(K.cur, null);
    if (!cur || !cur.hisUser) return;
    const m = String(document.body.innerText || '').match(/Người dùng:\s*(.+?)\s+-\s+(\S+)/i);
    if (m) writeJSON(K.cur, Object.assign(cur, { hisName: m[1].trim(), hisAcc: m[2].trim() }));
  }
  // Trang NotAuthorized.jsp: dừng luồng tự động (không mở lại trang bị chặn) và nói rõ tài khoản nào thiếu quyền gì
  function initDenied() {
    if (!getFlow()) return; // thao tác tay: để nguyên thông báo của HIS
    const m = String(document.body ? document.body.innerText : '').match(/func=([^\s&]+)/);
    const fn = m ? m[1].replace(/^.*\//, '') : '';
    const what = /^NGT02K001_KB_MHC/.test(fn) ? 'màn Khám bệnh (' + fn + ')' : (fn || 'chức năng này');
    const cur = readJSON(K.cur, null) || {};
    const p = getProfiles().find((x) => x.hisUser === cur.hisUser);
    const acc = (cur.hisUser || 'Tài khoản đang đăng nhập') + (cur.hisName ? ' (tên trên HIS: ' + cur.hisName + ')' : '');
    const msg = ['⛔ HIS chặn: ' + acc + ' không có quyền mở ' + what + '.',
      'Kiểm tra "Tên đăng nhập HIS" của ' + (p ? '"' + (p.label || p.hisUser) + '"' : 'bác sĩ này') + ' trong ⚙: có thể đang nhập nhầm tài khoản của người khác. Nếu đúng tài khoản thì nhờ quản trị HIS cấp quyền.'];
    console.warn('[NVQS]', msg.join(' '));
    clearFlow();
    say(msg, 120000);
  }

  async function initSelDept() {
    bar([btn('⚙ Cài đặt', openSettings)]);
    rememberHisName();
    const f = getFlow();
    if (!f) return;
    if (f.stage === 'kb') { location.href = URL_KB; return; }
    if (f.stage !== 'room') return;
    const cfg = loadCfg();
    say('Thiết lập phòng: Khoa ' + cfg.deptId + ' / Phòng ' + cfg.subId + '…', 30000);
    const dept = await waitFor(() => { const s = document.getElementById('divSelectcboDEPT_ID'); return s && s.options.length > 1 && s; }, 20000);
    if (!dept) { clearFlow(); return say('Dừng: không thấy ô chọn Khoa'); }
    if (cfg.deptId && dept.value !== cfg.deptId && !setSelValue(dept, cfg.deptId)) { clearFlow(); return say('Dừng: Khoa value ' + cfg.deptId + ' không có trong danh sách', 20000); }
    const sub = document.getElementById('divSelectcboSUBDEPT_ID');
    if (cfg.subId) {
      const ok = await waitFor(() => sub && [...sub.options].some((o) => o.value === cfg.subId), 10000);
      if (!ok) { clearFlow(); return say('Dừng: Phòng value ' + cfg.subId + ' không có trong danh sách', 20000); }
      if (sub.value !== cfg.subId) setSelValue(sub, cfg.subId);
    }
    await sleep(1500); // chờ HIS ghi nhận Phòng trước khi bấm OK
    const okBtn = document.getElementById('divSelectbtnOK');
    if (!okBtn) { clearFlow(); return say('Dừng: không thấy nút Thiết lập phòng'); }
    setFlow('kb');
    okBtn.click();
  }

  function initKB() {
    const who = h('div', { style: 'font-size:12px;margin-bottom:2px' });
    rerender = () => {
      const p = curProf();
      who.textContent = p ? 'Bác sĩ: ' + (p.label || p.hisUser) + ' — ' + PSTEPS.filter(([k]) => p[k]).map(([, t]) => t.replace(/^\d /, '')).join(', ') : 'Chưa biết bác sĩ (đăng nhập bằng nút 🔑)';
    };
    rerender();
    bar([
      who,
      btn('▶ Bệnh nhân đang chọn', runOne, 'Chạy các bước được giao cho bác sĩ đang dùng, cho dòng bệnh nhân đang chọn'),
      btn('▶▶ Cả danh sách', runAll, 'Lần lượt từng bệnh nhân chưa làm trong danh sách đang hiện'),
      h('div', { style: 'margin-top:4px;font-size:12px;color:#555' }, 'Chạy riêng từng bước:'),
      ...STEPS.map(([k, t]) => btn(t, () => runStep(k))),
      h('div', { style: 'margin-top:4px' },
        btn('⏹', () => { aborted = true; GM_setValue(K.sign, ''); say('Đã dừng.', 4000); }, 'Dừng'),
        btn('🔍 Dò', probe, 'Kiểm tra script có thấy các nút/cửa sổ trên màn hình hiện tại'),
        btn('⚙', openSettings)),
    ]);
  }

  function initLogin() {
    GM_setValue(K.cur, ''); // đăng nhập tay thì chưa biết là bác sĩ nào
    const holder = bar([]);
    rerender = () => {
      const ps = getProfiles();
      holder.replaceChildren(
        h('div', { style: 'font-weight:700;margin-bottom:4px' }, 'NVQS Auto — đăng nhập nhanh'),
        ...ps.map((p) => h('div', {}, btn('🔑 ' + (p.label || p.hisUser), () => loginAs(p), 'Đăng nhập, Thiết lập phòng rồi mở trang Khám bệnh'),
          h('span', { style: 'color:#555;font-size:12px' }, PSTEPS.filter(([k]) => p[k]).map(([, t]) => t.replace(/^\d /, '')).join(', ') || 'chưa giao bước nào'))),
        btn('⚙ Bác sĩ & cài đặt', openSettings));
    };
    rerender();
  }

  async function initOther() {
    const f = getFlow();
    if (!f) return;
    if (f.stage === 'room') location.href = URL_SELDEPT;
    else if (f.stage === 'kb') location.href = URL_KB;
  }

  async function main() {
    if (IS_DENIED) return initDenied();
    if (IS_SEL) return initSelDept();
    if (IS_KB) return initKB();
    if (/\/login\/login\.jsp/i.test(location.pathname)) return initLogin();
    if (IS_LOGIN) {
      const e = await waitFor(() => { const x = findLoginEls(); return x.pw && x.u && x.b; }, 12000);
      return e ? initLogin() : initOther();
    }
    return initOther();
  }
  main();
})();
