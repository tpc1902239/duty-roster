/**
 * 霧峰分隊勤務編排系統：資料庫與日曆的後台（Google Apps Script）。
 * 放在勤務表專用的系統 Google 帳號裡、綁定「勤務表資料庫」試算表；分隊日曆以唯讀方式分享給它。
 */


// 網頁程式放在 GitHub Pages，每次打開都載入最新版；改功能只要在 GitHub 合併即可。
const APP_URL = 'https://tpc1902239.github.io/duty-roster/app/';

function doGet() {
  const t = HtmlService.createTemplateFromFile('Index');
  t.appUrl = APP_URL;
  return t.evaluate()
    .setTitle('霧峰分隊勤務編排系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 網頁能呼叫的後台功能（其他函式一律不給呼叫）。放在函式裡，因為別的 .gs 檔載入順序不一定在前面。 */
const api_ = () => ({
  needsSetup, setupAdmin, login, logout, changePassword, listAccounts, saveAccount, deleteAccount, recentLog,
  loadDay, getShiftDefs, saveShiftDefs, getMonth, importLeave, saveShifts, addMonthPerson, getShiftCounts, getTable, saveTable, getUnitStaff, saveUnitStaff, saveBase,
  getItems, saveItems, getDay, saveDay, saveMemo, getColors, saveColors, getSheetTemplate, saveSheetFile, getDrill, saveDrill, getWater, saveWater, getSaveMonth,
  getOvertime, saveOvertime, saveFull, saveOtRules, getOtForecast, updateOtForecast,
});

/**
 * GitHub Pages 上的網頁（docs/app/index.html）用 POST 呼叫後台：body = {"fn": "函式名", "args": [...]}。
 */
function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    const fn = String(req.fn || '');
    const api = api_();
    if (!Object.prototype.hasOwnProperty.call(api, fn)) throw new Error('不明的功能：' + fn);
    const r = api[fn].apply(null, req.args || []);
    out = { result: r === undefined ? null : r };
  } catch (err) {
    out = { error: err.message || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- 讀試算表 ----------
// 分頁：人員、勤務類別、設定，以及每月一頁「YYYY-MM 月班表」「YYYY-MM 存檔」（格式同 4.2 版）。

const cache_ = {};
function sheet_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('找不到分頁：' + name);
  return sh;
}

/** 表格式分頁（第 1 列是標題）讀成物件陣列。 */
function rows_(name) {
  if (cache_[name]) return cache_[name];
  const values = sheet_(name).getDataRange().getValues();
  const header = values.shift();
  return cache_[name] = values
    .filter(r => r.some(v => v !== ''))
    .map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

const pad_ = n => String(n).padStart(2, '0');
const str_ = v => String(v === null || v === undefined ? '' : v).trim();

/** 黑色（或接近黑色）底色 = 那天不在隊。 */
function isBlack_(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return !!m && [m[1], m[2], m[3]].every(x => parseInt(x, 16) < 64);
}

/** 人員分頁：姓名 -> {alias, role, mode, status}。 */
function staff_() {
  return Object.fromEntries(rows_('人員').map(p => [str_(p['姓名']), {
    alias: str_(p['別名']).split(/[、,，\s]+/).filter(Boolean),
    role: str_(p['身分']) || '隊員', mode: str_(p['勤務方式']) || '一般', status: str_(p['狀態']) || '在隊',
  }]));
}

/**
 * 讀某月的月班表分頁（4.2 版格式：第 1 列番號、第 2 列姓名、A 欄日、B 欄星期、C 欄起代號）。
 * 回傳 {people:[{num,name,col}], days:{日:{weekday, codes:[], away:[]}}}。
 */
function month_(year, month) {
  const key = 'm' + year + month;
  if (cache_[key]) return cache_[key];
  const sh = sheet_(year + '-' + pad_(month) + ' 月班表');
  const range = sh.getDataRange();
  const v = range.getValues(), bg = range.getBackgrounds();
  const people = [];
  for (let c = 2; c < v[0].length; c++) {
    const num = Number(v[0][c]), name = str_(v[1][c]).replace(/\s+/g, '');
    if (num && name) people.push({ num, name, col: c });   // 「可填假人數」等沒有番號的欄自動略過
  }
  const days = {};
  for (let r = 2; r < v.length; r++) {
    const d = Number(v[r][0]);
    if (!d || d > 31 || !str_(v[r][1])) continue;   // 沒有星期的列（例如 11/31）略過
    days[d] = { weekday: str_(v[r][1]),
                codes: people.map(p => str_(v[r][p.col])),
                away: people.map(p => isBlack_(bg[r][p.col])) };
  }
  return cache_[key] = { people, days };
}

/** 某一天的名單：在隊的人（含當天代號）與不在隊的人。 */
function dayRoster_(date) {
  const [y, m, d] = date.split('-').map(Number);
  const mo = month_(y, m), day = mo.days[d];
  if (!day) throw new Error(date + ' 在月班表找不到這一天');
  const staff = staff_();
  const unit = Object.fromEntries(unitStaff_().map(u => [u.name, u]));
  const here = [], away = [];
  mo.people.forEach((p, i) => {
    const info = staff[p.name] || { alias: [], role: '隊員', mode: '一般', status: '在隊' };
    const row = Object.assign({ num: p.num, name: p.name, code: day.codes[i] }, info);
    const out = info.status === '調離' || (unit[p.name] && unit[p.name].status === '不在隊');   // 編制人員設「不在隊」也算不在隊
    (day.away[i] || out ? away : here).push(row);
  });
  return { weekday: day.weekday, here, away };
}

function peopleOn_(date) { return dayRoster_(date).here; }
function awayOn_(date) { return dayRoster_(date).away; }

/** 一個月的月班表，給測試頁顯示；不在隊的格子是 null。 */
function monthRoster_(year, month) {
  const mo = month_(year, month);
  return {
    people: mo.people.map(p => ({ num: p.num, name: p.name })),
    days: Object.keys(mo.days).map(Number).sort((a, b) => a - b).map(d => ({
      date: year + '-' + pad_(month) + '-' + pad_(d),
      codes: mo.days[d].codes.map((c, i) => (mo.days[d].away[i] ? null : c)),
    })),
  };
}

// ---------- 讀日曆 ----------

/** 設定分頁的值（項目 → 值）。 */
function setting_(name) {
  const r = rows_('設定').find(x => str_(x['項目']) === name);
  return r ? str_(r['值']) : '';
}

/**
 * 分隊日曆：ID 填在「設定」分頁的「日曆ID」（分隊帳號的日曆設定 →「整合日曆」→ 日曆 ID），
 * 分隊帳號要先把日曆分享給系統帳號。沒填就用系統帳號自己的預設日曆（測試用）。
 */
function calendar_() {
  const id = setting_('日曆ID');
  if (!id) return CalendarApp.getDefaultCalendar();
  // 分享過來的日曆如果還沒加進清單，就幫它訂閱一次
  const cal = CalendarApp.getCalendarById(id) || CalendarApp.subscribeToCalendar(id);
  if (!cal) throw new Error('讀不到日曆，請確認分隊日曆已分享給這個帳號：' + id);
  return cal;
}

/**
 * 解析標題「事項（起-迄）-人名、人名」。
 * 回傳 {title, duty, start, end, names, rest}；看不懂時間就回傳 start=null。
 */
function parseTitle_(title) {
  // 時間可以寫 18-22、0800-1200、08:00-12:00、8-12時；括號可有可無
  const T = '(\\d{1,2})(?::?\\d{2})?\\s*[-~～－–]\\s*(\\d{1,2})(?::?\\d{2})?\\s*時?';
  const m = String(title).match(new RegExp('^(.*?)[（(]\\s*' + T + '\\s*[）)](.*)$')) ||
            String(title).match(new RegExp('^(.*?)\\s+' + T + '(.*)$'));
  if (!m) return { title, duty: String(title).trim(), start: null, end: null, names: [], note: '', rest: false };
  const duty = m[1].trim();
  const who = splitNames_(m[4]);
  return { title, duty, start: Number(m[2]), end: Number(m[3]), names: who.names, note: who.note, rest: /休息/.test(duty) };
}

/** 「-張明發、11(帶隊)」→ names [張明發, 11]、note 帶隊。人員可以寫姓名、別名或番號；最後括號裡是備註，只顯示不排班。 */
function splitNames_(text) {
  let t = String(text || '').replace(/^[\s\-－–]+/, '').trim(), note = '';
  const n = t.match(/[（(]([^（()）]*)[）)]\s*$/);
  if (n) { note = n[1].trim(); t = t.slice(0, n.index).trim(); }
  return { names: t.split(/[、,，\s]+/).filter(Boolean), note };
}

/** 某一天的日曆勤務，並把人名對應到人員。 */
function calendarOn_(date) {
  const people = peopleOn_(date);
  // 番號可以寫 01＝1
  const find = name => people.find(p => p.name === name || p.alias.includes(name) || String(p.num) === name || (/^\d+$/.test(name) && Number(name) === Number(p.num)));
  const start = new Date(date + 'T00:00:00+08:00');
  const end = new Date(start.getTime() + 24 * 3600 * 1000);
  return calendar_().getEvents(start, end).map(ev => {
    const t = parseTitle_(ev.getTitle());
    // 標題沒寫時間的，用日曆上這個事項的起訖時間（「事項-人名」）
    if (t.start === null && !ev.isAllDayEvent()) {
      const st = ev.getStartTime(), en = ev.getEndTime();
      const H = d => Number(Utilities.formatDate(d, 'Asia/Taipei', 'H')), M = d => Number(Utilities.formatDate(d, 'Asia/Taipei', 'm'));
      const parts = String(ev.getTitle()).split(/[-－–]/);
      t.duty = parts[0].trim();
      Object.assign(t, splitNames_(parts.slice(1).join('-')));
      t.start = H(st);
      t.end = en - st >= 86400000 ? 8 : (H(en) + (M(en) ? 1 : 0)) % 24;
      t.rest = /休息/.test(t.duty);
    }
    // 「小華休息時間（18-20）」這種人名寫在前面的舊寫法
    if (t.rest && !t.names.length) {
      const p = people.find(p => [p.name, ...p.alias].some(n => n && t.duty.includes(n)));
      if (p) t.names = [p.alias[0] || p.name];
    }
    // 「2人」「兩人」：還沒決定是誰的人數，排班區多帶出幾列空白
    const CN = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
    let extra = 0;
    t.names = t.names.filter(n => {
      const c = n.match(/^(\d+|[一二兩三四五六])\s*(人|名|員)$/);
      if (c) extra += CN[c[1]] || Number(c[1]);
      return !c;
    });
    const matched = t.names.map(n => ({ name: n, person: find(n) || null }));
    return Object.assign(t, {
      allDay: ev.isAllDayEvent(), extra,
      people: matched.filter(x => x.person).map(x => x.person.name),
      unknown: matched.filter(x => !x.person).map(x => x.name),
      // 全天事項標題有寫時間（例如「TP複訓(08-18)-于萱」）也照標題的時間排
      kind: t.start === null ? '備註' : t.rest ? '休息' : t.names.length ? '指定人' : '待排',
    });
  });
}

/** 讀一天的資料（排班區用）：當月月班表、當天在隊／不在隊、當天日曆。 */
function loadDay(token, date) {
  need_(token);
  const [y, m] = date.split('-').map(Number);
  return { date, month: monthRoster_(y, m), here: peopleOn_(date), away: awayOn_(date), events: calendarOn_(date) };
}
