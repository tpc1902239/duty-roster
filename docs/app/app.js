// 霧峰分隊勤務編排系統：在 Apps Script 網頁裡執行的主程式（由 Index.html 從 GitHub Pages 載入）。
// 後台函式用 window.api('函式名', ...參數) 呼叫，回傳 Promise。
(() => {
  const app = document.getElementById('app');
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const store = {
    get: k => { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { v === null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch (e) { /* 無痕視窗 */ } },
  };
  let me = null;   // {token, user, name, roles, perms}
  const isAdmin = () => me && me.roles.includes('管理員');
  // 各頁權限：'' 不可看、'看'、'改'。管理員全部都能改。舊的登入資料沒有 perms 就照角色換算（同 Auth.gs 的 permsFromRoles_）。
  const permOf = id => {
    if (isAdmin()) return '改';
    if (me.perms) return (id === 'otforecast' && !('otforecast' in me.perms) ? me.perms.overtime : me.perms[id]) || '';   // 舊的登入資料沒有超勤剩餘時數：跟停補休登記一樣
    const r = x => me.roles.includes(x);
    if (id === 'leave') return r('假表承辦') ? '改' : '';
    if (id === 'tables') return r('車輛承辦') || r('救護訓練承辦') ? '改' : '';
    return r('排班') && ['day', 'month', 'shiftdefs', 'items', 'colors', 'drill', 'water', 'overtime', 'otforecast'].includes(id) ? '改' : '看';
  };
  const canSee = id => !!permOf(id);
  const canEdit = id => permOf(id) === '改';
  const call = (fn, ...args) => api(fn, me.token, ...args).catch(e => {
    if (/登入已過期/.test(e.message)) { logout(); }
    throw e;
  });

  // ---------- 登入 ----------

  function loginForm(setup) {
    app.innerHTML = `<div class="card narrow">
      <h1>霧峰分隊勤務編排系統</h1>
      <div class="muted">${setup ? '第一次使用：請建立管理員帳號。' : '請登入。'}</div>
      <label class="f">帳號<input id="u" autocomplete="username"></label>
      ${setup ? '<label class="f">姓名<input id="n"></label>' : ''}
      <label class="f">密碼<input id="p" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}"></label>
      <div class="err" id="e"></div>
      <button id="go">${setup ? '建立並登入' : '登入'}</button></div>`;
    const go = () => {
      const u = app.querySelector('#u').value.trim(), p = app.querySelector('#p').value;
      const req = setup ? api('setupAdmin', u, app.querySelector('#n').value.trim(), p) : api('login', u, p);
      app.querySelector('#e').textContent = '';
      req.then(s => { me = s; store.set('me', JSON.stringify(s)); route(); })
         .catch(e => { app.querySelector('#e').textContent = e.message; });
    };
    app.querySelector('#go').onclick = go;
    app.querySelector('#p').onkeydown = e => { if (e.key === 'Enter') go(); };
  }

  function logout() {
    if (me) api('logout', me.token);
    me = null; store.set('me', null);
    loginForm(false);
  }

  // ---------- 外框 ----------

  // perm：這頁可以設權限；viewOnly：只有看（存檔區本身不能改，要「打開」到排班區改）
  const PAGES = [
    { id: 'day', name: '排班區', perm: true },
    { id: 'saves', name: '存檔區', perm: true, viewOnly: true },
    { id: 'month', name: '月班表', perm: true },
    { id: 'shiftdefs', name: '固定排班設定', perm: true },
    { id: 'items', name: '外勤項目設定', perm: true },
    { id: 'colors', name: '排班區顏色', perm: true },
    { id: 'staff', name: '編制人員', perm: true },
    { id: 'drill', name: '駕訓登記', perm: true },
    { id: 'water', name: '水源登記', perm: true },
    { id: 'overtime', name: '停補休登記', perm: true },
    { id: 'otforecast', name: '超勤剩餘時數', perm: true },
    { id: 'leave', name: '匯入假表', perm: true },
    { id: 'tables', name: '車輛／救護訓練', perm: true },
    { id: 'accounts', name: '帳號管理', show: isAdmin },
    { id: 'log', name: '操作紀錄', show: isAdmin },
    { id: 'password', name: '改密碼', show: () => true },
  ];
  const visible = p => (p.perm ? canSee(p.id) : p.show());

  function route(id) {
    window.onbeforeunload = null;
    const pages = PAGES.filter(visible);
    if (!pages.some(p => p.id === id)) id = (pages.find(p => p.id === 'month') || pages[0]).id;
    app.innerHTML = `<header><span class="brand">霧峰分隊勤務編排系統</span><nav>${
      pages.map(p => `<a data-p="${p.id}" class="${p.id === id ? 'on' : ''}">${p.name}</a>`).join('')
    }<a data-p="logout">登出</a></nav><span class="who">${esc(me.name)}${isAdmin() ? '（管理員）' : ''}</span></header><main id="main"></main>`;
    app.querySelectorAll('nav a').forEach(a => { a.onclick = () => (a.dataset.p === 'logout' ? logout() : route(a.dataset.p)); });
    ({ day: pageDay, saves: pageSaves, items: pageItems, colors: pageColors, month: pageMonth, shiftdefs: pageShiftDefs, staff: pageUnitStaff, drill: pageDrill, water: pageWater, overtime: pageOvertime, otforecast: pageOtForecast, leave: pageLeave, tables: pageTables, accounts: pageAccounts, log: pageLog, password: pagePassword })[id](document.getElementById('main'));
  }

  // ---------- 共用：月班表表格 ----------

  const WEEK = '日一二三四五六';
  // 番號依十位數分組上色（個位數＝幹部、1x、2x、3x、4x…），同 4.2 版月班表
  const grp = p => `g${Math.min(Math.floor(p.num / 10), 5)}`;
  const weekdayOf = (y, m, d) => WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const ym = v => v.split('-').map(Number);
  const nextMonth = () => { const t = new Date(Date.now() + 8 * 3600e3); t.setUTCDate(1); t.setUTCMonth(t.getUTCMonth() + 1); return t.toISOString().slice(0, 7); };

  /**
   * people:[{num,name}]、days:[{d, weekday, codes, away}]
   * opts.today：粗體的日；opts.mark(d, i) 回傳格子額外的 class；opts.title
   */
  // 固定欄寬，讓月班表和已排次數上下對齊：前兩欄（日、星期／標題）＋每人一欄
  // extra：右側欄的寬度（數字＝幾欄 28px；陣列＝每欄寬度）
  const rsW = extra => (Array.isArray(extra) ? extra : Array(extra).fill(28));
  const cols = (n, extra = 0) => `<colgroup><col style="width:24px"><col style="width:26px">${'<col style="width:24px">'.repeat(n)}${rsW(extra).map(w => `<col style="width:${w}px">`).join('')}</colgroup>`;
  // 月班表右邊「每天 A／B／宿 排了沒」的欄：固定在畫面右側
  const rsPos = (k, n) => `right:${rsW(n).slice(k + 1).reduce((a, b) => a + b, 0)}px`;
  const shiftStyle = (opts, c) => { const col = opts.color && opts.color(c); return col ? ` style="color:${esc(col)}"` : ''; };

  function rosterTable(y, m, people, days, opts = {}) {
    const nums = people.map(p => `<th class="${grp(p)}">${esc(p.num)}</th>`).join('');
    const names = people.map(p => `<th class="${grp(p)} name">${[...p.name].map(esc).join('<br>')}</th>`).join('');
    const body = days.map(day => {
      const w = weekdayOf(y, m, day.d);
      return `<tr class="${day.d === opts.today ? 'today' : ''}"><td>${day.d}</td><td class="${w === '六' || w === '日' ? 'wkend' : ''}">${w}</td>` +
        day.codes.map((c, i) => (day.away[i]
          ? `<td class="off" data-d="${day.d}" data-i="${i}">—</td>`
          : `<td class="${grp(people[i])} ${opts.mark ? opts.mark(day.d, i) : ''} ${opts.shift && opts.shift(c) ? 'shift' : ''}"${shiftStyle(opts, c)} data-d="${day.d}" data-i="${i}">${esc(c)}</td>`)).join('') +
        (opts.right ? opts.right.heads.map((h, k) => opts.right.cell(day.d, k)).join('') : '') + '</tr>';
    }).join('');
    const R = opts.right ? opts.right.heads : [];
    return `<h2>${opts.title || `${y}年${m}月班表`}</h2><div class="scroll${opts.grid ? ' gridwrap' : ''}"><table class="roster${opts.grid ? ' grid' : ''}">${opts.grid ? cols(people.length, opts.right.widths || R.length) : ''}
      <tr><th rowspan="2">日</th><th rowspan="2">星期</th>${nums}${R.map((h, k) => `<th rowspan="2" class="rs" style="${rsPos(k, opts.right.widths || R.length)}">${esc(h)}</th>`).join('')}</tr><tr>${names}</tr>${body}</table></div>`;
  }

  // ---------- 月班表（檢視、填固定排班） ----------

  // 「已排次數」分組：名稱去掉尾巴的數字（A1、A2 → A；B1 → B），有「宿」的都算宿，同 4.2 版月班表下方
  const group = name => (/宿/.test(name) ? '宿' : (name.replace(/\d+$/, '') || name));
  const GROUP_ORDER = ['宿', 'A', 'B'];

  function pageMonth(main) {
    const edit = canEdit('month');
    main.classList.add('wide');
    main.innerHTML = `<h1>月班表</h1>
      <div class="muted">${edit ? '用法跟 Excel 一樣：點格子或拖曳選範圍，直接打字、Delete 清除、Ctrl+C／Ctrl+V 複製貼上（可以從 Excel 貼一整塊），方向鍵移動；雙擊格子跳出固定排班選單。黑格不能改。改完按「儲存」。'
        : '只能檢視；可以選取後 Ctrl+C 複製。'}</div>
      <div class="card bar"><input type="month" id="mon"> <button class="plain" id="go">重新整理</button>
        ${edit ? '<button id="save" disabled>儲存</button> <button class="plain" id="undo" disabled>放棄修改</button> <button class="plain" id="addp">新增人員欄</button>' : ''}
        <span id="msg" class="muted"></span></div>
      <div class="card" id="addbox" hidden></div>
      <div class="card" id="out" hidden></div><div class="card statsbar" id="stats" hidden></div><div id="pick" class="picker" hidden></div>`;
    const $ = s => main.querySelector(s);
    $('#mon').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    let data = null, defs = [], before = {}, baseMonth = 0, pending = {};   // pending['d|姓名'] = code
    let sel = null, dragging = false;   // sel = {d0, i0, d1, i1}：選取範圍（d 是日、i 是第幾個人）
    const key = (d, i) => d + '|' + data.people[i].name;
    const orig = (d, i) => data.days[d - 1].codes[i];
    const codeAt = (d, i) => (key(d, i) in pending ? pending[key(d, i)] : orig(d, i));
    const isAway = (d, i) => data.days[d - 1].away[i];
    const names = () => defs.map(x => x.name);
    const colorOf = c => { const df = defs.find(x => x.name === c); return (df && df.color) || ''; };
    // 右邊每天的固定班（休息類不列）：排了顯示番號、沒排標紅底、排到兩個人以上標橘底
    const rightDefs = () => defs.filter(x => x.kind !== '休息').map(x => x.name);
    // 最右邊兩欄：幹部（番號個位數）、隊員的「上班（長休息）」人數
    const COUNT_HEADS = ['幹部', '隊員'];
    const heads = () => rightDefs().concat(COUNT_HEADS);
    const widths = () => rightDefs().map(() => 28).concat(COUNT_HEADS.map(() => 40));
    const onDuty = (d, i) => { const c = codeAt(d, i); return !isAway(d, i) && (c === '' || names().includes(c) || (data.onCodes || ['外']).includes(c)); };
    // 職稱（編制人員）：人數欄只算警消；替代役、實習生不算 A／B／宿次數
    const tt = p => titleOf({ num: p.num, title: (data.titles || {})[p.name] });
    const police = p => !['實習生', '實務生'].includes(tt(p)) && !tt(p).startsWith('替代役');
    const noShift = p => tt(p) === '實習生' || tt(p).startsWith('替代役');
    const countCell = (d, k) => {
      const cadre = k === 0, longs = defs.filter(x => x.kind === '休息').map(x => x.name);
      let on = 0, lng = 0;
      data.people.forEach((p, i) => { if ((Number(p.num) < 10) !== cadre || !police(p) || !onDuty(d, i)) return; on++; if (longs.includes(codeAt(d, i))) lng++; });
      return `<td class="rs cnt" style="${rsPos(rightDefs().length + k, widths())}" data-rs="${d}" title="${COUNT_HEADS[k]}上班人數（只算警消；括號＝長休息）">${on}(${lng})</td>`;
    };
    const rightCell = (d, k) => {
      if (k >= rightDefs().length) return countCell(d, k - rightDefs().length);
      const nm = rightDefs()[k], who = data.people.filter((p, i) => !isAway(d, i) && codeAt(d, i) === nm).map(p => p.num);
      return `<td class="rs ${who.length ? (who.length > 1 ? 'dup' : 'ok') : 'miss'}" style="${rsPos(k, widths())}" data-rs="${d}" title="${esc(nm)}">${esc(who.join('.'))}</td>`;
    };
    const drawRight = d => {
      const tr = $(`#out td[data-d="${d}"]`).parentNode;
      tr.querySelectorAll('td.rs').forEach(x => x.remove());
      tr.insertAdjacentHTML('beforeend', heads().map((h, k) => rightCell(d, k)).join(''));
    };
    const td = (d, i) => $(`#out td[data-d="${d}"][data-i="${i}"]`);
    const nDays = () => data.days.length, nPeople = () => data.people.length;

    const refreshButtons = () => {
      const n = Object.keys(pending).length;
      if (edit) { $('#save').disabled = $('#undo').disabled = !n; $('#save').textContent = n ? `儲存（${n} 格）` : '儲存'; }
      if (!$('#stats').hidden) drawStats();
    };
    // 只改那一格，不重畫整張表（畫面才不會跳回左邊）
    const setCell = (d, i, code) => {
      if (!edit || isAway(d, i)) return false;
      code = String(code ?? '').trim();
      if (code === orig(d, i)) delete pending[key(d, i)]; else pending[key(d, i)] = code;
      const c = td(d, i);
      c.textContent = code;
      c.classList.toggle('changed', key(d, i) in pending);
      c.classList.toggle('shift', names().includes(code));
      c.style.color = colorOf(code);
      drawRight(d);
      return true;
    };
    const draw = () => {
      const [y, m] = ym($('#mon').value);
      const wrap = $('#out .scroll'), left = wrap ? wrap.scrollLeft : 0, top = wrap ? wrap.scrollTop : 0;
      const days = data.days.map(day => Object.assign({}, day, { codes: day.codes.map((c, i) => codeAt(day.d, i)) }));
      $('#out').innerHTML = rosterTable(y, m, data.people, days, {
        grid: true, mark: (d, i) => (key(d, i) in pending ? 'changed' : ''), shift: c => names().includes(c), color: colorOf,
        right: { heads: heads(), widths: widths(), cell: rightCell } });
      const w = $('#out .scroll');
      w.tabIndex = 0; w.scrollLeft = left; w.scrollTop = top;
      // 月班表左右捲動時，下面的已排次數跟著捲，欄位才會對齊
      w.onscroll = () => { const s2 = $('#stats .scroll'); if (s2) s2.scrollLeft = w.scrollLeft; };
      paintSel(); refreshButtons();
    };

    // ---- 選取 ----
    const range = () => sel && { da: Math.min(sel.d0, sel.d1), db: Math.max(sel.d0, sel.d1), ia: Math.min(sel.i0, sel.i1), ib: Math.max(sel.i0, sel.i1) };
    const paintSel = () => {
      main.querySelectorAll('#out td.sel, #out td.cur').forEach(c => c.classList.remove('sel', 'cur'));
      const r = range(); if (!r) return;
      for (let d = r.da; d <= r.db; d++) for (let i = r.ia; i <= r.ib; i++) td(d, i).classList.add('sel');
      const cur = td(sel.d1, sel.i1); cur.classList.add('cur');
      cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    const cellOf = e => { const c = e.target.closest('#out td[data-d]'); return c && { d: Number(c.dataset.d), i: Number(c.dataset.i) }; };
    const eachSel = fn => { const r = range(); for (let d = r.da; d <= r.db; d++) for (let i = r.ia; i <= r.ib; i++) fn(d, i); };

    // ---- 打字編輯 ----
    let editing = null;
    const startEdit = (text) => {
      if (!edit || !sel || isAway(sel.d1, sel.i1)) return;
      const { d1: d, i1: i } = sel, c = td(d, i);
      c.innerHTML = '<input class="cell">';
      const inp = c.firstChild;
      inp.value = text ?? codeAt(d, i);
      inp.focus();
      editing = { d, i, inp };
      const done = (save, move) => {
        if (!editing) return;
        editing = null;
        if (!save || !setCell(d, i, inp.value)) c.textContent = codeAt(d, i);
        if (save) refreshButtons();
        if (move) { sel = { d0: Math.min(d + 1, nDays()), i0: i, d1: Math.min(d + 1, nDays()), i1: i }; }
        paintSel(); $('#out .scroll').focus({ preventScroll: true });
      };
      inp.onkeydown = e => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); done(true, true); }
        else if (e.key === 'Escape') done(false);
        else if (e.key === 'Tab') { e.preventDefault(); done(true); move(0, e.shiftKey ? -1 : 1, false); }
      };
      inp.onblur = () => done(true);
    };
    const move = (dd, di, extend) => {
      if (!sel) return;
      const d1 = Math.max(1, Math.min(nDays(), sel.d1 + dd)), i1 = Math.max(0, Math.min(nPeople() - 1, sel.i1 + di));
      sel = extend ? Object.assign(sel, { d1, i1 }) : { d0: d1, i0: i1, d1, i1 };
      paintSel();
    };

    // ---- 固定排班選單（雙擊） ----
    const picker = (d, i) => {
      if (!edit || isAway(d, i)) return;
      const rest = new Set(defs.filter(x => x.kind === '休息').map(x => x.name));   // 休息類（長）可以好幾個人
      const used = new Set(data.people.map((p, j) => (j === i ? '' : codeAt(d, j))).filter(c => !rest.has(c)));   // 同一天別人已經選的
      const pick = $('#pick'), r = td(d, i).getBoundingClientRect();
      pick.innerHTML = `<div class="muted">${d} 日 ${esc(data.people[i].name)}</div>` +
        (defs.length ? names().map(c => `<button class="plain" data-c="${esc(c)}" ${used.has(c) ? 'disabled title="這天已經有人選了"' : ''}>${esc(c)}</button>`).join('')
          : '<div class="muted">還沒有固定排班設定</div>') + '<button class="plain" data-c="">清除</button>';
      pick.style.left = Math.min(r.left + scrollX, innerWidth - 260) + 'px';
      pick.style.top = r.bottom + scrollY + 4 + 'px';
      pick.hidden = false;
      pick.onclick = e2 => {
        const b = e2.target.closest('button'); if (!b || b.disabled) return;
        setCell(d, i, b.dataset.c); refreshButtons(); pick.hidden = true; $('#out .scroll').focus({ preventScroll: true });
      };
    };

    $('#out').addEventListener('mousedown', e => {
      if (e.target.closest('input')) return;
      const c = cellOf(e); if (!c) return;
      e.preventDefault();
      $('#out .scroll').focus({ preventScroll: true });
      sel = e.shiftKey && sel ? Object.assign(sel, { d1: c.d, i1: c.i }) : { d0: c.d, i0: c.i, d1: c.d, i1: c.i };
      dragging = true; paintSel();
    });
    $('#out').addEventListener('mouseover', e => {
      if (!dragging) return;
      const c = cellOf(e); if (!c) return;
      Object.assign(sel, { d1: c.d, i1: c.i }); paintSel();
    });
    const up = () => { dragging = false; };
    $('#out').addEventListener('dblclick', e => { const c = cellOf(e); if (c) picker(c.d, c.i); });
    $('#out').addEventListener('keydown', e => {
      if (!sel || editing) return;
      const k = e.key, ctrl = e.ctrlKey || e.metaKey;
      const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (arrows[k]) { e.preventDefault(); move(...arrows[k], e.shiftKey); }
      else if (k === 'Tab') { e.preventDefault(); move(0, e.shiftKey ? -1 : 1, false); }
      else if (k === 'Enter') { e.preventDefault(); move(e.shiftKey ? -1 : 1, 0, false); }
      else if (k === 'F2') { e.preventDefault(); startEdit(); }
      else if ((k === 'Delete' || k === 'Backspace') && edit) { e.preventDefault(); eachSel((d, i) => setCell(d, i, '')); refreshButtons(); }
      else if (k === 'Escape') { $('#pick').hidden = true; }
      else if (k.length === 1 && !ctrl && !e.altKey && edit) { e.preventDefault(); startEdit(k); }
    });
    // 中文輸入法打字時 keydown 拿不到字，用 compositionstart 先開輸入框
    $('#out').addEventListener('compositionstart', () => { if (!editing && sel && edit) startEdit(''); });
    const onCopy = e => {
      if (!main.isConnected) return document.removeEventListener('copy', onCopy);
      if (!sel || editing || !main.querySelector('#out .scroll:focus')) return;
      const r = range(), rows = [];
      for (let d = r.da; d <= r.db; d++) { const row = []; for (let i = r.ia; i <= r.ib; i++) row.push(isAway(d, i) ? '' : codeAt(d, i)); rows.push(row.join('\t')); }
      e.clipboardData.setData('text/plain', rows.join('\n'));
      e.preventDefault();
      $('#msg').textContent = `已複製 ${(r.db - r.da + 1) * (r.ib - r.ia + 1)} 格。`;
    };
    const onPaste = e => {
      if (!main.isConnected) return document.removeEventListener('paste', onPaste);
      if (!edit || !sel || editing || !main.querySelector('#out .scroll:focus')) return;
      e.preventDefault();
      const text = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n$/, '');
      const block = text.split('\n').map(r => r.split('\t'));
      const r = range();
      let n = 0, skip = 0;
      if (block.length === 1 && block[0].length === 1) {   // 一格貼到整個選取範圍
        eachSel((d, i) => { setCell(d, i, block[0][0]) ? n++ : skip++; });
      } else {
        block.forEach((row, a) => row.forEach((v, b) => {
          const d = r.da + a, i = r.ia + b;
          if (d > nDays() || i >= nPeople()) return;
          setCell(d, i, v) ? n++ : skip++;
        }));
        sel = { d0: r.da, i0: r.ia, d1: Math.min(nDays(), r.da + block.length - 1), i1: Math.min(nPeople() - 1, r.ia + Math.max(...block.map(x => x.length)) - 1) };
        paintSel();
      }
      refreshButtons();
      $('#msg').textContent = `已貼上 ${n} 格` + (skip ? `，黑格 ${skip} 格沒有改。` : '。');
    };
    const close = e => {   // 換頁後這頁的元素就不在了，順便拿掉監聽
      if (!main.isConnected) { document.removeEventListener('click', close); document.removeEventListener('mouseup', up); return; }
      if (!e.target.closest('#pick, #out td')) $('#pick').hidden = true;
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('paste', onPaste);
    document.addEventListener('click', close);
    document.addEventListener('mouseup', up);

    // ---- 已排次數：當月（含還沒儲存的修改）＋全年累計，欄位跟月班表一樣 ----
    const drawStats = () => {
      const counted = defs.filter(x => x.kind !== '休息').map(x => x.name);
      const groups = [...new Set(GROUP_ORDER.concat(counted.map(group)))];
      const now = data.people.map(() => ({}));
      data.days.forEach(day => data.people.forEach((p, i) => {
        const c = codeAt(day.d, i);
        if (counted.includes(c)) now[i][group(c)] = (now[i][group(c)] || 0) + 1;
      }));
      const total = data.people.map((p, i) => {
        const t = Object.assign({}, now[i]);
        Object.entries(before[p.name] || {}).forEach(([c, n]) => { t[group(c)] = (t[group(c)] || 0) + n; });
        return t;
      });
      const rows = (label, arr, cls) => groups.map((g, k) => `<tr class="${k ? '' : cls}">${k ? '' : `<th rowspan="${groups.length}" class="lbl">${label}</th>`}<th>${esc(g)}</th>` +
        data.people.map((p, i) => `<td class="${grp(p)}">${noShift(p) ? '' : arr[i][g] || ''}</td>`).join('') + '</tr>').join('');
      const extra = heads().length, pad = extra ? `<td colspan="${extra}"></td>` : '';
      $('#stats').innerHTML = `<div class="scroll"><table class="roster grid stats">${cols(data.people.length, widths())}
        <tr><th colspan="2" class="lbl">已排次數</th>${data.people.map(p => `<th class="${grp(p)}">${esc(p.num)}</th>`).join('')}${pad}</tr>
        ${rows('當月', now, 'top').replace(/<\/tr>/g, pad + '</tr>')}${rows('全年<br>累計', total, 'top').replace(/<\/tr>/g, pad + '</tr>')}</table></div>`;
      const w = $('#out .scroll'); if (w) $('#stats .scroll').scrollLeft = w.scrollLeft;
    };

    const load = (done = '') => {
      const [y, m] = ym($('#mon').value);
      $('#msg').textContent = '讀取中…'; pending = {}; sel = null;
      Promise.all([call('getMonth', y, m), call('getShiftDefs'), call('getShiftCounts', y, m)]).then(([d, sd, sc]) => {
        data = d; defs = sd.defs; before = sc.before; baseMonth = sc.baseMonth || 0;
        if (!d.exists) { $('#out').hidden = $('#stats').hidden = true; $('#msg').textContent = `${y} 年 ${m} 月還沒有月班表，請先匯入假表。`; return; }
        $('#msg').textContent = done; $('#out').hidden = $('#stats').hidden = false; draw();
      }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    $('#go').onclick = () => {
      if (Object.keys(pending).length && !confirm('還有沒儲存的修改，重新整理會放棄，確定嗎？')) return;
      load();
    };
    $('#mon').onchange = () => { $('#addbox').hidden = true; load(); };
    if (edit) {
      // 月中新來的人：在現有月班表加一欄，不用重新匯入假表，其他格子都不動
      $('#addp').onclick = () => {
        const box = $('#addbox');
        if (!box.hidden) { box.hidden = true; return; }
        if (!data || !data.exists) { $('#msg').textContent = '這個月還沒有月班表，請先匯入假表。'; return; }
        if (Object.keys(pending).length) { $('#msg').textContent = '請先儲存或放棄目前的修改，再新增人員。'; return; }
        const [y, m] = ym($('#mon').value);
        const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).split('-').map(Number);
        const from = today[0] === y && today[1] === m ? today[2] : 1;
        box.hidden = false; box.innerHTML = '<div class="muted">讀取編制人員中…</div>';
        call('getUnitStaff').then(r => {
          const have = new Set(data.people.map(p => p.name));
          const list = r.staff.filter(p => !have.has(p.name) && p.status !== '不在隊').sort((a, b) => a.num - b.num);
          if (!list.length) { box.innerHTML = `<div class="muted">編制人員裡的人都已經在 ${m} 月月班表了。新來的人請先到「編制人員」頁新增（姓名、番號），再回來按這個按鈕。</div>`; return; }
          box.innerHTML = `<h2>新增人員到 ${y} 年 ${m} 月月班表</h2>
            <div class="muted">在現有月班表照番號順序插入一欄，其他人的格子（A／B／宿、假）完全不動。到隊日以前的格子會塗黑（不在隊），到隊日起空白可以排班。<br>
              名單是「編制人員」裡、還不在這個月月班表的人。下個月的月班表如果已經建好，要切到下個月再加一次。</div>
            <p><label>人員 <select id="ap">${list.map(p => `<option value="${esc(p.name)}">${esc(p.num)} ${esc(p.name)}</option>`).join('')}</select></label>
              <label>從 <input id="af" type="number" min="1" max="${data.days.length}" value="${from}" style="width:4em"> 號起在隊</label>
              <button id="aok">確認新增</button> <button class="plain" id="ano">取消</button> <span id="amsg" class="muted"></span></p>`;
          box.querySelector('#ano').onclick = () => { box.hidden = true; };
          box.querySelector('#aok').onclick = () => {
            const name = box.querySelector('#ap').value, f = Number(box.querySelector('#af').value);
            if (!(f >= 1 && f <= data.days.length)) { box.querySelector('#amsg').textContent = `請填 1～${data.days.length}`; return; }
            if (!confirm(`把 ${name} 加進 ${m} 月月班表，${f > 1 ? `1～${f - 1} 號塗黑，` : ''}${f} 號起可以排班。確定嗎？`)) return;
            box.querySelector('#aok').disabled = true; box.querySelector('#amsg').textContent = '新增中…';
            call('addMonthPerson', y, m, name, f, data.version)
              .then(x => { box.hidden = true; load(`已新增 ${x.num} ${x.name}（${x.from} 號起在隊），現在可以幫他排 A／B／宿。`); })
              .catch(e => { box.querySelector('#amsg').textContent = '錯誤：' + e.message; box.querySelector('#aok').disabled = false; });
          };
        }).catch(e => { box.innerHTML = '<div class="err">錯誤：' + esc(e.message) + '</div>'; });
      };
      $('#undo').onclick = () => { pending = {}; draw(); };
      $('#save').onclick = () => {
        const [y, m] = ym($('#mon').value);
        const changes = Object.entries(pending).map(([k, code]) => { const [d, name] = k.split('|'); return { d: Number(d), name, code }; });
        $('#msg').textContent = '儲存中…';
        call('saveShifts', y, m, changes, data.version)
          .then(r => load(`已儲存 ${r.saved} 格。`))
          .catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
      };
    }
    load();
  }

  // ---------- 存檔區（同 4.2 版：這個月每天存檔的排班一次列出來） ----------

  function pageSaves(main) {
    main.classList.add('wide');
    main.innerHTML = `<h1>存檔區</h1>
      <div class="muted">這個月每一天存過檔的排班，由上往下排。按日期旁的「打開」會到排班區打開那一天（可以修改、異動）。</div>
      <div class="card bar"><input type="month" id="mon"> <span id="jump"></span> <span id="msg" class="muted"></span></div>
      <div id="list"></div>`;
    const $ = s => main.querySelector(s);
    $('#mon').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    const groupOf = r => (['值班', '一救', '二救', '休息'].includes(r.type) ? r.type : '外勤');
    const load = () => {
      const [y, m] = ym($('#mon').value);
      $('#msg').textContent = '讀取中…'; $('#list').innerHTML = ''; $('#jump').innerHTML = '';
      Promise.all([call('getSaveMonth', y, m), call('getColors').then(r => r.colors).catch(() => ({}))]).then(([r, C]) => {
        $('#msg').textContent = r.days.length ? `共 ${r.days.length} 天` : '這個月還沒有存檔。';
        const bg = c => (c ? ` style="background:${esc(c)};color:#1f2328"` : '');
        $('#jump').innerHTML = r.days.map(x => `<a href="#d${x.d}" class="dayjump">${x.d}</a>`).join(' ');
        $('#list').innerHTML = r.days.map(x => {
          const date = `${y}-${String(m).padStart(2, '0')}-${String(x.d).padStart(2, '0')}`;
          const w = WEEK[new Date(date + 'T12:00:00+08:00').getDay()];
          return `<div class="card saveday" id="d${x.d}"><div class="savehead"><b>${m}/${x.d}（${w}）</b>
              <span class="muted">${esc(x.savedBy)} ${esc(x.savedAt)}</span> ${canSee('day') ? `<button class="plain" data-open="${date}">打開</button>` : ''}</div>
            <div class="scroll"><table class="savegrid"><tr><th></th>${HOURS.map(h => `<th>${h}</th>`).join('')}</tr>` +
            x.rows.map(rw => `<tr><th class="lbl"${bg(C['列:' + groupOf(rw)])}>${esc(rw.label)}</th>${HOURS.map((h, i) => `<td>${esc(rw.cells[i] || '')}</td>`).join('')}</tr>`).join('') +
            `</table></div>
            <div class="savefoot">車輛保養：${esc((x.car || []).join('.'))}　二替：${esc((x.sub || []).join('.'))}${x.memo ? `<div class="memo">${esc(x.memo)}</div>` : ''}</div></div>`;
        }).join('');
      }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    $('#mon').onchange = load;
    $('#list').onclick = e => {
      const b = e.target.closest('[data-open]'); if (!b) return;
      const all = dayDrafts(); all.last = b.dataset.open; dayDrafts(all);
      route('day');
    };
    load();
  }

  // ---------- 駕訓登記 ----------

  const DRILL_MAX = 4;
  const drillDone = r => r.dates.slice(0, r.need).filter(Boolean).length >= r.need;

  // ---------- 水源登記 ----------
  // 每年一張：梯次、上半年／下半年的日期和檢查人員。排班區存檔時，外勤「水源第1-1梯」會自動把那半年的日期和人員寫進來。
  const waterHalf = date => (Number(date.slice(5, 7)) <= 6 ? 'h1' : 'h2');
  const dayLabel = date => Number(date.slice(5, 7)) + '月' + Number(date.slice(8, 10)) + '日';

  function pageWater(main) {
    const edit = canEdit('water');
    main.innerHTML = `<h1>水源登記</h1>
      <div class="muted">每個梯次上半年、下半年各做一次。排班區排了外勤「水源」並存檔，那個梯次這半年的日期和檢查人員會自動填上；從排班區刪掉或改掉，也會跟著清掉。這裡也可以手動改、新增梯次。</div>
      <div class="card bar"><label>年度 <input id="yr" type="number" min="2020" max="2100" style="width:80px"></label>
        ${edit ? '<button id="save">儲存</button>' : ''} <span id="msg" class="muted"></span></div>
      <div class="card"><div class="scroll" id="list"></div>
        ${edit ? '<p><input id="nb" placeholder="新梯次，例如 14-1" size="14"> <button class="plain" id="addb">＋ 新增梯次</button></p>' : ''}</div>`;
    const $ = s => main.querySelector(s);
    $('#yr').value = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
    let rows = [], version = 0;
    const dis = edit ? '' : 'disabled';
    const cell = (r, k, ph, size) => `<td class="${r[k.replace('p', 'h')] ? 'done' : ''}"><input class="${k}" value="${esc(r[k])}" size="${size}" placeholder="${ph}" ${dis}></td>`;
    const draw = () => {
      $('#list').innerHTML = `<table class="defs water"><tr><th rowspan="2">梯次</th><th colspan="2">上半年</th><th colspan="2">下半年</th>${edit ? '<th rowspan="2"></th>' : ''}</tr>
        <tr><th>日期</th><th>檢查人員</th><th>日期</th><th>檢查人員</th></tr>${rows.map((r, k) => `<tr data-k="${k}">
        <td><b>${esc(r.batch)}</b></td>${cell(r, 'h1', '例如 3月5日', 8)}${cell(r, 'p1', '番號', 10)}${cell(r, 'h2', '例如 9月5日', 8)}${cell(r, 'p2', '番號', 10)}
        ${edit ? `<td>${r.h1 || r.h2 ? '' : '<button class="plain del">刪除</button>'}</td>` : ''}</tr>`).join('')}</table>
        <div class="muted" style="margin-top:6px">上半年已做 ${rows.filter(r => r.h1).length}／${rows.length}，下半年已做 ${rows.filter(r => r.h2).length}／${rows.length}。綠色＝已做。</div>`;
    };
    const read = () => main.querySelectorAll('tr[data-k]').forEach(tr => {
      const r = rows[Number(tr.dataset.k)];
      ['h1', 'p1', 'h2', 'p2'].forEach(k => { r[k] = tr.querySelector('.' + k).value.trim(); });
    });
    const load = (done = '') => call('getWater', Number($('#yr').value)).then(x => {
      rows = x.rows; version = x.version; draw(); $('#msg').textContent = done;
    }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    $('#yr').onchange = () => load();
    if (edit) {
      $('#list').addEventListener('input', () => { read(); $('#msg').textContent = '尚未儲存'; });
      $('#list').onclick = e => {
        const b = e.target.closest('.del'); if (!b) return;
        read(); rows.splice(Number(b.closest('tr').dataset.k), 1); draw(); $('#msg').textContent = '尚未儲存';
      };
      $('#addb').onclick = () => {
        const b = $('#nb').value.trim(); if (!b) return;
        read();
        if (rows.some(r => r.batch === b)) { $('#msg').textContent = '已經有梯次 ' + b; return; }
        rows.push({ batch: b, h1: '', p1: '', h2: '', p2: '' }); $('#nb').value = ''; draw(); $('#msg').textContent = '尚未儲存';
      };
      $('#save').onclick = () => {
        read(); $('#msg').textContent = '儲存中…';
        call('saveWater', Number($('#yr').value), rows, version).then(x => load(`已儲存 ${x.count} 個梯次。`))
          .catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
      };
    }
    load();
  }

  function pageDrill(main) {
    const edit = canEdit('drill');
    main.innerHTML = `<h1>駕訓登記</h1>
      <div class="muted">名單是編制人員（幹部不用駕訓，不列）。應訓幾小時就有幾格，每格打一個日期；排班區存檔時，駕訓的學員（同一時段第二人）會自動填進下一個空格，手動打的不會被蓋掉。應訓時數下個月會沿用。修改後會自動存檔。</div>
      <div class="card bar"><input type="month" id="mon"> <span id="msg" class="muted"></span></div>
      <div class="card"><div class="scroll" id="list"></div></div>`;
    const $ = s => main.querySelector(s);
    $('#mon').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    let rows = [], version = 0, dirty = false, saving = null, again = false;
    const setDirty = v => { dirty = v; };
    // 修改即存檔：存檔中又改了，等這次存完再存一次；別人先存過（版本不同）就重新讀取
    const save = () => {
      if (saving) { again = true; return; }
      const [y, m] = ym($('#mon').value);
      $('#msg').textContent = '存檔中…';
      saving = call('saveDrill', y, m, rows, version).then(r => {
        version = r.version; saving = null;
        if (again) { again = false; return save(); }
        setDirty(false); $('#msg').textContent = '已自動存檔 ' + new Date().toTimeString().slice(0, 5);
      }).catch(e => {
        saving = null; again = false;
        alert('存檔失敗：' + e.message + '\n會重新讀取最新的資料，請再改一次。');
        load();
      });
    };
    const draw = () => {
      let html = `<table class="defs drill"><colgroup><col style="width:44px"><col style="width:76px"><col style="width:70px">${'<col style="width:104px">'.repeat(DRILL_MAX)}</colgroup><tr><th>番號</th><th>姓名</th><th>應訓時數</th><th colspan="${DRILL_MAX}">駕訓日期</th></tr>`, tens = null;
      rows.forEach((r, k) => {
        const t = Math.floor(Number(r.num) / 10);
        if (tens !== null && t !== tens) html += `<tr class="gap"><td colspan="${3 + DRILL_MAX}"></td></tr>`;
        tens = t;
        html += `<tr data-k="${k}" class="${drillDone(r) ? 'done' : ''}"><td>${esc(r.num)}</td><td class="nm">${esc(r.name)}</td>
          <td><select class="need" ${edit ? '' : 'disabled'}>${[1, 2, 3, 4].map(n => `<option ${n === r.need ? 'selected' : ''}>${n}</option>`).join('')}</select></td>` +
          Array.from({ length: DRILL_MAX }, (_, i) => (i < r.need
            ? `<td><input class="dt" data-i="${i}" value="${esc(r.dates[i] || '')}" size="7" ${edit ? '' : 'disabled'}></td>`
            : '<td class="none"></td>')).join('') + '</tr>';
      });
      $('#list').innerHTML = html + '</table>' + (rows.length ? '' : '<div class="muted">編制人員還沒有隊員。</div>');
    };
    const load = (done = '') => {
      const [y, m] = ym($('#mon').value);
      $('#msg').textContent = '讀取中…';
      return call('getDrill', y, m).then(r => {
        rows = r.rows.map(x => Object.assign(x, { dates: x.dates.concat(Array(DRILL_MAX).fill('')).slice(0, DRILL_MAX) }));
        version = r.version; setDirty(false); draw(); $('#msg').textContent = done;
      }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    $('#mon').onchange = () => { if (!dirty || confirm('還有沒儲存的修改，換月份會放棄，確定嗎？')) load(); };
    if (edit) {
      $('#list').onchange = e => {
        const tr = e.target.closest('tr[data-k]'); if (!tr) return;
        const r = rows[Number(tr.dataset.k)];
        if (e.target.classList.contains('need')) { r.need = Number(e.target.value); setDirty(true); draw(); save(); return; }
        if (e.target.classList.contains('dt')) { r.dates[Number(e.target.dataset.i)] = e.target.value.trim(); setDirty(true); tr.classList.toggle('done', drillDone(r)); save(); }
      };
      window.onbeforeunload = e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    }
    load();
  }

  // ---------- 停休登記（超勤時數計算） ----------
  // 同「超勤公式版」輪休表：服勤總時數＝月班表各代號天數×時數；加班＝總時數−公務員上班時數；
  // 剩餘超勤＝加班−滿超勤；超勤結算＝剩餘超勤−停休／補休加總（停休打負數、補休打正數）。

  const OT_BLANK = '(空白)';

  /** 一格月班表算幾小時：{key, hours}；key 是統計列（上班、◎…），不認得的代號 key='其他'。 */
  function otHoursOf(D, code, away) {
    if (away) return { key: '不在隊', hours: 0 };
    const rule = c => D.rules.find(r => r.code === c && r.code !== OT_BLANK);
    const blank = D.rules.find(r => r.code === OT_BLANK) || { hours: 0 };
    if (code && rule(code)) return { key: code, hours: Number(rule(code).hours) || 0 };
    if (!code || D.workNames.includes(code)) return { key: OT_BLANK, hours: Number(blank.hours) || 0 };
    if (rule(code[0])) return { key: code[0], hours: Number(rule(code[0]).hours) || 0 };
    return { key: '其他', hours: 0 };
  }

  /** 每個人的計算結果，順序同 D.ot.people。 */
  function otCalc(D, official) {
    const col = Object.fromEntries(D.month.people.map((p, i) => [p.name, i]));
    const others = {};
    const res = D.ot.people.map(p => {
      const i = col[p.name], counts = {};
      let total = 0;
      if (i !== undefined) D.month.days.forEach(day => {
        const h = otHoursOf(D, day.codes[i], day.away[i]);
        counts[h.key] = (counts[h.key] || 0) + 1;
        total += h.hours;
        if (h.key === '其他') others[day.codes[i]] = (others[day.codes[i]] || 0) + 1;
      });
      const full = D.ot.full[p.name];
      const sum = Object.keys(D.ot.entries).reduce((s, d) => s + (Number((D.ot.entries[d] || {})[p.name]) || 0), 0);
      const has = i !== undefined && full !== '' && full !== undefined && official !== '';
      const over = total - Number(official);
      const remain = over - Number(full);
      return { counts, total, over, full, remain, sum, final: has ? remain - sum : null, inMonth: i !== undefined };
    });
    return { res, others };
  }

  const fmtH = x => (x === null || x === undefined || x === '' ? '' : String(Math.round(Number(x) * 100) / 100));

  function pageOvertime(main) {
    const edit = canEdit('overtime');
    main.classList.add('wide');
    main.innerHTML = `<h1>停補休登記</h1>
      <div class="muted">每天每人一格：<b>停休打負數</b>（例如停休 5 小時打 -5）、<b>補休打正數</b>。格子裡淡淡的字是那天月班表的代號。
        超勤結算 ＝ 剩餘超勤時數 − 這個月停休／補休的加總；超過警示上限變紅、小於 0 變藍。修改後會自動存檔。</div>
      <div class="card"><input type="month" id="mon">
        <label>公務員上班時數 <input id="off" size="4" inputmode="numeric" ${edit ? '' : 'disabled'}></label> <span id="offhint" class="muted"></span>
        <label style="margin-left:12px">警示上限 <input id="lim" size="3" inputmode="numeric" ${edit ? '' : 'disabled'}></label>
        <span id="msg" class="muted" style="margin-left:12px"></span></div>
      <div class="card" id="out"></div>
      <div class="card" id="calc"></div>
      <div class="card" id="rules"></div>`;
    const $ = s => main.querySelector(s);
    $('#mon').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    let D = null, version = 0, dirty = false, saving = null, again = false, timer = null;
    const official = () => ($('#off').value.trim() === '' ? '' : Number($('#off').value));
    const limit = () => ($('#lim').value.trim() === '' ? null : Number($('#lim').value));

    const save = () => {
      clearTimeout(timer); timer = null;
      if (saving) { again = true; return; }
      const [y, m] = ym($('#mon').value);
      $('#msg').textContent = '存檔中…';
      saving = call('saveOvertime', y, m, { official: $('#off').value.trim(), limit: $('#lim').value.trim(), entries: D.ot.entries, notes: D.ot.notes }, version).then(r => {
        version = r.version; saving = null;
        if (again) { again = false; return save(); }
        dirty = false; $('#offhint').textContent = '';
        $('#msg').textContent = '已自動存檔 ' + new Date().toTimeString().slice(0, 5);
      }).catch(e => {
        saving = null; again = false;
        alert('存檔失敗：' + e.message + '\n會重新讀取最新的資料，請再改一次。');
        load();
      });
    };
    const later = () => { dirty = true; $('#msg').textContent = '尚未存檔…'; clearTimeout(timer); timer = setTimeout(save, 1200); };

    const cls = f => { const L = limit(); return f === null ? '' : L !== null && f > L ? 'over' : f < 0 ? 'under' : ''; };
    // 只更新算出來的格子，不重畫輸入框（打字不會跳掉）
    const refresh = () => {
      const { res, others } = otCalc(D, official());
      res.forEach((r, k) => {
        main.querySelectorAll(`[data-sum="${k}"]`).forEach(td => { td.textContent = r.sum ? fmtH(r.sum) : ''; });
        main.querySelectorAll(`[data-fin="${k}"]`).forEach(td => { td.textContent = r.final === null ? '—' : fmtH(r.final); td.className = 'fin ' + cls(r.final); });
        main.querySelectorAll(`[data-det="${k}"]`).forEach(td => {
          const key = td.dataset.key;
          td.textContent = key === 'total' ? r.total : key === 'over' ? (official() === '' ? '' : fmtH(r.over))
            : key === 'full' ? fmtH(r.full) : key === 'remain' ? (r.final === null ? '' : fmtH(r.remain)) : (r.counts[key] || '');
          if (key === 'full') td.classList.toggle('miss', r.inMonth && (r.full === '' || r.full === undefined));
        });
      });
      const o = Object.keys(others);
      $('#others').innerHTML = o.length ? '不計時數的代號：' + o.map(c => `${esc(c)}（${others[c]}）`).join('、') : '';
    };

    const draw = () => {
      const [y, m] = ym($('#mon').value);
      const P = D.ot.people, days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const col = Object.fromEntries(D.month.people.map((p, i) => [p.name, i]));
      const dayOf = Object.fromEntries(D.month.days.map(x => [x.d, x]));
      const g = p => grp({ num: Number(p.num) || 99 });
      const dis = edit ? '' : 'disabled';
      const head = `<tr><th rowspan="2">日</th><th rowspan="2"></th>${P.map(p => `<th class="${g(p)}">${esc(p.num)}</th>`).join('')}<th rowspan="2" class="memo">備註</th></tr>
        <tr>${P.map(p => `<th class="${g(p)} name">${[...p.name].map(esc).join('<br>')}</th>`).join('')}</tr>`;
      let body = '';
      for (let d = 1; d <= days; d++) {
        const w = weekdayOf(y, m, d), day = dayOf[d], e = D.ot.entries[d] || {};
        body += `<tr><td>${d}</td><td class="${w === '六' || w === '日' ? 'wkend' : ''}">${w}</td>` + P.map(p => {
          const i = col[p.name], away = !day || i === undefined || day.away[i];
          const code = day && i !== undefined ? day.codes[i] : '';
          const v = e[p.name];
          return `<td class="${away ? 'away' : g(p)}"><input class="ot${v ? ' has' : ''}${v < 0 ? ' neg' : v > 0 ? ' pos' : ''}" data-d="${d}" data-n="${esc(p.name)}" value="${esc(fmtH(v))}" placeholder="${esc(code)}" inputmode="decimal" ${dis}></td>`;
        }).join('') + `<td class="memo"><input class="note" data-d="${d}" value="${esc(D.ot.notes[d] || '')}" ${dis}></td></tr>`;
      }
      const L = (label, key, extra = '') => `<tr class="${extra}"><th colspan="2" class="lbl">${esc(label)}</th>${P.map((p, k) => `<td data-det="${k}" data-key="${key}"></td>`).join('')}<td class="memo"></td></tr>`;
      const ruleRows = D.rules.filter(r => r.code !== OT_BLANK).map(r => L(`${r.code}（×${r.hours}）`, r.code)).join('');
      const blank = D.rules.find(r => r.code === OT_BLANK) || { hours: 0 };
      const foot = `<tr class="sumrow"><th colspan="2">合計</th>${P.map((p, k) => `<td data-sum="${k}"></td>`).join('')}<td class="memo"></td></tr>
        <tr class="finrow"><th colspan="2">超勤結算</th>${P.map((p, k) => `<td data-fin="${k}" class="fin"></td>`).join('')}<td class="memo"></td></tr>`;
      // 時數計算另外一區（給算超勤的人看，排班用不到）
      const calcHead = `<tr><th colspan="2" rowspan="2"></th>${P.map(p => `<th class="${g(p)}">${esc(p.num)}</th>`).join('')}<th rowspan="2" class="memo"></th></tr>
        <tr>${P.map(p => `<th class="${g(p)} name">${[...p.name].map(esc).join('<br>')}</th>`).join('')}</tr>`;
      const calc = `${L(`上班（×${blank.hours}）`, OT_BLANK)}${ruleRows}
        ${L('服勤總時數', 'total', 'top')}${L('加班時數', 'over')}${L('滿超勤', 'full')}${L('剩餘超勤時數', 'remain')}`;
      const cg = `<colgroup><col style="width:24px"><col style="width:26px">${'<col style="width:34px">'.repeat(P.length)}<col style="width:240px"></colgroup>`;
      $('#out').innerHTML = `<div class="otwrap"><table class="roster grid ot">${cg}<thead>${head}</thead><tbody>${body}${foot}</tbody></table></div>`;
      $('#calc').innerHTML = `<h2>時數計算</h2><div class="scroll"><table class="roster grid ot otcalc">${cg}<thead>${calcHead}</thead><tbody>${calc}</tbody></table></div>
        <div class="muted" id="others" style="margin-top:6px"></div>
        <div class="muted" style="margin-top:4px">滿超勤在「匯入假表」頁確認${D.ot.fullNote ? '（' + esc(D.ot.fullNote) + '）' : '<span class="err">（這個月還沒確認，先用預設值）</span>'}。黑格＝那天不在隊，算 0 小時。</div>`;
      refresh();
    };

    const drawRules = () => {
      const rows = D.rules.map((r, k) => `<tr data-k="${k}"><td><input class="rc" value="${esc(r.code)}" size="5" ${edit && r.code !== OT_BLANK ? '' : 'disabled'}></td>
        <td><input class="rh" value="${esc(r.hours)}" size="3" ${edit ? '' : 'disabled'}></td><td><input class="rn" value="${esc(r.note)}" size="24" ${edit ? '' : 'disabled'}></td>
        <td>${edit && r.code !== OT_BLANK ? '<button class="plain del">刪除</button>' : ''}</td></tr>`).join('');
      $('#rules').innerHTML = `<h2>時數換算</h2><div class="muted">月班表的代號一天算幾小時。「(空白)」＝上班（A／B／宿等固定班也算上班）；代號第一個字對得到也算（例如「○瑋」看「○」）；表上沒有的代號算 0。</div>
        <table class="defs"><tr><th>代號</th><th>時數</th><th>說明</th><th></th></tr>${rows}</table>
        ${edit ? '<p><button class="plain" id="radd">＋ 新增</button> <button id="rsave">儲存換算表</button> <span id="rmsg" class="muted"></span></p>' : ''}`;
      if (!edit) return;
      const read = () => [...$('#rules').querySelectorAll('tr[data-k]')].map(tr => ({ code: tr.querySelector('.rc').value.trim(), hours: tr.querySelector('.rh').value.trim(), note: tr.querySelector('.rn').value.trim() }));
      $('#rules').querySelectorAll('.del').forEach(b => { b.onclick = () => { D.rules = read(); D.rules.splice(Number(b.closest('tr').dataset.k), 1); drawRules(); }; });
      $('#radd').onclick = () => { D.rules = read(); D.rules.push({ code: '', hours: 0, note: '' }); drawRules(); };
      $('#rsave').onclick = () => {
        $('#rmsg').textContent = '儲存中…';
        call('saveOtRules', read()).then(r => { D.rules = r.rules; drawRules(); draw(); $('#rmsg').textContent = '已儲存。'; })
          .catch(e => { $('#rmsg').textContent = '錯誤：' + e.message; });
      };
    };

    const load = () => {
      const [y, m] = ym($('#mon').value);
      $('#msg').textContent = '讀取中…';
      return call('getOvertime', y, m).then(r => {
        if (!r.exists) { D = null; $('#out').innerHTML = `<div class="muted">${y} 年 ${m} 月還沒有月班表，請先匯入假表。</div>`; $('#rules').innerHTML = ''; $('#msg').textContent = ''; return; }
        D = r; version = r.version; dirty = false;
        $('#off').value = r.ot.official === '' ? r.suggest : r.ot.official;
        $('#offhint').textContent = r.ot.official === '' ? `（預設＝平日 ${r.suggest / 8} 天 × 8，請確認）` : '';
        $('#lim').value = r.ot.limit;
        draw(); drawRules(); $('#msg').textContent = '';
      }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    $('#mon').onchange = () => { if (dirty) save(); load(); };
    $('#lim').oninput = () => { if (D) refresh(); };
    $('#off').oninput = () => { if (D) refresh(); };
    if (edit) {
      $('#lim').onchange = $('#off').onchange = () => { if (D) later(); };
      $('#out').onchange = e => {
        const t = e.target, d = t.dataset.d;
        if (!D || !d) return;
        if (t.classList.contains('note')) { D.ot.notes[d] = t.value.trim(); later(); return; }
        if (!t.classList.contains('ot')) return;
        const raw = t.value.trim().replace(/[－–]/g, '-').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace('．', '.');
        const n = D.ot.entries[d] = D.ot.entries[d] || {};
        if (raw === '' || raw === '0') delete n[t.dataset.n];
        else if (isNaN(Number(raw))) { alert('請打數字：停休打負數（例如 -4）、補休打正數。'); t.value = fmtH(n[t.dataset.n]); return; }
        else n[t.dataset.n] = Number(raw);
        t.value = fmtH(n[t.dataset.n]);
        t.classList.toggle('has', !!n[t.dataset.n]);
        t.classList.toggle('neg', n[t.dataset.n] < 0); t.classList.toggle('pos', n[t.dataset.n] > 0);
        refresh(); later();
      };
      // Enter／上下鍵：同一個人的上一天、下一天
      $('#out').onkeydown = e => {
        const t = e.target;
        if (!t.classList.contains('ot') && !t.classList.contains('note')) return;
        // 左右鍵：同一天的前一個人、後一個人
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const td = t.closest('td'), sib = e.key === 'ArrowLeft' ? td.previousElementSibling : td.nextElementSibling;
          const to = sib && sib.querySelector('input:not([disabled])');
          if (to) { e.preventDefault(); to.focus(); to.select(); }
          return;
        }
        const dir = e.key === 'Enter' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        if (!dir) return;
        e.preventDefault();
        const sel = t.classList.contains('ot') ? `input.ot[data-n="${CSS.escape(t.dataset.n)}"][data-d="${Number(t.dataset.d) + dir}"]` : `input.note[data-d="${Number(t.dataset.d) + dir}"]`;
        const next = $('#out').querySelector(sel);
        if (next) { next.focus(); next.select(); } else t.blur();   // 離開格子時瀏覽器會觸發 change
      };
      window.onbeforeunload = e => { if (dirty) { save(); e.preventDefault(); e.returnValue = ''; } };
    }
    load();
  }

  // ---------- 超勤剩餘時數（預估到月底） ----------
  // 存檔區排好的最後一天（含）以前用停補休登記；之後用行事曆預估（按「更新」才重新讀行事曆）。
  // 剩餘＝剩餘超勤時數 −（已登記＋預估）的加總，算法同停補休登記的「超勤結算」。

  function pageOtForecast(main) {
    main.classList.add('wide');
    main.innerHTML = `<h1>超勤剩餘時數</h1>
      <div class="muted">預估每個人到月底還剩多少超勤時數。存檔區已經排好的日子用<b>停補休登記</b>；之後的日子讀<b>行事曆</b>：
        休假的人被行事曆指定去做勤務算停休（負數），行事曆上的休息超過每天的休息時數算補休（正數；「長」這種休息班自己班的時段不算），跟排班區存檔時的算法一樣。
        行事曆改了要按「更新」才會重算（要有這頁「改」的權限）。</div>
      <div class="card"><input type="month" id="mon"> ${canEdit('otforecast') ? '<button id="upd">更新</button>' : ''} <span id="msg" class="muted" style="margin-left:8px"></span></div>
      <div class="card" id="out"></div>`;
    const $ = s => main.querySelector(s);
    $('#mon').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    let D = null;

    const draw = () => {
      const [y, m] = ym($('#mon').value);
      const P = D.ot.people, days = new Date(Date.UTC(y, m, 0)).getUTCDate(), cut = D.cutoff, F = D.forecast;
      const col = Object.fromEntries(D.month.people.map((p, i) => [p.name, i]));
      const dayOf = Object.fromEntries(D.month.days.map(x => [x.d, x]));
      const g = p => grp({ num: Number(p.num) || 99 });
      // 預估要涵蓋存檔區最後一天之後的每一天；之後又多排了幾天沒關係（那幾天改用登記）
      const stale = !F || F.from > cut;
      const valOf = (d, n) => (d <= cut ? (D.ot.entries[d] || {})[n] : F && d > F.from ? (F.entries[d] || {})[n] : undefined);
      const official = D.ot.official === '' ? D.suggest : D.ot.official;
      const { res } = otCalc(Object.assign({}, D, { ot: Object.assign({}, D.ot, { entries: {} }) }), official);
      const reg = P.map(p => { let s = 0; for (let d = 1; d <= cut; d++) s += Number((D.ot.entries[d] || {})[p.name]) || 0; return s; });
      const fc = P.map(p => { let s = 0; for (let d = cut + 1; d <= days; d++) s += Number(valOf(d, p.name)) || 0; return s; });
      const L = D.ot.limit === '' ? null : Number(D.ot.limit);
      const cls = f => (f === null ? '' : L !== null && f > L ? 'over' : f < 0 ? 'under' : '');
      const head = `<tr><th rowspan="2">日</th><th rowspan="2"></th>${P.map(p => `<th class="${g(p)}">${esc(p.num)}</th>`).join('')}<th rowspan="2" class="memo">說明</th></tr>
        <tr>${P.map(p => `<th class="${g(p)} name">${[...p.name].map(esc).join('<br>')}</th>`).join('')}</tr>`;
      let body = '';
      for (let d = 1; d <= days; d++) {
        const w = weekdayOf(y, m, d), day = dayOf[d], future = d > cut;
        body += `<tr class="${future ? 'fc' : ''}${d === cut + 1 ? ' cutline' : ''}"><td>${d}</td><td class="${w === '六' || w === '日' ? 'wkend' : ''}">${w}</td>` + P.map(p => {
          const i = col[p.name], away = !day || i === undefined || day.away[i];
          const v = valOf(d, p.name);
          return `<td class="${away ? 'away' : g(p)}"><span class="ot${v ? ' has' : ''}${v < 0 ? ' neg' : v > 0 ? ' pos' : ''}">${v ? esc(fmtH(v)) : ''}</span></td>`;
        }).join('') + (t => `<td class="memo" title="${esc(t)}">${esc(t)}</td></tr>`)(future ? (F && d > F.from ? F.notes[d] || '' : '') : D.ot.notes[d] || '');
      }
      const R = (label, f, extra = '') => `<tr class="${extra}"><th colspan="2" class="lbl">${label}</th>${P.map((p, k) => f(k)).join('')}<td class="memo"></td></tr>`;
      const num = x => `<td>${x ? esc(fmtH(x)) : ''}</td>`;
      const foot = R('剩餘超勤', k => `<td>${res[k].final === null ? '—' : esc(fmtH(res[k].remain))}</td>`, 'sumrow') +
        R(`已登記（1–${cut} 日）`, k => num(reg[k])) +
        R(`行事曆預估（${cut + 1}–${days} 日）`, k => num(fc[k])) +
        R('<b>到月底剩餘</b>', k => { const f = res[k].final === null ? null : res[k].remain - reg[k] - fc[k]; return `<td class="fin ${cls(f)}">${f === null ? '—' : esc(fmtH(f))}</td>`; }, 'finrow');
      const cg = `<colgroup><col style="width:24px"><col style="width:26px">${'<col style="width:34px">'.repeat(P.length)}<col style="width:320px"></colgroup>`;
      $('#out').innerHTML = `<div class="muted" style="margin-bottom:6px">存檔區排到 <b>${cut ? m + '/' + cut : '還沒有'}</b>：${cut ? `1–${cut} 日用停補休登記` : ''}${cut < days ? `${cut ? '，' : ''}${cut + 1}–${days} 日（淡藍底）用行事曆預估` : ''}。
          ${F ? `行事曆上次更新：${esc(F.at)}（${esc(F.by)}）。` : ''}${stale && cut < days ? '<span class="err">行事曆預估還沒更新到最新，請按「更新」。</span>' : ''}
          ${D.ot.official === '' ? `<span class="err">公務員上班時數還沒設定，先用預設 ${D.suggest}（在停補休登記頁設定）。</span>` : ''}
          ${D.ot.fullNote ? '' : '<span class="err">這個月滿超勤還沒確認，先用預設值。</span>'}超過警示上限${L === null ? '' : `（${L}）`}變紅、小於 0 變藍。</div>
        <div class="otwrap"><table class="roster grid ot otfc">${cg}<thead>${head}</thead><tbody>${body}${foot}</tbody></table></div>`;
    };

    const show = r => {
      if (!r.exists) { D = null; const [y, m] = ym($('#mon').value); $('#out').innerHTML = `<div class="muted">${y} 年 ${m} 月還沒有月班表，請先匯入假表。</div>`; return; }
      D = r; draw();
    };
    const load = () => {
      const [y, m] = ym($('#mon').value);
      $('#msg').textContent = '讀取中…';
      return call('getOtForecast', y, m).then(r => { show(r); $('#msg').textContent = ''; }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    $('#mon').onchange = load;
    if ($('#upd')) $('#upd').onclick = () => {
      const [y, m] = ym($('#mon').value);
      $('#upd').disabled = true;
      $('#msg').textContent = '讀行事曆中，一天一天算，大約要半分鐘…';
      call('updateOtForecast', y, m).then(r => { show(r); $('#msg').textContent = '已更新。'; })
        .catch(e => { $('#msg').textContent = '錯誤：' + e.message; })
        .finally(() => { $('#upd').disabled = false; });
    };
    load();
  }

  // ---------- 編制人員 ----------

  const STAFF_STATUS = ['在隊', '不在隊', '不計人力'];
  const STAFF_TITLES = ['分隊長', '副分隊長', '小隊長', '隊員', '實務生', '實習生', '替代役', '替代役(家因)'];
  /** 職稱：編制人員有選就照選的；沒選就看「人員」分頁的身分；再沒有就照番號（1 分隊長、個位數小隊長、51/52 實務生、53 實習生、其他隊員）。 */
  const titleOf = p => {
    const k = Number(p.num);
    return p.title || (/實習生|實務生|替代役/.exec(p.role || '') || [])[0]
      || (k === 1 ? '分隊長' : k < 10 ? '小隊長' : [51, 52].includes(k) ? '實務生' : k === 53 ? '實習生' : '隊員');
  };

  function pageUnitStaff(main) {
    const edit = canEdit('staff');
    main.innerHTML = `<h1>編制人員</h1>
      <div class="muted">分隊編制的人員和番號（取代 4.2 版的「番名」）。「職稱」影響勤務表備勤人數、召回梯次和消防署格式（空白＝照番號）。「限排時間」「限排勤務」是給自動填空用的限制：有勾時間的人只排那些時段，有選勤務的人只排那種勤務；都空白＝不限。</div>
      <div class="card"><div class="scroll" id="list"></div>
        ${edit ? '<p><button class="plain" id="add">＋ 新增</button> <button class="plain" id="fill">從月班表帶入</button> <button id="save">儲存</button> <span id="msg" class="muted"></span></p>'
          : '<p class="muted">只有管理員可以修改。</p>'}</div>`;
    const $ = s => main.querySelector(s);
    let staff = [], version = 0;
    const dis = edit ? '' : 'disabled';
    const draw = () => {
      $('#list').innerHTML = `<table class="defs"><tr><th>姓名</th><th>番號</th><th>職稱</th><th>在勤狀況</th><th colspan="${HOURS.length}">限排時間</th><th>限排勤務</th>${edit ? '<th></th>' : ''}</tr>
        <tr><th></th><th></th><th></th><th></th>${HOURS.map(h => `<th>${h}</th>`).join('')}<th></th>${edit ? '<th></th>' : ''}</tr>` +
        staff.map((p, k) => `<tr data-k="${k}">
          <td><input class="nm" value="${esc(p.name)}" size="5" ${dis}></td>
          <td><input class="no" value="${esc(p.num)}" size="3" inputmode="numeric" ${dis}></td>
          <td><select class="ti" ${dis}><option value="">照番號</option>${STAFF_TITLES.map(x => `<option ${x === p.title ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
          <td><select class="st" ${dis}>${STAFF_STATUS.map(x => `<option ${x === p.status ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
          ${HOURS.map(h => `<td><input type="checkbox" data-h="${h}" ${p.hours.includes(h) ? 'checked' : ''} ${dis}></td>`).join('')}
          <td><select class="kd" ${dis}><option value="">不限</option>${KINDS.map(x => `<option ${x === p.kind ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
          ${edit ? '<td><button class="plain del">刪除</button></td>' : ''}</tr>`).join('') + '</table>' +
        (staff.length ? '' : '<div class="muted">還沒有資料。可以按「從月班表帶入」。</div>');
    };
    const read = () => {
      main.querySelectorAll('tr[data-k]').forEach(tr => {
        const p = staff[Number(tr.dataset.k)];
        p.name = tr.querySelector('.nm').value.trim();
        p.num = tr.querySelector('.no').value.trim();
        p.status = tr.querySelector('.st').value;
        p.title = tr.querySelector('.ti').value;
        p.kind = tr.querySelector('.kd').value;
        p.hours = [...tr.querySelectorAll('input[data-h]:checked')].map(x => x.dataset.h);
      });
    };
    const load = (done = '') => call('getUnitStaff').then(r => {
      staff = r.staff; version = r.version; draw();
      if ($('#msg')) $('#msg').textContent = done;
    });
    if (edit) {
      $('#add').onclick = () => { read(); staff.push({ name: '', num: '', title: '', status: '在隊', hours: [], kind: '' }); draw(); main.querySelector('tr[data-k]:last-child .nm').focus(); };
      $('#fill').onclick = () => {
        read();
        const [y, m] = ym(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7));
        call('getMonth', y, m).then(mo => {
          if (!mo.exists) throw new Error(`${y} 年 ${m} 月還沒有月班表`);
          const have = new Set(staff.map(p => p.name));
          const add = mo.people.filter(p => !have.has(p.name));
          add.forEach(p => staff.push({ name: p.name, num: p.num, title: '', status: '在隊', hours: [], kind: '' }));
          draw(); $('#msg').textContent = `從 ${m} 月月班表帶入 ${add.length} 人，按「儲存」才會存。`;
        }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
      };
      $('#list').onclick = e => {
        const b = e.target.closest('.del'); if (!b) return;
        read(); staff.splice(Number(b.closest('tr').dataset.k), 1); draw();
      };
      $('#save').onclick = () => {
        read(); $('#msg').textContent = '儲存中…';
        call('saveUnitStaff', staff, version).then(r => load(`已儲存 ${r.count} 人。`))
          .catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
      };
    }
    load();
  }

  // ---------- 固定排班設定 ----------

  const HOURS = ['08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '00', '01', '02', '03', '04', '05', '06', '07'];
  const KINDS = ['值班', '救護'];   // 編制人員的限排勤務
  const SHIFT_KINDS = ['值班', '一救', '二救', '休息'];   // 固定排班放到排班區哪一列

  function pageShiftDefs(main) {
    const edit = canEdit('shiftdefs');
    main.innerHTML = `<h1>固定排班設定</h1>
      <div class="muted">月班表點格子時，只會出現這裡設定的名稱；「月班表字色」是這個班在月班表上的字的顏色（預設紅色）。時間從早上 08 到隔天 07，勾選這個班要上的小時。<br>排班區讀取當天時，會照「勤務別」和「第幾位」把人放進值班、一救、二救或休息列（例如 A1 放一救第 1 位、A2 放一救第 2 位）。勤務別選「休息」的（例如「長」）同一天可以好幾個人，也不算在已排次數。</div>
      <div class="card"><div class="scroll" id="list"></div>
        ${edit ? '<p><button class="plain" id="add">＋ 新增</button> <button id="save">儲存</button> <span id="msg" class="muted"></span></p>' : ''}</div>`;
    const $ = s => main.querySelector(s);
    let defs = [], version = 0;
    const draw = () => {
      $('#list').innerHTML = `<table class="defs"><tr><th>名稱</th>${HOURS.map(h => `<th>${h}</th>`).join('')}<th>勤務別</th><th>第幾位</th><th>月班表字色</th>${edit ? '<th></th>' : ''}</tr>` +
        defs.map((d, k) => `<tr data-k="${k}">
          <td><input class="nm" value="${esc(d.name)}" size="5" ${edit ? '' : 'disabled'}></td>
          ${HOURS.map(h => `<td><input type="checkbox" data-h="${h}" ${d.hours.includes(h) ? 'checked' : ''} ${edit ? '' : 'disabled'}></td>`).join('')}
          <td><select class="kd" ${edit ? '' : 'disabled'}>${SHIFT_KINDS.map(x => `<option ${x === d.kind ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
          <td><select class="ps" ${edit ? '' : 'disabled'}>${[1, 2, 3, 4].map(x => `<option ${x === d.pos ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
          <td><input type="color" class="cl" value="${esc(d.color || '#d0021b')}" ${edit ? '' : 'disabled'}></td>
          ${edit ? '<td><button class="plain del">刪除</button></td>' : ''}</tr>`).join('') + '</table>' +
        (defs.length ? '' : '<div class="muted">還沒有設定。</div>');
    };
    const read = () => {   // 畫面上的值讀回 defs
      main.querySelectorAll('tr[data-k]').forEach(tr => {
        const d = defs[Number(tr.dataset.k)];
        d.name = tr.querySelector('.nm').value.trim();
        d.kind = tr.querySelector('.kd').value;
        d.pos = Number(tr.querySelector('.ps').value);
        d.color = tr.querySelector('.cl').value === '#d0021b' ? '' : tr.querySelector('.cl').value;
        d.hours = [...tr.querySelectorAll('input[data-h]:checked')].map(x => x.dataset.h);
      });
    };
    const load = (done = '') => call('getShiftDefs').then(r => {
      defs = r.defs; version = r.version; draw();
      if ($('#msg')) $('#msg').textContent = done;
    });
    if (edit) {
      $('#add').onclick = () => { read(); defs.push({ name: '', hours: [], kind: SHIFT_KINDS[0], pos: 1 }); draw(); main.querySelector('tr[data-k]:last-child .nm').focus(); };
      $('#list').onclick = e => {
        const b = e.target.closest('.del'); if (!b) return;
        read(); defs.splice(Number(b.closest('tr').dataset.k), 1); draw();
      };
      $('#save').onclick = () => {
        read(); $('#msg').textContent = '儲存中…';
        call('saveShiftDefs', defs, version).then(r => load(`已儲存 ${r.count} 個。`))
          .catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
      };
    }
    load();
  }

  // ---------- 外勤項目設定 ----------

  /** 行事曆事項對應外勤項目：由上往下比對關鍵字（沒填關鍵字就用名稱），第一個對到的就是；都沒對到算「其他勤務」。 */
  const keywordsOf = i => String(i.keywords || '').split(/[、,，\s]+/).filter(Boolean);
  function matchItem(items, duty) {
    const t = String(duty || '');
    const hit = i => (keywordsOf(i).length ? keywordsOf(i) : [i.name]).some(k => k && t.includes(k));
    const first = items.find(hit);
    // 婦宣又寫了訓練或開會（例如「婦宣訓練」）：訓練、開會優先（瑋哥 2026-11-11）
    if (first && /婦宣/.test(first.name)) {
      const pri = ['訓練', '開會'].map(nm => items.find(i => i.name === nm)).find(i => i && hit(i));
      if (pri) return pri;
    }
    return first || items.find(i => i.name === '其他勤務') || items[items.length - 1];
  }

  function pageItems(main) {
    const edit = canEdit('items');
    main.innerHTML = `<h1>外勤項目設定</h1>
      <div class="muted">排班區「新增外勤」的選單就是這張表，同 4.2 版表單 4 的選項。以後多一種勤務，在這裡新增一列就好。<br>
      <b>列名格式</b>：空白＝用名稱；有 {} 的，排班時會請你輸入內容換掉 {}（例如「水源第{}梯」輸入 8 → 水源第8梯）。<br>
      <b>勤務表列</b>：輸出勤務表時放哪一列；選值班、一救、二救的（第二位值班、第三位 91／92）會併進那一列。
      <b>文字欄</b>：輸出時這項的文字寫在「備註」還是「搶救演練及訓練」。<b>大隊代碼</b>：大隊報表用（同 4.2 版 AB 欄）。<b>勤務類別</b>：我們自己統計用；填「訓練」的不算連續 8 小時。<br>
      <b>行事曆關鍵字</b>：行事曆的事由有這些字，就自動歸到這一項（用「、」隔開）。<b>由上往下比對，第一個對到的就是</b>，所以範圍小的放上面（例如「大車駕訓」要在「駕訓」上面、「開會」要在「宣導」上面）；都沒對到算「其他勤務」。</div>
      <div class="card"><b>試試看</b>　<input id="try" placeholder="輸入行事曆事由，例如：115年防火宣導業務會議" size="36"> <span id="tryout"></span></div>
      <div class="card"><div class="scroll" id="list"></div>
        ${edit ? '<p><button class="plain" id="add">＋ 新增</button> <button id="save">儲存</button> <span id="msg" class="muted"></span></p>' : ''}</div>`;
    const $ = s => main.querySelector(s);
    let items = [], version = 0, places = [], texts = [];
    const dis = edit ? '' : 'disabled';
    const opt = (list, v) => list.map(x => `<option value="${esc(x)}" ${x === v ? 'selected' : ''}>${esc(x || '（不寫）')}</option>`).join('');
    const draw = () => {
      $('#list').innerHTML = `<table class="defs items"><tr><th>名稱</th><th>列名格式</th><th>勤務表列</th><th>文字欄</th><th>大隊代碼</th><th>勤務類別</th><th>行事曆關鍵字</th>${edit ? '<th></th>' : ''}</tr>` +
        items.map((x, k) => `<tr data-k="${k}">
          <td><input class="nm" value="${esc(x.name)}" size="10" ${dis}></td>
          <td><input class="lb" value="${esc(x.label)}" size="10" ${dis}></td>
          <td><select class="pl" ${dis}>${opt(places, x.place)}</select></td>
          <td><select class="tx" ${dis}>${opt(texts, x.text)}</select></td>
          <td><input class="cd" value="${esc(x.code)}" size="3" ${dis}></td>
          <td><input class="ct" value="${esc(x.category)}" size="6" ${dis}></td>
          <td><input class="kw" value="${esc(x.keywords || '')}" size="22" ${dis} placeholder="${x.name === '其他勤務' ? '（都沒對到的）' : '空白＝用名稱'}"></td>
          ${edit ? `<td class="nowrap"><button class="plain up" title="往上" ${k ? '' : 'disabled'}>↑</button><button class="plain down" title="往下" ${k < items.length - 1 ? '' : 'disabled'}>↓</button> <button class="plain del">刪除</button></td>` : ''}</tr>`).join('') + '</table>';
      tryIt();
    };
    const read = () => main.querySelectorAll('tr[data-k]').forEach(tr => {
      const x = items[Number(tr.dataset.k)];
      x.name = tr.querySelector('.nm').value.trim(); x.label = tr.querySelector('.lb').value.trim();
      x.place = tr.querySelector('.pl').value; x.text = tr.querySelector('.tx').value;
      x.code = tr.querySelector('.cd').value.trim(); x.category = tr.querySelector('.ct').value.trim();
      x.keywords = tr.querySelector('.kw').value.trim();
    });
    const tryIt = () => {
      const t = $('#try').value.trim();
      if (!t) { $('#tryout').textContent = ''; return; }
      if (edit) read();
      const x = matchItem(items, t);
      $('#tryout').innerHTML = `→ <b>${esc(x.name)}</b>（${esc(x.place)}／${esc(x.text || '不寫')}／${esc(x.code)}）`;
    };
    $('#try').oninput = tryIt;
    const load = (done = '') => call('getItems').then(r => {
      items = r.items; version = r.version; places = r.places; texts = r.texts; draw();
      if ($('#msg')) $('#msg').textContent = done || (version ? '' : '目前是預設值（照 4.2 版），按「儲存」後才會存進資料庫。');
    });
    if (edit) {
      $('#add').onclick = () => { read(); items.push({ name: '', label: '', place: places[2], text: texts[0], code: '', category: '', keywords: '' }); draw(); main.querySelector('tr[data-k]:last-child .nm').focus(); };
      $('#list').onclick = e => {
        const b = e.target.closest('.del, .up, .down'); if (!b) return;
        read();
        const k = Number(b.closest('tr').dataset.k);
        if (b.classList.contains('del')) items.splice(k, 1);
        else { const j = b.classList.contains('up') ? k - 1 : k + 1; [items[k], items[j]] = [items[j], items[k]]; }
        draw();
      };
      $('#list').addEventListener('input', e => { if (e.target.closest('.kw, .nm')) tryIt(); });
      $('#save').onclick = () => {
        read(); $('#msg').textContent = '儲存中…';
        call('saveItems', items, version).then(r => load(`已儲存 ${r.count} 項。`)).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
      };
    }
    load();
  }

  // ---------- 排班區顏色 ----------

  function pageColors(main) {
    const edit = canEdit('colors');
    main.innerHTML = `<h1>排班區顏色</h1>
      <div class="muted"><b>列的顏色</b>：排班區最左邊列名那一格的底色。<b>固定班的顏色</b>：A1、B1、宿…這些人在自己班的時段、自己那一列的格子底色（同 4.2 版，一眼看得出是誰的班）。不想上色就勾「不上色」。</div>
      <div class="card"><div id="list"></div>
        ${edit ? '<p><button id="save">儲存</button> <span id="msg" class="muted"></span></p>' : ''}</div>`;
    const $ = s => main.querySelector(s);
    const ROWS = ['時間', '備勤人員', '值班', '一救', '二救', '休息', '外勤'];
    let colors = {}, version = 0, defs = [];
    const line = (key, name) => {
      const c = colors[key] || '';
      return `<tr data-k="${esc(key)}"><td class="l">${esc(name)}</td>
        <td><input type="color" value="${esc(c || '#ffffff')}" ${edit ? '' : 'disabled'} ${c ? '' : 'class="dim"'}></td>
        <td><label><input type="checkbox" class="none" ${c ? '' : 'checked'} ${edit ? '' : 'disabled'}> 不上色</label></td>
        <td><span class="swatch" style="${c ? `background:${esc(c)}` : ''}">16</span></td></tr>`;
    };
    const draw = () => {
      $('#list').innerHTML = `<h2>列的顏色</h2><table class="defs colors">${ROWS.map(r => line('列:' + r, r)).join('')}</table>
        <h2 style="margin-top:12px">固定班的顏色</h2>` + (defs.length ? `<table class="defs colors">${defs.map(d => line('班:' + d, d)).join('')}</table>` : '<div class="muted">還沒有固定排班設定。</div>');
    };
    $('#list').addEventListener('input', e => {
      const tr = e.target.closest('tr[data-k]'); if (!tr) return;
      const col = tr.querySelector('input[type=color]'), none = tr.querySelector('.none');
      if (e.target === col) none.checked = false;
      colors[tr.dataset.k] = none.checked ? '' : col.value;
      col.classList.toggle('dim', none.checked);
      tr.querySelector('.swatch').style.background = colors[tr.dataset.k] || '';
    });
    const load = (done = '') => call('getColors').then(r => {
      colors = r.colors; version = r.version; defs = r.defs; draw();
      if ($('#msg')) $('#msg').textContent = done || (version ? '' : '目前是預設顏色（照 4.2 版），按「儲存」後才會存進資料庫。');
    });
    if (edit) $('#save').onclick = () => {
      const out = {};
      ROWS.forEach(r => { out['列:' + r] = colors['列:' + r] || ''; });
      defs.forEach(d => { out['班:' + d] = colors['班:' + d] || ''; });
      $('#msg').textContent = '儲存中…';
      call('saveColors', out, version).then(r => load(`已儲存 ${r.count} 項。`)).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    load();
  }

  // ---------- 排班區（輸入） ----------

  const FIXED_TYPES = ['值班', '一救', '二救', '休息'];
  const DUTY_TYPES = ['值班', '一救', '二救'];
  // 「在隊全體同仁」：格子裡打「全」＝那段時間沒排其他勤務的在隊人員全部參加（不算某一個人，不檢查重複、不扣備勤）
  const ALL = '全', ALL_TEXT = '在隊全體同仁';
  const hourLabel = i => (i >= 24 ? '08' : HOURS[i]);   // 結束時間 24 = 隔天 08

  function pageDay(main) {
    const edit = canEdit('day');
    main.classList.add('wide');
    main.innerHTML = `<h1>排班區</h1>
      <div class="muted">${edit ? '① 選日期（會自動讀取）→ ② 在格子裡打番號（拖曳選一段時間再打，整段一起填；也可以打姓名）、加外勤、排休息 → ③「檢查」→ ④「存檔」。已經存過的日期，讀進來就是存檔的內容，改完再存就是異動。<br>還沒存檔的修改會自動留著（換頁、關掉瀏覽器都在），按「存檔」才會存進資料庫；不要了就按「放棄修改」。'
        : '只能檢視。'}</div>
      <div class="card bar"><input type="date" id="date">
        ${edit ? '<button class="plain" id="chk">檢查</button> <button id="save" disabled>存檔</button> <button class="plain" id="drop" disabled>放棄修改</button> <button class="plain" id="refix">重新帶入固定班</button>' : ''} <button class="plain" id="out">輸出勤務表</button>
        <span id="msg" class="muted"></span></div>
      <div id="body" hidden>
        <div class="dayrow">
          <div class="card daygrid"><div id="info" class="muted"></div><div class="gridwrap" id="gw" tabindex="0"></div>
            <div class="extra">車輛保養 <input id="car" size="6" ${edit ? '' : 'disabled'}>　體技能教官 <input id="pe" size="3" ${edit ? '' : 'disabled'}>　為民服務暨深夜救護備二替 <input id="sub1" size="3" ${edit ? '' : 'disabled'}> <input id="sub2" size="3" ${edit ? '' : 'disabled'}>　<span id="teach"></span></div>
            ${edit ? '<p class="tools"><button class="plain" id="addR">＋ 休息列</button> <span class="muted">外勤列、第二位值班、第三位 91／92、多加的休息列可以按右邊 ✕ 刪除；點列名可以改名。</span></p>' : ''}
          </div>
          <div class="card" id="hrs"></div>
        </div>
        <div class="dayside">
          ${edit ? '<div class="card" id="addx"></div>' : ''}
          <div class="card" id="cal"></div>
          <div class="card" id="chkout" hidden></div>
          <div class="card"><h2>備註</h2>
            <textarea id="memo" rows="8" ${edit ? '' : 'disabled'}></textarea><div class="muted" id="memoinfo"></div></div>
        </div>
      </div><div id="pop" class="picker" hidden></div>`;
    const $ = s => main.querySelector(s);
    const subs = () => nums($('#sub1').value).concat(nums($('#sub2').value));
    // 關閉或重新整理網頁時，有還沒存檔的修改就跳出瀏覽器的「離開網站？」確認
    if (edit) window.onbeforeunload = e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    const drafts = dayDrafts();
    $('#date').value = drafts.last || new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

    let D = null, rows = [], dirty = false, sel = null, dragging = false, editing = null, hl = '', marks = {};
    let skip = [];          // 自動帶入的勤務被按 ✕ 刪掉的（行事曆 key 或 'doc'），之後不再自動帶入
    let standing = true;    // 備註是不是「常態備註」（不跟日期走）；看以前已存檔的日子時是那天自己的備註
    let memoTimer = null;
    // 外勤會排到休假的人，所以名單含休假的人（off: true）；備勤人數只算在隊的
    const pm = () => Object.fromEntries(D.people.concat(D.off.map(p => Object.assign({ off: true, status: '' }, p))).map(p => [String(p.num), p]));
    const defOf = code => D.defs.find(x => x.name === code);
    const blank = () => Array(24).fill('');
    const nums = t => String(t || '').split(/[.,，、\s]+/).filter(Boolean);
    const td = (r, h) => $(`#gw td[data-r="${r}"][data-h="${h}"]`);
    const busyAt = h => new Set(rows.map(r => r.cells[h]).filter(v => v && v !== ALL));
    const setDirty = (v, keepDraft) => {
      dirty = v;
      if (edit) { $('#save').disabled = !v && !!(D && D.saved); $('#save').textContent = v ? '存檔 *' : '存檔'; $('#drop').disabled = !v; }
      if (D && !keepDraft) saveDraft();
    };
    // 還沒存檔的修改：每天一份草稿，存在瀏覽器裡
    const saveDraft = () => {
      const all = dayDrafts();
      if (dirty) all[D.date] = { rows, skip, memo: standing ? '' : $('#memo').value, car: nums($('#car').value), pe: nums($('#pe').value), sub: subs(), version: D.version, at: Date.now() }; else delete all[D.date];
      all.last = D.date;
      dayDrafts(all);
    };

    // ---- 從月班表帶入固定班（A1、B1、宿、長…） ----
    const fixedRows = () => {
      const max = t => Math.max(t === '休息' ? 4 : t === '值班' ? 1 : 2, ...D.defs.filter(x => x.kind === t).map(x => x.pos || 1));
      const out = [], notes = [];
      FIXED_TYPES.forEach(t => { for (let k = 1; k <= max(t); k++) out.push({ type: t, label: t === '休息' ? '休息' + k : t, cells: blank() }); });
      D.people.forEach(p => {
        const def = defOf(p.code); if (!def) return;
        const hs = def.hours.map(h => HOURS.indexOf(h)).filter(i => i >= 0);
        let row;
        if (def.kind === '休息') {
          row = out.find(r => r.type === '休息' && hs.every(i => !r.cells[i]));
          if (!row) { row = { type: '休息', label: '休息' + (out.filter(r => r.type === '休息').length + 1), cells: blank() }; out.push(row); }
        } else row = out.filter(r => r.type === def.kind)[def.kind === '值班' ? 0 : (def.pos || 1) - 1];
        hs.forEach(i => { if (row.cells[i]) notes.push(`${p.num}（${p.code}）${HOURS[i]} 時跟 ${row.cells[i]} 撞到`); else row.cells[i] = String(p.num); });
      });
      return { rows: sortRows(out), notes };
    };
    // 列的分組：固定的值班／一救／二救／休息；外勤裡勤務表列是值班、一救、二救的（第二位值班、第三位 91／92）放到那一組下面
    const groupOf = r => (FIXED_TYPES.includes(r.type) ? r.type : DUTY_TYPES.includes(r.place) ? r.place : '外勤');
    const sortRows = list => FIXED_TYPES.concat('外勤').flatMap(g => list.filter(r => groupOf(r) === g && FIXED_TYPES.includes(r.type)).concat(list.filter(r => groupOf(r) === g && !FIXED_TYPES.includes(r.type))));

    // ---- 畫格子 ----
    // 備勤下限（C23）：駕訓那幾個小時車和人出去了，下限減少
    const minAt = h => D.settings.minStandby - (rows.some(r => (r.item === '駕訓' || /駕訓/.test(r.label)) && r.cells[h]) ? D.settings.drillLess : 0);
    const standby = h => {
      const busy = busyAt(h);
      return D.people.filter(p => p.status !== '不計人力' && !busy.has(String(p.num)));
    };
    // 消防署格式的備勤：替代役、實務生要算，實習生不算（跟「不計人力」無關）
    const nfaStandby = h => {
      const busy = busyAt(h);
      return D.people.filter(p => titleOf(p) !== '實習生' && !busy.has(String(p.num)));
    };
    const cellClass = (r, h) => {
      const v = rows[r].cells[h]; if (!v) return rows[r].need && rows[r].need.includes(h) ? 'need' : '';
      const c = [];
      if (v === ALL) return 'allp' + (marks[r + ',' + h] ? ' err' : '');
      const who = pm()[v];
      if (!who || (who.off && FIXED_TYPES.includes(rows[r].type))) c.push('bad');
      else if (who.off) c.push('offp');
      else if (rows.some((x, k) => k !== r && x.cells[h] === v)) c.push('dup');
      if (hl && v === hl) c.push('hl');
      if (marks[r + ',' + h]) c.push('err');
      return c.join(' ');
    };
    const draw = () => {
      const w = $('#gw'), left = w.scrollLeft;
      const people = pm();
      // 備勤人員：每小時都列出全部在隊的人，有排班的變空格，番號左右對齊（同 4.2 版）
      const all = D.people.filter(p => p.status !== '不計人力');
      const sb = HOURS.map((x, h) => { const busy = busyAt(h); return all.map(p => (busy.has(String(p.num)) ? '' : String(p.num))); });
      const C = D.colors || {}, bg = c => (c ? ` style="background:${esc(c)};color:#1f2328"` : '');
      // 格子顏色：這個人的固定班（A1、B1、宿…）在它自己的時段、自己的列，就上那個班的顏色
      const cellBg = (r, h, v) => {
        const p = v && people[v], def = p && defOf(p.code);
        return def && C['班:' + def.name] && def.kind === r.type && def.hours.includes(HOURS[h]) ? bg(C['班:' + def.name]) : '';
      };
      w.innerHTML = `<table class="grid day"><colgroup><col style="width:128px">${'<col style="width:30px">'.repeat(24)}<col style="width:20px"></colgroup>
        <tr${bg(C['列:時間'])}><th class="lbl">時間</th>${HOURS.map(h => `<th>${h}</th>`).join('')}<th></th></tr>
        <tr class="sb"><th class="lbl"${bg(C['列:備勤人員'])}>備勤人員</th>${sb.map((list, h) => { const n = list.filter(Boolean).length; return `<td class="${n < minAt(h) ? 'low' : ''}" title="${n} 人（下限 ${minAt(h)}）">${list.map(v => `<div>${v ? esc(v) : '&nbsp;'}</div>`).join('')}<div class="n">${n}</div></td>`; }).join('')}<td></td></tr>` +
        rows.map((r, k) => {
          const g = groupOf(r), first = k === 0 || groupOf(rows[k - 1]) !== g || g === '外勤';
          const nth = rows.slice(0, k).filter(x => x.type === r.type).length;   // 這一類的第幾列（0 起）
          const extra = !FIXED_TYPES.includes(r.type) || (r.type === '休息' && nth >= 4);
          return `<tr class="t-${g}${first ? ' first' : ''}${FIXED_TYPES.includes(r.type) ? '' : ' sub'}"><th class="lbl rl" data-row="${k}"${bg(C['列:' + g])} title="${esc(r.item ? r.item + (r.category ? '／' + r.category : '') : r.type)}">${esc(r.label)}</th>` +
            r.cells.map((v, h) => `<td data-r="${k}" data-h="${h}" class="${cellClass(k, h)}"${cellBg(r, h, v)} title="${esc(v === ALL ? ALL_TEXT : v && people[v] ? people[v].name + '（' + (people[v].code || '空白') + (people[v].off ? '，休假中' : '') + '）' : v ? '不在今天的名單' : '')}">${esc(v)}</td>`).join('') +
            `<td>${edit && extra ? `<button class="x" data-del="${k}" title="刪除這列">✕</button>` : ''}</td></tr>`;
        }).join('') + '</table>';
      w.scrollLeft = left;
      paintSel(); drawHours(); drawCal();
    };
    const setCell = (r, h, v) => {
      if (!edit) return;
      v = String(v ?? '').trim();
      const byName = D.people.find(p => p.name === v);   // 打姓名也可以
      if (byName) v = String(byName.num);
      if (rows[r].cells[h] === v) return;
      rows[r].cells[h] = v; setDirty(true);
    };

    // ---- 每人時數（同 4.2 版 AA 欄：值班＋救護＋外勤，不含休息） ----
    const drawHours = () => {
      const hrs = {}, rest = {};
      rows.forEach(r => r.cells.forEach(v => { if (!v || v === ALL) return; (r.type === '休息' ? rest : hrs)[v] = ((r.type === '休息' ? rest : hrs)[v] || 0) + 1; }));
      const C = D.colors || {}, yd = D.yesterday || {};
      $('#hrs').innerHTML = `<h2>今天在隊 ${D.people.length} 人</h2><div class="muted">點一列，格子裡這個人會標出來。</div>
        <table class="hours"><tr><th>番號</th><th>姓名</th><th>班別</th><th>時數</th><th>休息</th><th title="昨天的班別">昨日</th></tr>` +
        D.people.concat(D.off.filter(p => hrs[p.num] || rest[p.num]).map(p => Object.assign({ off: true }, p))).map(p => { const k = String(p.num); return `<tr data-num="${k}" class="${hl === k ? 'on' : ''}"${!p.off && C['班:' + p.code] ? ` style="background:${esc(C['班:' + p.code])}"` : ''}><td>${esc(p.num)}</td><td>${esc(p.name)}${p.status === '不計人力' ? '<span class="muted">（不計人力）</span>' : ''}${p.off ? '<span class="muted">（休假）</span>' : ''}</td><td>${esc(p.code)}</td><td>${hrs[k] || ''}</td><td>${rest[k] || ''}</td><td>${esc(yd[p.name] || '')}</td></tr>`; }).join('') +
        '</table>';
    };

    // ---- 新增外勤 ----
    const drawAdd = () => {
      if (!edit) return;
      $('#addx').innerHTML = `<div class="hbar"><h2>新增勤務</h2><button id="addgo">加入勤務</button></div>
        <div class="row"><select id="it">${D.items.map((x, k) => `<option value="${k}">${esc(x.name)}</option>`).join('')}</select>
          <input id="itx" placeholder="內容" size="10" hidden><select id="itw" hidden title="綠色＝這半年已經排過"></select>
          <select id="st">${HOURS.map((h, i) => `<option value="${i}">${h}</option>`).join('')}</select> 到
          <select id="en"></select></div>
        <div class="muted">勾要出勤的人（<span class="busytag">橘色</span>＝那段時間已經有排${'<span id="drtag" hidden>；<span class="drilltag">綠色</span>＝這個月駕訓已滿</span>'}）：</div><div class="chips" id="who"></div>
        <div class="muted">沒勾人就加一列空的，之後再填。</div>`;
      const it = () => D.items[Number($('#it').value)];
      const refresh = () => {
        // 水源：內容改成梯次下拉選單，這半年已排過的綠色
        const isWater = it().name === '水源';
        $('#itx').hidden = isWater || !it().label.includes('{}');
        $('#itw').hidden = !isWater;
        if (isWater) {
          const half = waterHalf(D.date), cur = $('#itw').value, list = D.water || [];
          $('#itw').innerHTML = list.map(w => `<option value="${esc(w.batch)}" class="${w[half] ? 'wdone' : ''}">${esc(w.batch)}${w[half] ? '（已排 ' + esc(w[half]) + '）' : ''}</option>`).join('');
          $('#itw').value = list.some(w => w.batch === cur) ? cur : ((list.find(w => !w[half]) || list[0] || {}).batch || '');
          $('#itw').classList.toggle('wdone', !!(list.find(w => w.batch === $('#itw').value) || {})[half]);
        }
        $('#drtag').hidden = it().name !== '駕訓';
        const a = Number($('#st').value), b = Number($('#en').value);
        const busy = new Set(); for (let h = a; h < b; h++) busyAt(h).forEach(v => busy.add(v));
        const checked = new Set([...main.querySelectorAll('#who input:checked')].map(x => x.value));
        // 選「駕訓」時，這個月駕訓已滿的人換顏色（那段時間已經有排的橘色優先）
        const full = new Set(it().name === '駕訓' ? (D.drill || []).filter(drillDone).map(r => r.name) : []);
        const tag = p => (busy.has(String(p.num)) ? ['busy', '這段時間已經有排'] : full.has(p.name) ? ['drilled', '這個月駕訓已滿'] : ['', '']);
        const box = p => `<label class="${tag(p)[0]}" title="${tag(p)[1]}"><input type="checkbox" value="${p.num}" ${checked.has(String(p.num)) ? 'checked' : ''}>${esc(p.num)} ${esc(p.name)}${p.code && p.off ? `<small>${esc(p.code)}</small>` : ''}</label>`;
        $('#who').innerHTML = D.people.map(box).join('') +
          `<div class="sep"></div><label class="allbox" title="那段時間沒排其他勤務的在隊人員全部參加；休假來參加的人另外勾"><input type="checkbox" value="${ALL}" ${checked.has(ALL) ? 'checked' : ''}>${ALL_TEXT}</label>` +
          (D.off.length ? `<div class="sep">休假中（外勤可以排）</div>` + D.off.map(p => box(Object.assign({ off: true }, p))).join('') : '');
      };
      // 結束時間只列起始之後的，選了起始就自動跳到下一個小時（同 4.2 版表單）
      const ends = () => {
        const a = Number($('#st').value);
        $('#en').innerHTML = range(a + 1, 25).map(i => `<option value="${i}">${hourLabel(i)}</option>`).join('');
        $('#en').value = a + 1;
      };
      $('#st').onchange = () => { ends(); refresh(); };
      $('#it').onchange = $('#en').onchange = refresh;
      $('#itw').onchange = refresh;
      $('#st').value = 0; ends();
      $('#addgo').onclick = () => {
        const x = it(), a = Number($('#st').value), b = Number($('#en').value);
        const content = x.name === '水源' ? $('#itw').value : $('#itx').value.trim();
        if (x.label.includes('{}') && !content) { $('#msg').textContent = `請輸入「${x.name}」的內容。`; $('#itx').focus(); return; }
        const label = x.label ? x.label.replace('{}', content) : x.name;
        const who = [...main.querySelectorAll('#who input:checked')].map(i => i.value);
        addOuter(x, label, who.length ? who : [''], a, b);
        $('#msg').textContent = `已加入「${label}」${who.length || 1} 列。`;
        main.querySelectorAll('#who input:checked').forEach(i => { i.checked = false; });
        $('#itx').value = '';
        refresh();
      };
      refresh();
    };
    const addOuter = (x, label, who, a, b, need, evk) => {
      who.forEach(num => {
        const cells = blank();
        if (num) for (let h = a; h < b; h++) cells[h] = String(num);
        rows.push({ type: '外勤', label, item: x.name, place: x.place, text: x.text, code: x.code, category: x.category, cells, need: num ? null : need, ev: evk || '' });
      });
      rows = sortRows(rows);
      setDirty(true); draw();
    };

    // ---- 行事曆 ----
    const evRange = ev => { const a = (ev.start - 8 + 24) % 24; let b = (ev.end - 8 + 24) % 24; if (b <= a) b += 24; return [a, Math.min(b, 24)]; };
    const evKey = ev => ev.duty + '|' + ev.start + '|' + ev.end;
    const evNums = ev => ev.people.map(n => { const p = Object.values(pm()).find(x => x.name === n); return p ? String(p.num) : ''; }).filter(Boolean);
    const canAdd = ev => ev.kind !== '備註';
    // 已加入：外勤列還在（列名或記號對得上）；休息看人還在不在休息列
    const isAdded = ev => {
      if (ev.kind === '休息') {
        const [a, b] = evRange(ev), nums = evNums(ev);
        return nums.length > 0 && nums.every(n => range(a, b).every(h => rows.some(r => r.type === '休息' && r.cells[h] === n)));
      }
      return rows.some(r => r.ev === evKey(ev) || (!r.ev && r.type === '外勤' && r.label === ev.duty));
    };
    const drawCal = () => {
      const evs = D.events || [];
      $('#cal').innerHTML = `<h2>行事曆</h2>` + (D.calendarError ? `<div class="err">讀不到行事曆：${esc(D.calendarError)}</div>` : '') +
        (evs.length ? `<table class="cal">` + evs.map((ev, k) => `<tr><td>${ev.start === null ? '全天' : `${pad(ev.start)}–${pad(ev.end)}`}</td>
          <td class="l">${esc(ev.duty)}${ev.people.length ? '：' + esc(ev.people.join('、')) : ''}${ev.extra ? `${ev.people.length ? '＋' : '：'}${ev.extra} 人待排` : ''}${ev.note ? `<span class="muted">（${esc(ev.note)}）</span>` : ''}${ev.unknown.length ? `<div class="err">找不到：${esc(ev.unknown.join('、'))}</div>` : ''}</td>
          <td>${esc(ev.kind)}</td><td>${edit && canAdd(ev) ? (isAdded(ev) ? '<span class="ok">已加入</span>' : `<button class="plain" data-ev="${k}">加入</button>`) : ''}</td></tr>`).join('') + '</table>'
          : '<div class="muted">今天沒有行事曆事項。</div>') +
        `<div class="muted">讀取當天時會自動帶入；刪掉那一列，這裡就會變回「加入」。指定人的會整段填好，那個人原本在值班、救護的時段會空出來給別人代班（C24）。待排的加一列空的，要排的時段有斜線底。全天的事項只列出來參考。</div>`;
    };
    /** 把行事曆事項放進排班區（不重畫），回傳空出來要代班的格子。 */
    const putEvent = ev => {
      const [a, b] = evRange(ev), nums = evNums(ev), freed = [];
      const x = matchItem(D.items, ev.duty);
      if (ev.kind === '休息') {
        nums.forEach(num => {
          let row = rows.find(r => r.type === '休息' && range(a, b).every(h => !r.cells[h]));
          if (!row) { row = { type: '休息', label: '休息' + (rows.filter(r => r.type === '休息').length + 1), cells: blank() }; rows.push(row); rows = sortRows(rows); }
          for (let h = a; h < b; h++) row.cells[h] = num;
        });
        return freed;
      }
      if (ev.kind === '指定人') nums.forEach(num => rows.forEach(r => { if (DUTY_TYPES.includes(r.type)) for (let h = a; h < b; h++) if (r.cells[h] === num) { r.cells[h] = ''; freed.push(`${num} ${r.type} ${HOURS[h]}`); } }));
      // 指定的人一人一列，再加上「N人」待排的空白列；什麼都沒寫就一列空白
      const who = (ev.kind === '指定人' ? nums : []).concat(Array(ev.extra || 0).fill(''));
      (who.length ? who : ['']).forEach(num => {
        const cells = blank();
        if (num) for (let h = a; h < b; h++) cells[h] = num;
        rows.push({ type: '外勤', label: ev.duty, item: x.name, place: x.place, text: x.text, code: x.code, category: x.category, cells, need: num ? null : range(a, b), ev: evKey(ev) });
      });
      rows = sortRows(rows);
      return freed;
    };
    // 星期一、三、五：外勤帶入大隊送公文 17–18（人之後再填）
    const docDay = d => [1, 3, 5].includes(new Date(d.date + 'T12:00:00+08:00').getDay()) && d.items.some(x => x.name === '大隊送公文');
    const putDoc = () => {
      const doc = D.items.find(x => x.name === '大隊送公文');
      rows.push({ type: '外勤', label: doc.label || doc.name, item: doc.name, place: doc.place, text: doc.text, code: doc.code, category: doc.category, cells: blank(), need: [HOURS.indexOf('17')], ev: 'doc' });
      rows = sortRows(rows);
    };
    const addEvent = k => {
      const ev = D.events[k], freed = putEvent(ev);
      skip = skip.filter(x => x !== evKey(ev));
      setDirty(true); draw(); drawAdd();
      $('#msg').textContent = `已加入「${ev.duty}」。` + (freed.length ? `空出來要找人代班：${freed.join('、')}。` : '');
    };
    const range = (a, b) => [...Array(Math.max(b - a, 0))].map((_, j) => a + j);
    const pad = n => String(n).padStart(2, '0');

    /** 今天的救護訓練（車輛／救護訓練表那一列），沒有就 undefined。 */
    const trainOf = d => (d.trains || []).slice(1).find(r => Number(r[0]) === Number(d.date.slice(8)));
    /** 今天要不要車輛保養：車輛表這個月有資料就看當天那一欄有沒有車；沒資料就看星期（六日不保養）。 */
    const carDay = d => {
      const dd = Number(d.date.slice(8)), tab = d.cars || [], head = tab[0] || [], body = tab.slice(1);
      const ci = head.findIndex((v, i) => i >= 3 && Number(v) === dd);
      const filled = body.some(r => r.some((v, i) => i >= 3 && String(v == null ? '' : v).trim()));
      if (ci >= 0 && filled) return body.some(r => String(r[ci] == null ? '' : r[ci]).trim() !== '');
      const wd = new Date(d.date + 'T12:00:00+08:00').getDay();
      return wd !== 0 && wd !== 6;
    };

    // ---- 檢查 ----
    const check = () => {
      const out = [], people = pm(), mk = {};
      const add = (level, msg, cells = []) => { out.push({ level, msg }); cells.forEach(([r, h]) => { mk[r + ',' + h] = 1; }); };
      const hoursText = hs => hs.map(h => HOURS[h]).join('、');
      const duty = r => r.type !== '休息';
      const restDef = new Set(D.defs.filter(x => x.kind === '休息').map(x => x.name));
      // 重複、不在隊
      for (let h = 0; h < 24; h++) {
        const at = {};
        rows.forEach((r, k) => { const v = r.cells[h]; if (v && v !== ALL) (at[v] = at[v] || []).push(k); });
        Object.entries(at).forEach(([v, ks]) => {
          if (!people[v]) add('錯誤', `${HOURS[h]} 時：${v} 不在今天的名單`, ks.map(k => [k, h]));
          else if (people[v].off) {
            const bad = ks.filter(k => FIXED_TYPES.includes(rows[k].type));
            if (bad.length) add('錯誤', `${HOURS[h]} 時：${v} ${people[v].name} 休假中（${people[v].code}），只能排外勤`, bad.map(k => [k, h]));
          }
          if (ks.length > 1) add('錯誤', `${HOURS[h]} 時：${v} 重複（${ks.map(k => rows[k].label).join('、')}）`, ks.map(k => [k, h]));
        });
      }
      // 值班、一救要排滿；二救 08–19（同 4.2 版）
      rows.forEach((r, k) => {
        if (r.type === '值班' || r.type === '一救') {
          const empty = range(0, 24).filter(h => !r.cells[h]);
          if (empty.length) add('錯誤', `${r.label} 沒排：${hoursText(empty)}`, empty.map(h => [k, h]));
        }
      });
      const second = rows.map((r, k) => [r, k]).filter(([r]) => r.type === '二救');
      if (second.length) {
        const empty = range(0, 12).filter(h => second.some(([r]) => !r.cells[h]));
        if (empty.length) add('提醒', `二救 08–19 有空格：${hoursText(empty)}`);
      }
      // 救護下來直接接值班（C02）
      const duty0 = rows.findIndex(r => r.type === '值班');
      if (duty0 >= 0) for (let h = 1; h < 24; h++) {
        const v = rows[duty0].cells[h];
        if (!v || v === rows[duty0].cells[h - 1]) continue;
        const k = rows.findIndex(r => (r.type === '一救' || r.type === '二救') && r.cells[h - 1] === v);
        if (k >= 0) add('錯誤', `${v} 救護下來 ${HOURS[h]} 時直接接值班`, [[duty0, h], [k, h - 1]]);
      }
      D.people.forEach(p => {
        const n = String(p.num), def = defOf(p.code);
        const own = new Set(def ? def.hours.map(h => def.kind + HOURS.indexOf(h)) : []);
        const work = range(0, 24).map(h => rows.some(r => duty(r) && r.cells[h] === n && r.category !== '訓練'));
        const restH = range(0, 24).filter(h => rows.some(r => r.type === '休息' && r.cells[h] === n));
        // 連續服勤超過 8 小時（訓練不算；值宿的人除外，同 4.2 版）
        if (!(def && def.kind === '值班')) {
          let run = 0, max = 0; work.forEach(w => { run = w ? run + 1 : 0; max = Math.max(max, run); });
          if (max > D.settings.maxRun) add('提醒', `${n} ${p.name} 連續服勤 ${max} 小時（上限 ${D.settings.maxRun}）`);
        }
        if (!restH.length) add('提醒', `${n} ${p.name} 沒有排休息`);
        else if (restH.length < D.settings.restHours) add('提醒', `${n} ${p.name} 休息只有 ${restH.length} 小時（原則 ${D.settings.restHours} 小時）`);
        // 22–06 休息：只有幹部（番號個位數）或「長」這類休息班
        const late = restH.filter(h => h >= 14 && h < 22);
        if (late.length && Number(n) >= 10 && !restDef.has(p.code)) add('提醒', `${n} ${p.name} 休息排在 ${hoursText(late)}（22–06 原則上只有幹部）`);
        const extra = range(0, 24).filter(h => rows.some(r => duty(r) && r.cells[h] === n && !own.has(r.type + h)));
        // 前一天上 B 班的人，隔天 12 點前不排值班
        const yb = (D.yesterday || {})[p.name];
        if (yb && /^B/i.test(yb)) {
          const early = range(0, 4).filter(h => rows.some(r => groupOf(r) === '值班' && r.cells[h] === n));
          if (early.length) add('提醒', `${n} ${p.name} 昨天 ${yb} 班，12 點前排了值班：${hoursText(early)}`, early.map(h => [rows.findIndex(r => groupOf(r) === '值班' && r.cells[h] === n), h]));
        }
        if (Number(n) === 1 && extra.length) add('提醒', `分隊長有排班：${hoursText(extra)}`);
      });
      const low = range(0, 24).filter(h => standby(h).length < minAt(h));
      if (low.length) add('提醒', `備勤人數低於下限：${low.map(h => HOURS[h] + '（' + standby(h).length + '/' + minAt(h) + '）').join('、')}`);
      const many = range(0, 24).filter(h => rows.filter(r => r.type === '休息' && r.cells[h]).length > D.settings.restMax);
      if (many.length) add('提醒', `同時休息超過 ${D.settings.restMax} 人：${hoursText(many)}`);
      // 外勤列沒排到人：整列空白才算（時段可能臨時調整，不看原本的時段；同 4.2 版）
      rows.forEach(r => { if (r.type === '外勤' && !r.cells.some(Boolean)) add('提醒', `外勤「${r.label}」還沒排人`); });
      // 水源：這個梯次這半年已經在別天排過
      const half = waterHalf(D.date), today = dayLabel(D.date);
      rows.forEach(r => {
        const m = r.item === '水源' && String(r.label).match(/第\s*(.+?)\s*梯/); if (!m) return;
        const w = (D.water || []).find(x => x.batch === m[1]);
        if (w && w[half] && w[half] !== today) add('提醒', `水源第 ${m[1]} 梯這半年已經排過（${w[half]}），存檔後會改成今天`);
      });
      const wd = new Date(D.date + 'T12:00:00+08:00').getDay();
      if ([1, 3, 5].includes(wd) && !rows.some(r => r.item === '大隊送公文')) add('提醒', '今天星期' + WEEK[wd] + '，沒有排大隊送公文');
      if (carDay(D) && !nums($('#car').value).length) add('提醒', '今天要車輛保養，還沒排人');
      if (!trainOf(D) && !nums($('#pe').value).length) add('提醒', '體技能教官還沒排人');
      // 教官在訓練時段被排到救護、外勤或休息（值班在分隊不算；訓練類外勤不算）
      // 救護訓練：教官＝救護訓練表的教官番號，時間照表上的時間欄（沒寫就 16–18）；沒有救護訓練：體技能教官 15–17
      {
        const tr = trainOf(D);
        let who, a, b, what;
        if (tr) {
          const tt = String(tr[1] == null ? '' : tr[1]).match(/(\d{1,2})[:：]?(\d{2})?\s*[-~～－]\s*(\d{1,2})/);
          [a, b] = tt ? [Number(tt[1]), Number(tt[3])] : [16, 18];
          who = nums(tr[4]); what = '救護教官';
        } else { [a, b] = [15, 17]; who = nums($('#pe').value); what = '體技能教官'; }
        const idx = [];
        for (let x = a; x !== b && idx.length < 24; x = (x + 1) % 24) idx.push(HOURS.indexOf(pad(x)));
        who.forEach(n => {
          const hit = [];
          idx.forEach(h => rows.forEach((r, k) => {
            if (r.cells[h] !== n || r.type === '值班' || r.category === '訓練') return;
            hit.push([k, h]);
          }));
          if (hit.length) {
            const p = D.people.find(x => String(x.num) === n);
            const hs = [...new Set(hit.map(([, h]) => h))].sort((x, y) => x - y);
            add('提醒', `${n} ${p ? p.name : ''} 是${what}，訓練時段（${pad(a)}–${pad(b)}）排到 ${[...new Set(hit.map(([k]) => rows[k].label))].join('、')}：${hoursText(hs)}`, hit);
          }
        });
      }
      if (!subs().length) add('提醒', '為民服務暨深夜救護備二替還沒排人');
      marks = mk;
      return out;
    };
    const showCheck = list => {
      const errs = list.filter(x => x.level === '錯誤').length;
      $('#chkout').hidden = false;
      $('#chkout').innerHTML = `<h2>檢查結果</h2>` + (list.length
        ? `<div class="muted">錯誤 ${errs} 個、提醒 ${list.length - errs} 個。錯誤的格子在表上用紅框標出來。</div><ul class="chk">` +
          list.map(x => `<li class="${x.level === '錯誤' ? 'e' : 'w'}"><b>${x.level}</b> ${esc(x.msg)}</li>`).join('') + '</ul>'
        : '<div class="ok">都沒問題。</div>');
      draw();
      return errs;
    };

    // ---- 選取、打字、複製貼上（同月班表） ----
    const rng = () => sel && { ra: Math.min(sel.r0, sel.r1), rb: Math.max(sel.r0, sel.r1), ha: Math.min(sel.h0, sel.h1), hb: Math.max(sel.h0, sel.h1) };
    const eachSel = fn => { const r = rng(); for (let a = r.ra; a <= r.rb; a++) for (let h = r.ha; h <= r.hb; h++) fn(a, h); };
    const paintSel = () => {
      main.querySelectorAll('#gw td.sel, #gw td.cur').forEach(c => c.classList.remove('sel', 'cur'));
      if (!sel || !rows[sel.r1]) return;
      eachSel((a, h) => td(a, h).classList.add('sel'));
      td(sel.r1, sel.h1).classList.add('cur');
    };
    const move = (dr, dh, extend) => {
      if (!sel) return;
      const r1 = Math.max(0, Math.min(rows.length - 1, sel.r1 + dr)), h1 = Math.max(0, Math.min(23, sel.h1 + dh));
      sel = extend ? Object.assign(sel, { r1, h1 }) : { r0: r1, h0: h1, r1, h1 };
      paintSel();
    };
    const startEdit = text => {
      if (!edit || !sel) return;
      const { r1: r, h1: h } = sel, c = td(r, h);
      c.innerHTML = '<input class="cell">';
      const inp = c.firstChild;
      inp.value = text ?? rows[r].cells[h];
      editing = inp;
      inp.focus();
      const done = (save, next) => {
        if (editing !== inp) return;
        editing = null;
        if (save) { const v = inp.value; const multi = rng().ra !== rng().rb || rng().ha !== rng().hb; if (multi) eachSel((a, b) => setCell(a, b, v)); else setCell(r, h, v); }
        draw();
        if (next) move(...next, false);
        $('#gw').focus({ preventScroll: true });
      };
      inp.onkeydown = e => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); done(true, rng().ha === rng().hb && rng().ra === rng().rb ? [1, 0] : null); }
        else if (e.key === 'Escape') done(false);
        else if (e.key === 'Tab') { e.preventDefault(); done(true, [0, e.shiftKey ? -1 : 1]); }
      };
      inp.onblur = () => done(true);
    };
    const cellOf = e => { const c = e.target.closest('#gw td[data-r]'); return c && { r: Number(c.dataset.r), h: Number(c.dataset.h) }; };
    const pop = $('#pop');
    $('#gw').addEventListener('mousedown', e => {
      if (e.target.closest('input, button')) return;
      const c = cellOf(e); if (!c) return;
      e.preventDefault(); $('#gw').focus({ preventScroll: true });
      sel = e.shiftKey && sel ? Object.assign(sel, { r1: c.r, h1: c.h }) : { r0: c.r, h0: c.h, r1: c.r, h1: c.h };
      dragging = true; paintSel();
    });
    $('#gw').addEventListener('mouseover', e => { if (!dragging) return; const c = cellOf(e); if (c) { Object.assign(sel, { r1: c.r, h1: c.h }); paintSel(); } });
    $('#gw').addEventListener('click', e => {
      const del = e.target.closest('button[data-del]');
      if (del) {
        const gone = rows.splice(Number(del.dataset.del), 1)[0];
        const key = gone.ev || (gone.item === '大隊送公文' ? 'doc' : '');
        if (key && !rows.some(r => r.ev === key)) skip = skip.concat(key);   // 自動帶入的被 ✕ 掉：之後不再帶
        sel = null; setDirty(true); draw(); drawAdd(); return;
      }
      const lbl = edit && e.target.closest('th.rl');
      if (lbl && !lbl.querySelector('input')) {
        const k = Number(lbl.dataset.row);
        lbl.innerHTML = `<input class="cell" value="${esc(rows[k].label)}">`;
        const inp = lbl.firstChild; inp.focus(); inp.select();
        const fin = () => { const v = inp.value.trim(); if (v && v !== rows[k].label) { rows[k].label = v; setDirty(true); } draw(); };
        inp.onblur = fin; inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') inp.blur(); if (ev.key === 'Escape') { inp.value = rows[k].label; inp.blur(); } };
      }
    });
    // 編輯中的輸入框如果被重畫掉（不在畫面上了），就不算編輯中，免得整張表卡住不能打字
    const isEditing = () => { if (editing && !editing.isConnected) editing = null; return !!editing; };
    $('#gw').addEventListener('keydown', e => {
      if (!sel || isEditing()) return;
      const k = e.key, ctrl = e.ctrlKey || e.metaKey;
      const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (arrows[k]) { e.preventDefault(); move(...arrows[k], e.shiftKey); }
      else if (k === 'Tab') { e.preventDefault(); move(0, e.shiftKey ? -1 : 1, false); }
      else if (k === 'Enter') { e.preventDefault(); move(1, 0, false); }
      else if (k === 'F2') { e.preventDefault(); startEdit(); }
      else if ((k === 'Delete' || k === 'Backspace') && edit) { e.preventDefault(); eachSel((a, h) => setCell(a, h, '')); draw(); }
      else if (k.length === 1 && !ctrl && !e.altKey && edit) { e.preventDefault(); startEdit(k); }
    });
    // 中文輸入法開始打字：只有在選取格子時才開格子輸入框；在勤務名稱等輸入框裡打字不要搶走
    $('#gw').addEventListener('compositionstart', e => { if (e.target.closest('input, select, textarea')) return; if (!isEditing() && sel && edit) startEdit(''); });
    const focused = () => main.querySelector('#gw:focus');
    const onCopy = e => {
      if (!main.isConnected) return document.removeEventListener('copy', onCopy);
      if (!sel || isEditing() || !focused()) return;
      const r = rng(), out = [];
      for (let a = r.ra; a <= r.rb; a++) out.push(rows[a].cells.slice(r.ha, r.hb + 1).join('\t'));
      e.clipboardData.setData('text/plain', out.join('\n')); e.preventDefault();
    };
    const onPaste = e => {
      if (!main.isConnected) return document.removeEventListener('paste', onPaste);
      if (!edit || !sel || isEditing() || !focused()) return;
      e.preventDefault();
      const block = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n$/, '').split('\n').map(r => r.split('\t'));
      const r = rng();
      if (block.length === 1 && block[0].length === 1) eachSel((a, h) => setCell(a, h, block[0][0]));
      else block.forEach((row, i) => row.forEach((v, j) => { if (rows[r.ra + i] && r.ha + j < 24) setCell(r.ra + i, r.ha + j, v); }));
      draw();
    };
    const up = () => { dragging = false; };
    const close = e => {
      if (!main.isConnected) { document.removeEventListener('click', close); document.removeEventListener('mouseup', up); return; }
      if (!e.target.closest('#pop, td[data-sb]')) pop.hidden = true;
    };
    document.addEventListener('copy', onCopy); document.addEventListener('paste', onPaste);
    document.addEventListener('click', close); document.addEventListener('mouseup', up);

    $('#body').addEventListener('click', e => {
      const tr = e.target.closest('#hrs tr[data-num]');
      if (tr) { hl = hl === tr.dataset.num ? '' : tr.dataset.num; draw(); }
      const ev = e.target.closest('#cal button[data-ev]');
      if (ev && !ev.disabled) addEvent(Number(ev.dataset.ev));
    });

    // ---- 讀取、存檔 ----
    // mode：draft＝還沒存檔的草稿、saved＝資料庫的存檔、fresh＝從月班表帶入固定班＋行事曆
    const start = (d, mode, done) => {
      D = d; marks = {}; sel = null; hl = '';
      let freed = [];
      const draft = dayDrafts()[d.date];
      if (mode === 'draft') rows = draft.rows;
      else if (mode === 'saved') rows = sortRows(d.saved.rows.map(r => Object.assign({}, r, { cells: r.cells.concat(blank()).slice(0, 24).map(String) })));
      else rows = fixedRows().rows;
      skip = mode === 'draft' ? draft.skip || [] : mode === 'saved' ? d.saved.skip || [] : [];
      // 自動帶入的勤務（行事曆、一三五大隊送公文）：沒有在排班區、也沒被 ✕ 掉的就帶進來。
      // 新的一天全部帶；草稿或存過檔的（今天以後）只補外勤，休息不補（可能是手動改掉的）。以前的日子不動。
      const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const added = [];
      if (mode === 'fresh' || d.date >= today) {
        (d.events || []).filter(canAdd).filter(ev => (mode === 'fresh' || ev.kind !== '休息') && !isAdded(ev) && !skip.includes(evKey(ev)))
          .forEach(ev => { freed = freed.concat(putEvent(ev)); added.push(ev.duty); });
        if (docDay(d) && !rows.some(r => r.item === '大隊送公文') && !skip.includes('doc')) { putDoc(); added.push('大隊送公文'); }
      }
      // 備註：常態備註，除非有人改，不然一直留著；只有看以前已存檔的日子才顯示那天存的備註
      standing = !(d.saved && mode !== 'fresh' && d.date < today);
      $('#memo').value = standing ? d.memo.text : mode === 'draft' && draft.memo ? draft.memo : d.saved.memo;
      $('#memoinfo').textContent = standing ? (d.memo.by ? `常態備註，${d.memo.by} ${d.memo.at} 改的；改了會自動存，每天都看得到。` : '常態備註：改了會自動存，每天都看得到。') : '這是那天存檔的備註（以前的日子）。';
      // 車輛保養＝值宿的人（直接帶入）；二替不預填（2026-11-11 瑋哥）；存過的照存檔
      const byKind = test => d.people.filter(p => { const df = defOf(p.code); return df && test(df); }).sort((a, b) => a.code.localeCompare(b.code)).map(p => String(p.num));
      const pick = (k, dflt) => (mode === 'draft' && draft[k] ? draft[k] : mode === 'saved' && d.saved[k] ? d.saved[k] : dflt);
      $('#car').value = pick('car', byKind(df => df.kind === '值班')).join('.');
      // 不用保養的日子（車輛表當天沒有任何車要保養；這個月車輛表還沒資料就看星期，六日不保養）：不能輸入
      const noCar = !carDay(d);
      if (noCar) $('#car').value = '';
      $('#car').disabled = !edit || noCar;
      $('#car').placeholder = noCar ? '今天不保養' : '';
      // 體技能教官＝值宿的人（預設，可改）；有救護訓練的日子沒有體技能訓練，不能輸入
      const noPe = !!trainOf(d);
      $('#pe').value = noPe ? '' : pick('pe', byKind(df => df.kind === '值班').slice(0, 1)).join('.');
      $('#pe').disabled = !edit || noPe;
      $('#pe').placeholder = noPe ? '救護訓練' : '';
      const sb = pick('sub', []);
      $('#sub1').value = sb[0] || ''; $('#sub2').value = sb.slice(1).join('.');
      const tr = (d.trains || []).slice(1).find(r => Number(r[0]) === Number(d.date.slice(8)));
      $('#teach').innerHTML = tr && String(tr[4]).trim() ? `今日救護教官：<b>${esc(tr[4])}</b>` : '';
      $('#body').hidden = false; $('#chkout').hidden = true;
      const savedTxt = d.saved ? `<b>已存檔</b>（${esc(d.saved.savedBy)} ${esc(d.saved.savedAt)}）` : '還沒存檔';
      $('#info').innerHTML = `${esc(d.date)}（${esc(WEEK[new Date(d.date + 'T12:00:00+08:00').getDay()])}）　${savedTxt}` +
        ({ draft: '　<b class="warnt">顯示的是還沒存檔的修改</b>，按「存檔」才會存進資料庫' +
             (d.saved ? '　<button class="plain" id="toSaved">改看存檔的內容</button>' : ''),
           saved: '，改完再存就是異動' + (draft ? `<div class="warnt">這台電腦還有這天沒存檔的修改（${esc(new Date(draft.at + 8 * 3600e3).toISOString().slice(5, 16).replace('T', ' '))}），現在顯示的是存檔的內容。 <button class="plain" id="toDraft">改看我沒存檔的修改</button></div>` : ''), fresh: d.saved ? '　現在顯示的是重新帶入的固定班，存檔會蓋掉原本的' : '　已帶入固定班和行事曆' })[mode] +
        (mode !== 'fresh' && added.length ? `<div class="warnt">新帶入：${esc(added.join('、'))}（不用排就按那一列右邊的 ✕，之後就不會再帶）</div>` : '') +
        (freed.length ? `<div class="err">行事曆指定人空出來、要找人代班：${esc(freed.join('、'))}</div>` : '');
      // 看存檔的內容時，這台電腦的草稿先留著（按「改看我沒存檔的修改」還能叫回來；一動到格子就會被取代）
      setDirty(mode === 'draft' || (mode === 'fresh' && !!d.saved) || (mode === 'saved' && added.length > 0), mode === 'saved' && !!draft && !added.length);
      const sw = (id, m2) => { const b = $(id); if (b) b.onclick = () => start(D, m2); };
      sw('#toSaved', 'saved'); sw('#toDraft', 'draft');
      draw(); drawAdd();
      $('#msg').textContent = done || '';
    };
    const load = done => {
      $('#msg').textContent = '讀取中…';
      const [y, m] = ym($('#date').value);
      const table = kind => call('getTable', y, m, kind).then(t => t.rows).catch(() => []);
      const drill = call('getDrill', y, m).then(r => r.rows).catch(() => []);
      const water = call('getWater', y).then(r => r.rows).catch(() => []);
      return Promise.all([call('getDay', $('#date').value), table('車輛'), table('救護訓練'), drill, water])
        .then(([d, car, train, dr, wa]) => Object.assign(d, { cars: car, trains: train, drill: dr, water: wa }))
        .then(d => {
          // 有草稿也有存檔：存檔比草稿新（例如別人在別台電腦存過）就先顯示存檔
          const dr = dayDrafts()[d.date], savedAt = d.saved && Date.parse(String(d.saved.savedAt).replace(' ', 'T') + ':00+08:00');
          start(d, dr && !(d.saved && savedAt > dr.at) ? 'draft' : d.saved ? 'saved' : 'fresh', done);
        })
        .catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    $('#date').onchange = () => load();
    if (edit) {
      $('#chk').onclick = () => { if (D) showCheck(check()); };
      $('#refix').onclick = () => { if (D && confirm('把格子全部清掉，重新從月班表帶入固定班和行事曆？外勤和休息也會清掉。')) start(D, 'fresh', '已重新帶入。'); };
      $('#drop').onclick = () => {
        if (!D || !confirm('放棄這一天還沒存檔的修改？')) return;
        dirty = false; saveDraft(); load('已放棄修改。');
      };
      $('#addR').onclick = () => { rows.push({ type: '休息', label: '休息' + (rows.filter(r => r.type === '休息').length + 1), cells: blank() }); rows = sortRows(rows); setDirty(true); draw(); };
      // 常態備註：停手 1.5 秒自動存（不用按存檔）；以前日子的備註跟著那天存檔
      $('#memo').oninput = () => {
        if (!standing) return setDirty(true);
        $('#memoinfo').textContent = '備註還沒存…';
        clearTimeout(memoTimer);
        memoTimer = setTimeout(() => call('saveMemo', $('#memo').value)
          .then(m => { D.memo = m; $('#memoinfo').textContent = `常態備註已存（${m.by} ${m.at}），每天都看得到。`; })
          .catch(e => { $('#memoinfo').textContent = '備註存不進去：' + e.message; }), 1500);
      };
      $('#car').oninput = $('#pe').oninput = $('#sub1').oninput = $('#sub2').oninput = () => setDirty(true);
      $('#save').onclick = () => { doSave().catch(e => { if (e) $('#msg').textContent = '錯誤：' + e.message; }); };
    }
    // 停休登記（存檔時一起寫進停休表，以勤務表為準）：
    //   休假的人被排勤務（休息列不算）：停休，排幾小時記負幾小時；
    //   休息超時（補休，正數）：班別是「長」這種休息班的人，自己班的時段（20–08）不算，其他時段的休息都算；其他人每天 2 小時以內不算，超過的算。
    const otOfDay = () => {
      const out = {}, add = (name, x) => { if (x) out[name] = (out[name] || 0) + x; };
      const hoursOf = (k, test) => range(0, 24).filter(h => rows.some(r => test(r) && r.cells[h] === k));
      D.off.forEach(p => add(p.name, -hoursOf(String(p.num), r => r.type !== '休息').length));   // 停休：負數
      D.people.forEach(p => {
        const rh = hoursOf(String(p.num), r => r.type === '休息'), def = defOf(p.code);
        add(p.name, def && def.kind === '休息' ? rh.filter(h => !def.hours.includes(HOURS[h])).length : Math.max(0, rh.length - (Number(D.settings.restHours) || 2)));
      });
      return out;
    };
    // 存檔（「輸出勤務表」也會先存檔）；存完重新讀取。取消或失敗時 reject
    // before：檢查通過、開始存檔前要先做的事（輸出勤務表用來先打開勤務表，存檔在後面跑）
    const doSave = before => {
      const errs = showCheck(check());
      if (errs && !confirm(`還有 ${errs} 個錯誤，仍要存檔嗎？`)) return Promise.reject(null);
      if (before) before();
      $('#msg').textContent = '存檔中…';
      const used = new Set(rows.flatMap(r => r.cells).filter(Boolean));
      const day = {
        rows: rows.map(r => ({ label: r.label, cells: r.cells, type: r.type, place: r.place || '', text: r.text || '', code: r.code || '', category: r.category || '', item: r.item || '', ev: r.ev || '' })),
        people: D.people.concat(D.off.filter(p => used.has(String(p.num)))).map(p => ({ num: p.num, name: p.name, code: p.code })), memo: $('#memo').value,
        car: nums($('#car').value), pe: nums($('#pe').value), sub: subs(), skip, ot: otOfDay(),
      };
      return call('saveDay', D.date, day, D.version).then(r => {
        dirty = false; saveDraft();
        const ot = day.ot, names = Object.keys(ot);
        const note = (names.length ? `停補休登記：${names.map(n => n + ' ' + ot[n]).join('、')}。` : '') +
          (r.otError ? `（停補休登記沒寫進去：${r.otError}）` : '') + (r.drillError ? `（駕訓登記沒更新：${r.drillError}）` : '') + (r.waterError ? `（水源登記沒更新：${r.waterError}）` : '');
        // 不重新讀整天（很慢）：版本號和「已存檔」直接更新在畫面上；駕訓登記另外在背景重讀（新增勤務的「駕訓已滿」顏色用）
        D.version = r.version;
        D.saved = Object.assign({}, day, { rows: day.rows.map(x => Object.assign({}, x, { cells: x.cells.slice() })), savedBy: me.name, savedAt: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') });
        start(D, 'saved', (r.existed ? '已異動存檔。' : '已存檔。') + note);
        const [y, m] = ym(D.date);
        call('getDrill', y, m).then(x => { D.drill = x.rows; }).catch(() => {});
        call('getWater', y).then(x => { D.water = x.rows; drawAdd(); }).catch(() => {});
      });
    };
    // 輸出勤務表＝存檔＋輸出（停休、駕訓登記跟著存檔一起更新）；只能看的人直接輸出
    $('#out').onclick = () => {
      if (!D) return;
      if (!edit) return showSheet();
      // 先打開勤務表（用畫面上現在的內容），存檔在後面跑，存完在勤務表上方顯示結果
      const note = (t, cls) => { const e = document.getElementById('ssave'); if (e) { e.className = cls; e.textContent = t; } };
      let shown = null;
      doSave(() => { shown = showSheet().then(() => note('存檔中…（可以先下載、列印）', 'muted')); })
        .then(() => (shown || Promise.resolve()).then(() => note($('#msg').textContent, 'ok')))
        .catch(e => { if (!e) return; $('#msg').textContent = '錯誤：' + e.message; (shown || Promise.resolve()).then(() => note('存檔失敗：' + e.message + '（勤務表內容還沒存進資料庫，請關掉勤務表再存一次）', 'err')); });
    };
    // 勤務表蓋在整個畫面上、直接掛在 body 底下，列印時只印它
    const sheetBox = () => {
      let el = document.getElementById('sheet');
      if (!el) {
        el = document.createElement('div'); el.id = 'sheet'; el.className = 'sheetwrap';
        el.addEventListener('click', e => {
          if (e.target.closest('#sclose')) el.remove();
          if (e.target.closest('#sprint')) print();
        });
        document.body.appendChild(el);
      }
      return el;
    };

    // ---- 輸出勤務表：版面照 4.2 版「勤務表」工作表（sheet42.js），內容照 VBA OutPutWork ----
    const need42 = () => (window.SHEET42 ? Promise.resolve() : new Promise((ok, bad) => {
      const s = document.createElement('script'); s.src = 'sheet42.js?v=' + Date.now();
      s.onload = ok; s.onerror = () => bad(new Error('勤務表版面載入失敗，請檢查網路'));
      document.head.appendChild(s);
    }));
    const showSheet = () => need42().then(() => {
      const V = {};                                  // 儲存格位址 → 內容
      const [y, m, dd] = D.date.split('-').map(Number);
      const wd = WEEK[new Date(D.date + 'T12:00:00+08:00').getDay()];
      const n = p => Number(p.num);
      const join = a => a.filter(x => x !== '' && x != null).join('.');
      const COLS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      const set = (col, row, v) => { V[COLS[col - 1] + row] = v == null ? '' : String(v); };
      const at = (r, h) => (r ? r.cells[h] || '' : '');
      const firstOf = t => rows.find(r => r.type === t);
      const second = t => rows.filter(r => r.type === t)[1];

      // 標題（A1）
      V.A1 = `臺 中 市 政 府 消 防 局 第 三 救 災 救 護 大 隊 霧 峰 分 隊 ${D.headcount} 人 勤 務 分 配 表    日期: ${y - 1911} 年 ${m} 月 ${dd} 日 星期${wd}       主管:`;

      // 值班、91、92、休息、三種外勤（第 3–9 列）
      HOURS.forEach((x, h) => {
        const col = h + 3;
        set(col, 3, join(rows.filter(r => groupOf(r) === '值班').map(r => at(r, h))));
        set(col, 4, join(rows.filter(r => groupOf(r) === '一救').map(r => at(r, h))));
        set(col, 5, join(rows.filter(r => groupOf(r) === '二救').map(r => at(r, h))));
        set(col, 6, join(rows.filter(r => r.type === '休息').map(r => at(r, h))));
        ['防災宣導', '水源調查', '其他臨時勤務'].forEach((place, i) =>
          set(col, 7 + i, join(rows.filter(r => r.type === '外勤' && r.place === place).map(r => (at(r, h) === ALL ? ALL_TEXT : at(r, h))))));
      });
      // 在隊全體同仁：那幾個小時的格子合併成一格，寫「在隊全體同仁.其他人」
      const merges = [];
      ['防災宣導', '水源調查', '其他臨時勤務'].forEach((place, i) => {
        const list = rows.filter(r => r.type === '外勤' && r.place === place);
        list.filter(r => r.cells.includes(ALL)).forEach(r => {
          const a = r.cells.indexOf(ALL); let b = a; while (b < 24 && r.cells[b] === ALL) b++;
          if (merges.some(x => x.row === 7 + i && x.a < b && a < x.b)) return;
          const others = [];
          for (let h = a; h < b; h++) list.forEach(x => { const v = x.cells[h]; if (v && v !== ALL && !others.includes(v)) others.push(v); });
          for (let h = a; h < b; h++) set(h + 3, 7 + i, '');
          set(a + 3, 7 + i, [ALL_TEXT].concat(others).join('.'));
          if (b - a > 1) merges.push({ row: 7 + i, a, b });
        });
      });

      // 備註、搶救演練及訓練（同 VBA：同一個勤務、同一個開始時間的人用「.」接在後面）
      const lines = texts => {
        let out = '', last = null;
        rows.filter(r => r.type === '外勤' && texts.includes(r.text)).forEach(r => {
          const a = r.cells.findIndex(Boolean); if (a < 0) return;
          let b = a; while (b < 24 && r.cells[b]) b++;
          // 休假被排來的人番號後面加（停休）；「全」寫成在隊全體同仁
          const v = r.cells[a], who = v === ALL ? ALL_TEXT : (pm()[v] || {}).off ? v + '(停休)' : v;
          if (last && last.label === r.label && last.a === a) out += '.' + who;
          else { out += `  (${HOURS[a]}-${b >= 24 ? '08' : HOURS[b]}時)${r.label}:${who}`; last = { label: r.label, a }; }
        });
        return out;
      };
      const sub = subs(), car = nums($('#car').value);
      V.C10 = '為民服務暨深夜救護備二替人員:' + sub.join('.') + '  ' + lines(['備註']);
      const tr = (D.trains || []).slice(1).find(r => Number(r[0]) === dd);
      // 救護訓練時間照「車輛／救護訓練」表的時間欄（16:00-18:00 → 16-18）
      const tt = tr && String(tr[1]).match(/(\d{1,2})[:：]?(\d{2})?\s*[-~～－]\s*(\d{1,2})/);
      const tTime = tt ? `${Number(tt[1])}-${Number(tt[3])}` : '16-18';
      V.C11 = (tr ? `(${tTime}時)救護訓練-${tr[2]}:${tr[4]}` : `(15-17時)體技能訓練:${nums($('#pe').value).join('.')}`) + lines(['搶救演練及訓練', 'C']);
      const head = (D.cars || [])[0] || [], ci = head.findIndex((v, i) => i >= 3 && Number(v) === dd);
      V.C12 = '保養試車 ' + (ci < 0 ? '' : (D.cars || []).slice(1).filter(r => r[ci]).map(r => `${r[2]}(${r[ci]}) `).join('')) +
        car.map(x => ':' + x).join('') + '   (0800-0815)個人裝備測試保養';

      // 備勤人員（B13）：今天有班的人，扣掉「離」「外」
      const today = D.people.slice().sort((a, b) => n(a) - n(b));
      const onDuty = today.filter(p => p.code !== '離' && p.code !== '外');
      // 括號裡只列今天真的有的：實習生、實務生、替代役（照編制人員的職稱）
      const extra = ['實習生', '實務生', '替代役'].map(t => [t, onDuty.filter(p => titleOf(p).startsWith(t)).length]).filter(([, k]) => k)
        .map(([t, k]) => `${t}${k}人`).join('、');
      V.B13 = onDuty.map(p => p.num).join('.') + ` 合計${onDuty.length}人${extra ? `(含${extra})` : ''}，除上列各項勤務外餘日備勤`;

      // 假別（同 VBA：看月班表當天的代號）
      const all = D.people.concat(D.off).sort((a, b) => n(a) - n(b));
      const pick = f => all.filter(p => f(String(p.code || ''))).map(p => p.num);
      V.B15 = pick(c => c[0] === '○').join('.');       // 輪休
      V.M15 = pick(c => c === '△').join('.');           // 特休
      V.P15 = pick(c => c === '◎').join('.');           // 休假
      V.W14 = pick(c => c === '補').join('.');           // 補休
      V.W13 = pick(c => c === '超').join('.');           // 超補
      V.H15 = pick(c => c === '離').join('.');           // 申請離隊
      const pub = pick(c => c === '公');                 // 公假：最多兩格
      V.W15 = pub[0] || '';
      // 外宿、婚假、喪假共用三格：R13/S13、R15/S15、U16/W16（喪假不放第一格）
      const slot = [null, null, null], who = [[], [], []];
      [['外', '外宿', 0], ['婚', '婚假', 0], ['喪', '喪假', 1]].forEach(([code, name, from]) => {
        const list = pick(c => c === code); if (!list.length) return;
        let i = slot.indexOf(name);
        if (i < 0) { i = slot.findIndex((s, k) => k >= from && !s); if (i < 0) i = 2; slot[i] = name; }
        who[i] = who[i].concat(list);
      });
      V.R13 = slot[0] || '外宿'; V.S13 = who[0].join('.');
      V.R15 = slot[1] || '喪假'; V.S15 = who[1].join('.');
      V.U16 = slot[2] || ''; V.W16 = who[2].join('.');
      if (!slot[2]) { V.U16 = '公假'; V.W16 = pub[1] || ''; }
      const warn = [];
      if (pub.length > 2) warn.push('公假超過 2 人，請手動修改');
      if (slot[2] && pub[1]) warn.push('公假第二位因為格子已滿，請手動處理');

      // 人員名冊（第 19–24 列，每列 8 格：編號＋姓名）
      const everyone = D.people.concat(D.off, D.away || []).sort((a, b) => n(a) - n(b));
      const SLOT = [[3, 4], [6, 7], [9, 10], [12, 13], [15, 16], [18, 19], [21, 22], [24, 25]];
      [[19, p => n(p) < 10], [20, p => n(p) >= 10 && n(p) < 20], [21, p => n(p) >= 20 && n(p) < 30], [22, p => n(p) >= 30 && n(p) < 40],
        [23, p => n(p) >= 40 && n(p) < 50], [24, p => n(p) >= 50]].forEach(([row, f]) =>
        everyone.filter(f).slice(0, 8).forEach((p, i) => { set(SLOT[i][0], row, p.num); set(SLOT[i][1], row, p.name); }));

      // 救災任務編組（瑋哥 2026-11-06 訂的規則）：11 車 5 人、61／33 車各 3 人、91 車 2 人、火警值班、火場攝影，共 15 格；再多手動
      // 2026-12-08：替代役只放火場攝影；實習生、實務生不當司機（職稱照編制人員）
      const tOf = Object.fromEntries(onDuty.map(p => [String(p.num), titleOf(p)]));
      const isSub = v => String(tOf[String(v)] || '').startsWith('替代役');
      const noDrive = v => ['實習生', '實務生'].includes(tOf[String(v)]);
      const pool = onDuty.map(p => String(p.num)).filter(v => !isSub(v));
      const used = new Set();
      const take = v => (v && pool.includes(String(v)) && !used.has(String(v)) ? (used.add(String(v)), String(v)) : '');
      const drv = v => (v && !noDrive(v) ? take(v) : '');
      const cadres = pool.filter(v => Number(v) < 10);
      set(3, 27, take(cadres[0]));                        // 帶隊官
      set(3, 28, take(cadres[1]));                        // 61 副指揮官
      set(3, 29, take(cadres[2]));                        // 33 副指揮官
      V.R31 = take(at(firstOf('值班'), 14));               // 火警值班＝22 時值班
      // 91 車：22 時一救兩位，第一位當司機；第一位是實習生／實務生就對調
      let e1 = at(firstOf('一救'), 14), e2 = at(second('一救'), 14);
      if (noDrive(e1) && e2 && !noDrive(e2)) [e1, e2] = [e2, e1];
      set(21, 27, drv(e1));                               // 91 車司機
      set(23, 27, take(e2));                              // 91 車救護員
      if (!V.U27 && e1) warn.push('91 車司機沒有合適的人（22 時一救是實習生／實務生），請手動處理');
      set(6, 27, drv(at(firstOf('值班'), 0)));            // 11 車駕駛＝08 時值班
      // 年資順序：各班越前面年資越深 → 11→21→31→41→12→22→32→42→13…（實習生、實務生不算）
      const senior = () => take(pool.filter(v => Number(v) >= 10 && !noDrive(v) && !used.has(v))
        .sort((a, b) => (a % 10) - (b % 10) || a - b)[0]);
      if (!V.C28) set(3, 28, senior());                  // 只有一位幹部：61 副指揮官照年資
      if (!V.F27) set(6, 27, senior());                  // 08 時值班的人已排別格：11 車駕駛照年資
      set(6, 28, senior()); set(6, 29, senior());       // 61、33 駕駛照年資
      // 實習生／實務生優先放 61、33 第三人
      const intern = () => take(pool.find(v => noDrive(v) && !used.has(v)));
      set(9, 28, intern()); set(9, 29, intern());
      // 其餘照番號依序補上（駕駛格不放實習生、實務生）
      const next = drive => take(pool.find(v => !used.has(v) && !(drive && noDrive(v))));
      [[6, 27], [6, 28], [6, 29], [9, 27], [12, 27], [15, 27], [9, 28], [3, 29], [9, 29]].forEach(([c, r]) => {
        const k = COLS[c - 1] + r;
        if (!V[k]) set(c, r, next(c === 6));
      });
      const subMen = onDuty.map(p => String(p.num)).filter(isSub);
      V.U31 = subMen.length ? subMen.join('.') : next();      // 火場攝影：有替代役就放替代役
      const left = pool.filter(v => !used.has(v));
      if (left.length) warn.push('救災任務編組格子已滿，還有 ' + left.join('.') + ' 沒排進去，請手動處理');

      // 召回人員、備註
      // 召回：補休、休假（補、超、◎、△）沒有連休 4 天以上的是第二梯次；輪休、連休 4 天以上的是第三梯次；
      // 公假、婚假、喪假等其他假別都不召回，但算在連休天數裡（後端跨月份算好 run）
      const RECALL = c => ['補', '超', '◎', '△'].includes(c);
      // 實習生、替代役不列召回梯次（實務生要列）
      const recallable = p => !(titleOf(p) === '實習生' || titleOf(p).startsWith('替代役'));
      const offs = D.off.filter(recallable).sort((a, b) => n(a) - n(b));
      const tier2 = offs.filter(p => RECALL(p.code) && (p.run || 1) < 4).map(p => p.num);
      const tier3 = offs.filter(p => String(p.code)[0] === '○' || (RECALL(p.code) && (p.run || 1) >= 4)).map(p => p.num);
      V.P32 = `一、第一梯次(外勤、休息時間人員):${onDuty.filter(recallable).map(p => p.num).join('.')}；第二梯次(補休、休假):${tier2.join('.')}；第三梯次(輪休及連4日不等):${tier3.join('.')}。\n二、備勤包括救災、救護、在隊車輛保養、試車、試水、試梯、在隊體技能訓練及資料處理等。\n三、搶救演練及訓練：包括常訓、組合訓練、體技能訓練、救災演練及其他應變演習訓練。\n四、分、小隊長帶班服勤應於勤務表載明，專案勤務、特定勤務於「其他臨時勤務」內依序註明。`;
      V.Q37 = '1.在勤幹部:' + today.filter(p => n(p) >= 1 && n(p) <= 5).map(p => (n(p) === 1 ? '分隊長' : '小隊長') + p.name + ' ').join('') + '\n' + $('#memo').value;

      // 排版：值班／救護／休息／外勤格子太長時，在「.」的地方換行，不讓番號被拆成兩半；
      // 備註、搶救演練及訓練一行放不下的項目整個移到下一行。寬度用欄寬估（數字、英文算半個字）
      const S42 = window.SHEET42, em = t => [...t].reduce((a, ch) => a + (/[\u0000-\u00ff]/.test(ch) ? 0.5 : 1), 0);
      HOURS.forEach((x, h) => {
        const cap1 = (S42.cols[h + 2] - 6) / 24;          // 13 號字一個字約 24px
        for (let r = 3; r <= 9; r++) {
          const k = COLS[h + 2] + r, parts = (V[k] || '').split('.');
          const mg = merges.find(x => x.row === r && x.a === h);
          const cap = mg ? (S42.cols.slice(h + 2, mg.b + 2).reduce((a, b) => a + b, 0) - 6) / 24 : cap1;
          if (!V[k] || em(V[k]) <= cap) continue;
          const lines = [];
          parts.forEach(p => { const last = lines.length - 1; if (last >= 0 && em(lines[last] + '.' + p) <= cap) lines[last] += '.' + p; else lines.push(p); });
          V[k] = lines.join('\n');
        }
      });
      const wrapLine = k => {
        const cap = S42.cols.slice(2).reduce((a, b) => a + b, 0) / 26 - 2;   // 14 號字一個字約 26px，留一點邊
        const items = V[k].split(/(?=\s{2}\()/);         // 每個項目以「兩個空白＋(」開頭
        let out = '', line = '';
        items.forEach(it => {
          if (line && em(line + it) > cap) { out += line + '\n'; line = it.replace(/^\s+/, ''); } else line += it;
        });
        V[k] = out + line;
      };
      wrapLine('C10'); wrapLine('C11');

      // 畫出來
      const S = window.SHEET42, W = S.cols.reduce((a, b) => a + b, 0), H = S.rows.reduce((a, b) => a + b, 0);
      const z = Math.min(1510 / W, 1080 / H);          // 4.2 版是 A3 橫向、邊界 1cm／0.5cm
      const COLN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      const byRow = {};
      S.cells.forEach(c => (byRow[c[0]] = byRow[c[0]] || []).push(c));
      const AL = { l: 'left', c: 'center', r: 'right', '': 'left' }, VA = { t: 'top', c: 'middle', b: 'bottom', '': 'middle' };
      const spanOf = (r, c) => { const x = merges.find(g => g.row === r && g.a + 3 === c); return x ? x.b - x.a : 0; };
      const hidden = (r, c) => merges.some(g => g.row === r && c > g.a + 3 && c < g.b + 3);
      const body = S.rows.map((ht, i) => `<tr style="height:${ht}px">` + (byRow[i + 1] || []).filter(([r, c]) => !hidden(r, c)).map(([r, c, rs, cs, v, fs, b, ha, va]) => {
        if (spanOf(r, c)) { cs = spanOf(r, c); ha = 'c'; }
        const key = COLN[c - 1] + r, val = key in V ? V[key] : v;
        const h = ha || (r === 13 || r === 15 || r === 32 ? 'l' : '');
        return `<td${rs > 1 ? ` rowspan="${rs}"` : ''}${cs > 1 ? ` colspan="${cs}"` : ''} class="${key === 'A2' ? 'diag' : ''}" style="font-size:${fs}pt;${b ? 'font-weight:700;' : ''}text-align:${AL[h] || 'left'};vertical-align:${VA[va] || 'middle'}">${esc(val).replace(/\n/g, '<br>')}</td>`;
      }).join('') + '</tr>').join('');
      sheetBox().innerHTML = `<div class="sheetbar noprint"><button id="sxlsx">下載 Excel</button> <button id="snfa">下載消防署格式</button> <button class="plain" id="sprint">網頁列印</button> <button class="plain" id="sclose">關閉</button>
          <div id="ssave"></div><div id="smsg"></div>
          ${warn.map(t => `<div class="err">${esc(t)}</div>`).join('')}</div>
        <div class="s42wrap" style="--pz:${z.toFixed(4)}"><table class="s42" style="width:${W}px"><colgroup>${S.cols.map(px => `<col style="width:${px}px">`).join('')}</colgroup>${body}</table></div>`;
      document.getElementById('sheet').scrollTop = 0;
      document.getElementById('sxlsx').onclick = () => excelOut(V, merges);
      document.getElementById('snfa').onclick = () => nfaOut(V);
    }).catch(e => alert(e.message));

    // ---- 下載 Excel：資料庫的「勤務表範本.xlsx」（4.2 版原檔清空每天會變的格子）直接改 XML 填值 ----
    // 只動要填的格子，欄寬、列高、字型、表頭斜線、列印設定都照原檔，印出來跟 4.2 版一樣大
    const needZip = () => (window.JSZip ? Promise.resolve() : new Promise((ok, bad) => {
      const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
      s.onload = ok; s.onerror = () => bad(new Error('Excel 元件載入失敗，請檢查網路'));
      document.head.appendChild(s);
    }));
    const b64ToBuf = b64 => Uint8Array.from(atob(b64), ch => ch.charCodeAt(0)).buffer;
    const colNum = s => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    const fillSheet = (xml, V, merges = []) => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml'), NS = doc.documentElement.namespaceURI;
      const data = doc.getElementsByTagNameNS(NS, 'sheetData')[0], rowOf = {};
      [...data.children].forEach(r => { rowOf[r.getAttribute('r')] = r; });
      const el = (tag, parent, before) => parent.insertBefore(doc.createElementNS(NS, tag), before || null);
      Object.keys(V).forEach(addr => {
        const [, col, rn] = addr.match(/^([A-Z]+)(\d+)$/);
        let row = rowOf[rn];
        if (!row) { row = rowOf[rn] = el('row', data, [...data.children].find(x => Number(x.getAttribute('r')) > Number(rn))); row.setAttribute('r', rn); }
        let c = [...row.children].find(x => x.getAttribute('r') === addr);
        if (!c) { c = el('c', row, [...row.children].find(x => colNum(x.getAttribute('r').replace(/\d+/, '')) > colNum(col))); c.setAttribute('r', addr); }
        while (c.firstChild) c.removeChild(c.firstChild);
        c.removeAttribute('t');
        const v = V[addr] == null ? '' : String(V[addr]);
        if (v === '') return;
        if (/^\d+$/.test(v)) { el('v', c).textContent = v; return; }
        c.setAttribute('t', 'inlineStr');
        const t = el('t', el('is', c));
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        t.textContent = v;
      });
      // 合併儲存格（在隊全體同仁那幾個小時）
      if (merges.length) {
        let mc = doc.getElementsByTagNameNS(NS, 'mergeCells')[0];
        if (!mc) {
          const AFTER = ['sheetCalcPr', 'sheetProtection', 'protectedRanges', 'scenarios', 'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews'];
          let ref = data.nextSibling;
          while (ref && ref.nodeType === 1 && AFTER.includes(ref.localName)) ref = ref.nextSibling;
          mc = el('mergeCells', doc.documentElement, ref);
        }
        merges.forEach(g => { el('mergeCell', mc).setAttribute('ref', `${COLS_X[g.a + 2]}${g.row}:${COLS_X[g.b + 1]}${g.row}`); });
        mc.setAttribute('count', String(mc.getElementsByTagNameNS(NS, 'mergeCell').length));
      }
      return new XMLSerializer().serializeToString(doc);
    };
    const COLS_X = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const excelOut = (V, merges) => {
      const msg = t => { const e = document.getElementById('smsg'); if (e) e.innerHTML = t; };
      const btn = document.getElementById('sxlsx'); if (btn) btn.disabled = true;
      msg('<span class="muted">產生 Excel 中…</span>');
      const name = '霧峰分隊' + D.date.slice(5, 7) + D.date.slice(8) + '.xlsx', SHEET = 'xl/worksheets/sheet1.xml';
      Promise.all([needZip(), call('getSheetTemplate')]).then(([, t]) => {
        if (!t.data) throw new Error(`資料庫還沒有勤務表範本：請把「${t.name}」放到系統帳號雲端硬碟的「${t.folder}」資料夾`);
        return JSZip.loadAsync(b64ToBuf(t.data), { createFolders: false });
      }).then(zip => zip.file(SHEET).async('string').then(xml => {
        zip.file(SHEET, fillSheet(xml, V, merges), { createFolders: false });
        return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      })).then(blob => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        msg('');
      }).catch(e => msg(`<span class="err">${esc(e.message)}</span>`))
        .then(() => { if (btn) btn.disabled = false; });
    };

    // ---- 消防署格式（勤務分配表上傳用）：版面在 nfa.js，照消防署系統匯出的檔案重建 ----
    const needNFA = () => (window.NFA ? Promise.resolve() : new Promise((ok, bad) => {
      const s = document.createElement('script'); s.src = 'nfa.js?v=' + Date.now();
      s.onload = ok; s.onerror = () => bad(new Error('消防署格式載入失敗，請檢查網路'));
      document.head.appendChild(s);
    }));
    // 外勤列放到消防署表的哪一列（第 8–14 列）
    const nfaRow = r => {
      const g = groupOf(r);
      if (g === '值班') return 4;
      if (g === '一救') return 5;
      if (g === '二救') return 6;
      if (r.type === '休息') return 7;
      const nm = (r.item || '') + ' ' + (r.label || '');
      if (/駕訓|駕駛訓練/.test(nm) && !/大車/.test(nm)) return 13;
      if (/公墓/.test(nm)) return 12;
      if (/公文/.test(nm)) return 14;
      // 訓練、開會先判斷，名稱有「宣導／婦宣」也不算宣導（例如婦宣訓練）
      if (/搶救演練/.test(nm) || r.text === '搶救演練及訓練' || r.item === '訓練') return 11;
      if (r.item === '開會' || /開會|會議/.test(nm)) return 10;
      if (r.place === '防災宣導' || /宣導|婦宣/.test(nm)) return 8;   // 各種宣導都放防災宣導
      if (r.place === '水源調查' || /水源/.test(nm)) return 9;
      return 10;                                       // 其他臨時勤務
    };
    const nfaOut = V => {
      const msg = t => { const e = document.getElementById('smsg'); if (e) e.innerHTML = t; };
      const btn = document.getElementById('snfa'); if (btn) btn.disabled = true;
      msg('<span class="muted">產生消防署格式中…</span>');
      Promise.all([needZip(), needNFA()]).then(() => {
        const [y, m, dd] = D.date.split('-').map(Number);
        const N = {}, COL = 'E F G H I J K L M N O P Q R S T U V W X Y Z AA AB'.split(' ');
        const n = p => Number(p.num), cj = a => [...new Set(a.filter(Boolean).map(String))].join(',');
        const byNum = (a, b) => Number(a) - Number(b);
        N.S2 = `勤務日期:${y - 1911}/${pad(m)}/${pad(dd)}`;
        N.W2 = '星期' + WEEK[new Date(D.date + 'T12:00:00+08:00').getDay()];
        const chief = D.people.find(p => n(p) === 1 && p.code !== '離' && p.code !== '外');
        N.X2 = '主管:' + (chief ? chief.name : '');
        // 勤務（第 4–14 列）、備勤（第 15 列＝當時沒排勤務的在隊人員）
        for (let h = 0; h < 24; h++) {
          const at = {};
          // 在隊全體同仁＝那時候的備勤人員全部參加，展開成番號；備勤那一格就空著
          const sb = nfaStandby(h).map(p => p.num).sort(byNum), all = rows.some(r => r.cells[h] === ALL);
          rows.forEach(r => { const v = r.cells[h]; if (v) (at[nfaRow(r)] = at[nfaRow(r)] || []).push(...(v === ALL ? sb : [v])); });
          Object.entries(at).forEach(([row, list]) => { N[COL[h] + row] = cj(list); });
          N[COL[h] + 15] = all ? '' : cj(sb);
        }
        // 單位人員請休假表不用填：消防署網站會讀自己的資料（瑋哥 2026-11-11）
        N.E20 = V.P32;                                     // 出動梯次
        N.E21 = V.Q37;                                     // 附記
        // 單位人員設定番號
        const staff = D.people.concat(D.off, D.away || []).sort((a, b) => n(a) - n(b)).map(p => ({
          num: pad(n(p)), name: p.name,
          title: titleOf(p).startsWith('替代役') ? '替代役' : titleOf(p),
        }));
        return NFA.build(N, staff);
      }).then(blob => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = `${D.date.replace(/-/g, '')} 霧峰分隊勤務分配表.xlsx`;   // 檔名不用 [ ]：Excel 會把中括號當成外部參照
        document.body.appendChild(a); a.click(); a.remove();
        msg('');
      }).catch(e => msg(`<span class="err">${esc(e.message)}</span>`))
        .then(() => { if (btn) btn.disabled = false; });
    };
    load();
  }

  /** 排班區還沒存檔的草稿：{日期: {rows, memo, version, at}, last: 最後看的日期}，存在瀏覽器（localStorage），讀不到就只放記憶體。 */
  let draftMem = {};
  function dayDrafts(v) {
    try {
      if (v === undefined) return JSON.parse(localStorage.getItem('dayDrafts') || '{}');
      localStorage.setItem('dayDrafts', JSON.stringify(v));
    } catch (e) {
      if (v === undefined) return draftMem;
      draftMem = v;
    }
  }

  // ---------- 讀 Excel ----------

  const loadXLSX = () => (window.XLSX ? Promise.resolve() : new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/xlsx.full.min.js', window.APP_URL).href;
    s.onload = ok; s.onerror = () => no(new Error('Excel 讀取元件載入失敗，請重新整理'));
    document.head.appendChild(s);
  }));

  const readBook = file => loadXLSX().then(() => file.arrayBuffer())
    .then(buf => XLSX.read(buf, { type: 'array', bookFiles: true }));

  const xml = (wb, path) => {
    const f = wb.files && (wb.files[path] || wb.files['/' + path]);
    if (!f) return null;
    const text = typeof f.content === 'string' ? f.content : new TextDecoder().decode(f.content);
    return new DOMParser().parseFromString(text, 'application/xml');
  };
  const byTag = (node, tag) => [...node.getElementsByTagName(tag)];

  /** 找出某張工作表裡底色是黑色的格子（SheetJS 免費版不讀底色，所以直接讀 xlsx 裡的 XML）。 */
  function blackCells(wb, sheetName) {
    const out = new Set();
    const book = xml(wb, 'xl/workbook.xml'), rels = xml(wb, 'xl/_rels/workbook.xml.rels'), styles = xml(wb, 'xl/styles.xml');
    if (!book || !rels || !styles) return out;   // 舊版 .xls 讀不到底色
    const sh = byTag(book, 'sheet').find(s => s.getAttribute('name') === sheetName);
    const rid = sh && (sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
    const rel = byTag(rels, 'Relationship').find(r => r.getAttribute('Id') === rid);
    if (!rel) return out;
    const target = rel.getAttribute('Target').replace(/^\/?xl\//, '').replace(/^\//, '');
    const sheet = xml(wb, 'xl/' + target);
    if (!sheet) return out;
    const dark = c => {
      if (!c) return false;
      const rgb = c.getAttribute('rgb'), theme = c.getAttribute('theme'), idx = c.getAttribute('indexed');
      const tint = Number(c.getAttribute('tint') || 0);
      if (rgb) { const h = rgb.slice(-6); return [0, 2, 4].every(k => parseInt(h.substr(k, 2), 16) < 64); }
      if (theme === '1') return tint < 0.3;      // 佈景主題「文字 1」= 黑
      return idx === '8' || idx === '64';
    };
    const fills = byTag(byTag(styles, 'fills')[0] || styles, 'fill').map(f => {
      const p = byTag(f, 'patternFill')[0];
      return !!p && p.getAttribute('patternType') === 'solid' && dark(byTag(p, 'fgColor')[0]);
    });
    const xfs = byTag(byTag(styles, 'cellXfs')[0] || styles, 'xf').map(x => fills[Number(x.getAttribute('fillId') || 0)]);
    byTag(sheet, 'c').forEach(c => { if (xfs[Number(c.getAttribute('s') || 0)]) out.add(c.getAttribute('r')); });
    return out;
  }

  /** 從假表（4.2 版月班表格式）讀出 {people, days, sheet}。 */
  function parseLeave(wb) {
    const name = wb.SheetNames.find(n => /月班表|假表/.test(n)) || wb.SheetNames[0];
    const ws = wb.Sheets[name];
    const range = XLSX.utils.decode_range(ws['!ref']);
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    const isNum = v => v !== '' && !isNaN(Number(v)) && Number(v) > 0;
    const head = rows.findIndex(r => r.slice(2).filter(isNum).length >= 5);
    if (head < 0) throw new Error(`「${name}」找不到番號列（C 欄起一排數字）`);
    const people = [];
    for (let c = 2; c < rows[head].length && isNum(rows[head][c]); c++) {
      people.push({ num: Number(rows[head][c]), name: String(rows[head + 1][c] || '').replace(/\s+/g, ''), c });
    }
    const black = blackCells(wb, name);
    const days = [];
    for (let r = head + 2; r < rows.length; r++) {
      const d = Number(rows[r][0]);
      if (!d || d > 31 || String(rows[r][1]).trim() === '') continue;
      days.push({
        d, weekday: String(rows[r][1]).trim(),
        codes: people.map(p => String(rows[r][p.c] ?? '').trim()),
        away: people.map(p => black.has(XLSX.utils.encode_cell({ r: r + range.s.r, c: p.c + range.s.c }))),
      });
    }
    if (people.some(p => !p.name)) throw new Error('番號下一列要是姓名，有些番號沒有姓名');
    return { sheet: name, people: people.map(({ num, name }) => ({ num, name })), days };
  }

  // ---------- 匯入假表 ----------

  function pageLeave(main) {
    main.innerHTML = `<h1>匯入假表</h1>
      <div class="muted">上傳假表 Excel（格式同 4.2 版月班表：第 1 列番號、第 2 列姓名、A 欄日、B 欄星期）。黑色格子＝那天不在隊。<br>
      這個月已經有月班表時，已填的固定排班（A1、B1、宿…）在假表空白的格子會保留。</div>
      <div class="card"><label>月份 <input type="month" id="mon"></label>
        <input type="file" id="file" accept=".xlsx,.xlsm" ${canEdit('leave') ? '' : 'disabled title="只有看的權限"'}> <span id="msg" class="muted"></span></div>
      <div class="card" id="out" hidden></div>
      <div class="card" id="full"></div>`;
    const $ = s => main.querySelector(s);
    $('#mon').value = nextMonth();
    let parsed = null;
    // 滿超勤：每人一個數字，預設值一年改一次，每月匯入假表後確認一次（停休登記頁算超勤結算用）
    const loadFull = () => {
      const [y, m] = ym($('#mon').value);
      const box = $('#full');
      box.innerHTML = '<h2>滿超勤確認</h2><div class="muted">讀取中…</div>';
      call('getOvertime', y, m).then(D => {
        if (!D.exists) { box.innerHTML = `<h2>滿超勤確認</h2><div class="muted">${y} 年 ${m} 月還沒有月班表，匯入假表後再確認。</div>`; return; }
        const edit = canEdit('leave');
        const P = D.ot.people.filter(p => D.month.people.some(q => q.name === p.name));
        // 橫的排（同月班表）：番號、姓名、滿超勤
        const g = p => grp({ num: Number(p.num) || 99 });
        const rows = `<tr><th>番號</th>${P.map(p => `<th class="${g(p)}">${esc(p.num)}</th>`).join('')}</tr>
          <tr><th>姓名</th>${P.map(p => `<th class="${g(p)} name">${[...p.name].map(esc).join('<br>')}</th>`).join('')}</tr>
          <tr><th>滿超勤</th>${P.map(p => { const v = D.ot.full[p.name]; return `<td class="${v === '' || v === undefined ? 'miss' : ''}"><input data-n="${esc(p.name)}" value="${esc(v ?? '')}" inputmode="numeric" ${edit ? '' : 'disabled'}></td>`; }).join('')}</tr>`;
        box.innerHTML = `<h2>滿超勤確認（${y} 年 ${m} 月）</h2>
          <div class="muted">停補休登記頁用來算「剩餘超勤時數」。數字先帶預設值，通常一年改一次；每個月匯入假表後看一下、按「確認」就好。
            名單照這個月的月班表：新來的人是空白（紅色），請填上；調走的人不在月班表就不會出現。留空＝不計算（例如替代役）。</div>
          <div style="margin:6px 0">${D.ot.fullNote ? '<span class="ok">' + esc(D.ot.fullNote) + '</span>' : '<span class="err">這個月還沒確認。</span>'}</div>
          <div class="scroll"><table class="roster otfull">${rows}</table></div>
          ${edit ? `<p><label class="chips"><input type="checkbox" id="fdef" checked> 同時存成預設值（之後每個月自動帶入）</label></p>
            <p><button id="fok">確認 ${m} 月滿超勤</button> <span id="fmsg" class="muted"></span></p>` : ''}`;
        if (!edit) return;
        box.querySelectorAll('input[data-n]').forEach(i => { i.oninput = () => i.parentNode.classList.toggle('miss', i.value.trim() === ''); });
        $('#fok').onclick = () => {
          const full = {};
          let bad = '';
          box.querySelectorAll('input[data-n]').forEach(i => {
            const v = i.value.trim().replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
            if (v !== '' && isNaN(Number(v))) bad = i.dataset.n;
            full[i.dataset.n] = v;
          });
          if (bad) { $('#fmsg').textContent = bad + '：請打數字'; return; }
          const empty = Object.keys(full).filter(n => full[n] === '');
          if (empty.length && !confirm(`${empty.join('、')} 沒有填滿超勤，這個月不會算他們的超勤結算。確定嗎？`)) return;
          $('#fok').disabled = true; $('#fmsg').textContent = '儲存中…';
          call('saveFull', y, m, full, $('#fdef').checked, D.version)
            .then(() => loadFull())
            .catch(e => { $('#fmsg').textContent = '錯誤：' + e.message; $('#fok').disabled = false; });
        };
      }).catch(e => { box.innerHTML = '<h2>滿超勤確認</h2><div class="err">錯誤：' + esc(e.message) + '</div>'; });
    };
    $('#mon').onchange = loadFull;
    loadFull();
    $('#file').onchange = () => {
      const f = $('#file').files[0]; if (!f) return;
      $('#msg').textContent = '讀取中…'; $('#out').hidden = true;
      readBook(f).then(wb => {
        parsed = parseLeave(wb);
        const [y, m] = ym($('#mon').value);
        const want = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const blacks = parsed.days.reduce((n, d) => n + d.away.filter(Boolean).length, 0);
        const warn = parsed.days.length !== want ? `<div class="err">注意：假表有 ${parsed.days.length} 天，但 ${m} 月有 ${want} 天，請確認月份。</div>` : '';
        $('#msg').textContent = '';
        $('#out').hidden = false;
        $('#out').innerHTML = `<div>工作表「${esc(parsed.sheet)}」：${parsed.people.length} 人、${parsed.days.length} 天、黑色格子 ${blacks} 格。</div>${warn}
          <p><button id="ok">確認匯入 ${y} 年 ${m} 月</button></p>` + rosterTable(y, m, parsed.people, parsed.days, { title: '預覽' });
        $('#ok').onclick = () => {
          $('#ok').disabled = true; $('#msg').textContent = '匯入中…';
          call('getMonth', y, m)
            .then(cur => call('importLeave', y, m, { people: parsed.people, days: parsed.days }, cur.version))
            .then(r => { $('#msg').textContent = `已匯入 ${y} 年 ${m} 月，保留固定排班 ${r.kept} 格。請確認下面的滿超勤。`; $('#out').hidden = true; loadFull(); })
            .catch(e => { $('#msg').textContent = '錯誤：' + e.message; $('#ok').disabled = false; });
        };
      }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
  }

  // ---------- 車輛、救護訓練 ----------

  function pageTables(main) {
    const kinds = ['車輛', '救護訓練'];
    main.innerHTML = `<h1>車輛／救護訓練</h1>
      <div class="muted">上傳 Excel（格式同 4.2 版的「車輛」「救護訓練」工作表），整張取代這個月的資料。</div>
      <div class="card"><select id="kind">${kinds.map(k => `<option>${k}</option>`).join('')}</select>
        <input type="month" id="mon"> <input type="file" id="file" accept=".xlsx,.xlsm" ${canEdit('tables') ? '' : 'disabled title="只有看的權限"'}> <span id="msg" class="muted"></span></div>
      <div class="card" id="out"></div>`;
    const $ = s => main.querySelector(s);
    $('#mon').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    let cur = null;
    const table = rows => rows.length ? `<div class="scroll"><table>${rows.map((r, i) =>
      `<tr>${r.map(v => (i ? `<td class="l">${esc(v)}</td>` : `<th>${esc(v)}</th>`)).join('')}</tr>`).join('')}</table></div>` : '<div class="muted">沒有資料。</div>';
    const load = () => {
      const [y, m] = ym($('#mon').value);
      $('#file').value = '';
      call('getTable', y, m, $('#kind').value).then(t => {
        cur = t;
        $('#out').innerHTML = `<h2>目前的 ${y} 年 ${m} 月${esc($('#kind').value)}</h2>` + (t.exists ? table(t.rows) : '<div class="muted">還沒有資料。</div>');
      }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    $('#kind').onchange = $('#mon').onchange = load;
    $('#file').onchange = () => {
      const f = $('#file').files[0]; if (!f) return;
      const kind = $('#kind').value, [y, m] = ym($('#mon').value);
      readBook(f).then(wb => {
        const name = wb.SheetNames.find(n => n.includes(kind)) || wb.SheetNames[0];
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' })
          .map(r => r.map(v => String(v).trim())).filter(r => r.some(v => v));
        $('#out').innerHTML = `<h2>預覽：工作表「${esc(name)}」，${Math.max(rows.length - 1, 0)} 列</h2>
          <p><button id="ok">儲存為 ${y} 年 ${m} 月${esc(kind)}</button></p>` + table(rows);
        $('#ok').onclick = () => {
          $('#ok').disabled = true; $('#msg').textContent = '儲存中…';
          call('saveTable', y, m, kind, rows, cur.version)
            .then(() => { $('#msg').textContent = '已儲存。'; load(); })
            .catch(e => { $('#msg').textContent = '錯誤：' + e.message; $('#ok').disabled = false; });
        };
      }).catch(e => { $('#msg').textContent = '錯誤：' + e.message; });
    };
    load();
  }

  // ---------- 帳號管理 ----------

  function pageAccounts(main) {
    main.innerHTML = '<h1>帳號管理</h1><div id="list" class="muted">讀取中…</div><div id="edit"></div>';
    const PP = PAGES.filter(p => p.perm);
    const cell = (a, p) => (a.admin ? '改' : (a.perms || {})[p.id] || '—');
    const show = data => {
      main.querySelector('#list').innerHTML = `<div class="card"><button id="add">新增帳號</button>
        <div class="muted" style="margin-top:6px">每一頁可以設「不可看／看／改」。管理員全部都能改，另外只有管理員看得到帳號管理、操作紀錄。改密碼大家都有。</div>
        <div class="scroll" style="margin-top:10px"><table><tr><th>帳號</th><th>姓名</th><th>管理員</th>${PP.map(p => `<th>${esc(p.name)}</th>`).join('')}<th>狀態</th><th></th></tr>${
          data.accounts.map((a, i) => `<tr class="${a.active ? '' : 'muted'}"><td>${esc(a.user)}</td><td>${esc(a.name)}</td><td>${a.admin ? '✓' : ''}</td>${
            PP.map(p => `<td>${esc(cell(a, p))}</td>`).join('')}
            <td>${a.active ? '啟用' : '停用'}</td><td><button class="plain" data-i="${i}">修改</button></td></tr>`).join('')
        }</table></div></div>`;
      main.querySelector('#add').onclick = () => edit(data, null);
      main.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => edit(data, data.accounts[b.dataset.i]); });
    };
    const edit = (data, a) => {
      const box = main.querySelector('#edit');
      const perms = (a && a.perms) || Object.fromEntries(PP.map(p => [p.id, '看']));
      const radio = (p, v, label) => `<label><input type="radio" name="pm_${p.id}" value="${v}" ${(perms[p.id] || '') === v ? 'checked' : ''}> ${label}</label>`;
      box.innerHTML = `<div class="card" style="max-width:560px"><h2>${a ? '修改帳號' : '新增帳號'}</h2>
        <label class="f">帳號（英文或數字）<input id="u" value="${esc(a ? a.user : '')}" ${a ? 'disabled' : ''}></label>
        <label class="f">姓名<input id="n" value="${esc(a ? a.name : '')}"></label>
        <label class="chips"><input type="checkbox" id="adm" ${a && a.admin ? 'checked' : ''}> 管理員（全部頁面都能改，加上帳號管理、操作紀錄）</label>
        <div id="pm"><table><tr><th>頁面</th><th colspan="3">權限</th></tr>${PP.map(p => `<tr><td class="l">${esc(p.name)}</td>
          <td>${radio(p, '', '不可看')}</td><td>${radio(p, '看', '看')}</td><td>${p.viewOnly ? '' : radio(p, '改', '改')}</td></tr>`).join('')}</table>
          <div style="margin:6px 0"><button class="plain" data-all="">全部不可看</button> <button class="plain" data-all="看">全部看</button> <button class="plain" data-all="改">全部改</button></div></div>
        <label class="chips"><input type="checkbox" id="act" ${!a || a.active ? 'checked' : ''}> 啟用</label>
        <label class="f">${a ? '重設密碼（不改就留空）' : '密碼（至少 8 個字）'}<input id="p" type="password" autocomplete="new-password"></label>
        <div class="err" id="e"></div><button id="save">儲存</button> <button class="plain" id="cancel">取消</button>
        ${a && a.user !== me.user ? '<button class="plain danger" id="delacc" style="float:right">刪除帳號</button>' : ''}</div>`;
      const $ = s => box.querySelector(s);
      const adm = () => { $('#pm').style.opacity = $('#adm').checked ? 0.4 : 1; box.querySelectorAll('#pm input, #pm button').forEach(x => { x.disabled = $('#adm').checked; }); };
      $('#adm').onchange = adm; adm();
      box.querySelectorAll('[data-all]').forEach(b => {
        b.onclick = () => PP.forEach(p => { const v = p.viewOnly && b.dataset.all === '改' ? '看' : b.dataset.all; box.querySelector(`input[name="pm_${p.id}"][value="${v}"]`).checked = true; });
      });
      $('#cancel').onclick = () => { box.innerHTML = ''; };
      if ($('#delacc')) $('#delacc').onclick = () => {
        if (!confirm(`確定要刪除帳號「${a.user}（${a.name}）」嗎？刪除後不能復原（只想讓他登不進去，取消勾選「啟用」就好）。`)) return;
        call('deleteAccount', a.user).then(d => { box.innerHTML = ''; show(d); }).catch(e => { $('#e').textContent = e.message; });
      };
      $('#save').onclick = () => {
        call('saveAccount', {
          user: $('#u').value.trim(), name: $('#n').value.trim(), password: $('#p').value, active: $('#act').checked, admin: $('#adm').checked,
          perms: Object.fromEntries(PP.map(p => [p.id, (box.querySelector(`input[name="pm_${p.id}"]:checked`) || {}).value || ''])),
        }).then(d => { box.innerHTML = ''; show(d); }).catch(e => { $('#e').textContent = e.message; });
      };
    };
    call('listAccounts').then(show).catch(e => { main.querySelector('#list').textContent = '錯誤：' + e.message; });
  }

  // ---------- 操作紀錄 ----------

  function pageLog(main) {
    main.innerHTML = '<h1>操作紀錄</h1><div class="muted">最近 100 筆。</div><div id="out" class="muted">讀取中…</div>';
    call('recentLog', 100).then(rows => {
      main.querySelector('#out').innerHTML = `<div class="card scroll"><table><tr><th>時間</th><th>帳號</th><th>動作</th><th>內容</th></tr>${
        rows.map(r => `<tr><td>${esc(r.time)}</td><td>${esc(r.user)}</td><td>${esc(r.action)}</td><td class="l">${esc(r.detail)}</td></tr>`).join('')
      }</table></div>`;
    }).catch(e => { main.querySelector('#out').textContent = '錯誤：' + e.message; });
  }

  // ---------- 改密碼 ----------

  function pagePassword(main) {
    main.innerHTML = `<div class="card narrow" style="margin-top:0"><h1>改密碼</h1>
      <label class="f">原密碼<input id="o" type="password" autocomplete="current-password"></label>
      <label class="f">新密碼（至少 8 個字）<input id="n" type="password" autocomplete="new-password"></label>
      <div class="err" id="e"></div><button id="go">變更</button></div>`;
    const $ = s => main.querySelector(s);
    $('#go').onclick = () => call('changePassword', $('#o').value, $('#n').value)
      .then(() => { $('#e').textContent = '已變更。'; $('#o').value = $('#n').value = ''; })
      .catch(e => { $('#e').textContent = e.message; });
  }

  // ---------- 開始 ----------

  try { me = JSON.parse(store.get('me')); } catch (e) { me = null; }
  if (me && me.token) route();
  else api('needsSetup').then(loginForm).catch(e => { app.textContent = '錯誤：' + e.message; });
})();
