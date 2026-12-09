import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSchedule, evaluateDay, summarize, leavesWorkMinutes, leavesOverlap, taipeiMs, dateKey, minutesOf, addDays, dayType, leaveDays, renderTemplate, faultText, leaveSpanText, bossLabel, DEFAULT_TEMPLATES, maskEmail, fmtDurationShort, observedSince, statusStartAt, parseHHMM as t, inOpenHours, siteOpenAt, siteOpenNowAt, hoursText, DEFAULT_HOURS, countOnline, deviceLabel, shouldAlert,
} from './rules.js';

const at = (date, hhmm) => taipeiMs(date, hhmm);
const D = '2026-11-23'; // 週一
const day = (evs, extra = {}) => evaluateDay({
  date: D, today: '2026-11-25', nowMin: 600, workday: true,
  events: evs.map(([hhmm, status]) => ({ at: at(D, hhmm), status })),
  ...extra,
});

test('彈性上班：08:30 前以 08:30 起算，17:30 可下班', () => {
  const r = evaluateSchedule(t('08:10'));
  assert.equal(r.expectedLeave, t('17:30'));
  assert.equal(r.lateMinutes, 0);
});

test('彈性上班：08:45 到班，17:45 可下班', () => {
  assert.equal(evaluateSchedule(t('08:45')).expectedLeave, t('17:45'));
});

test('09:00 準時，18:00 下班', () => {
  const r = evaluateSchedule(t('09:00'));
  assert.equal(r.expectedLeave, t('18:00'));
  assert.equal(r.lateMinutes, 0);
});

test('09:10 到班：遲到 10 分，18:00 下班', () => {
  const r = evaluateSchedule(t('09:10'));
  assert.equal(r.lateMinutes, 10);
  assert.equal(r.expectedLeave, t('18:00'));
});

test('上午半天：13:00 前到不算遲到，18:00 下班', () => {
  const r = evaluateSchedule(t('12:50'), [{ kind: 'am' }]);
  assert.equal(r.lateMinutes, 0);
  assert.equal(r.expectedLeave, t('18:00'));
  assert.equal(evaluateSchedule(t('13:20'), [{ kind: 'am' }]).lateMinutes, 20);
});

test('下午半天：到班 + 3 小時下班', () => {
  assert.equal(evaluateSchedule(t('09:00'), [{ kind: 'pm' }]).expectedLeave, t('12:00'));
  assert.equal(evaluateSchedule(t('08:30'), [{ kind: 'pm' }]).expectedLeave, t('11:30'));
  assert.equal(evaluateSchedule(t('08:00'), [{ kind: 'pm' }]).expectedLeave, t('11:30'));
});

test('自訂時段：09:00–10:30 請假，10:30 後才算遲到', () => {
  const lv = [{ kind: 'custom', start: '09:00', end: '10:30' }];
  assert.equal(evaluateSchedule(t('10:20'), lv).lateMinutes, 0);
  assert.equal(evaluateSchedule(t('10:40'), lv).lateMinutes, 10);
});

test('自訂時段：16:00–18:00 請假，提早到 16:00 下班', () => {
  const lv = [{ kind: 'custom', start: '16:00', end: '18:00' }];
  assert.equal(evaluateSchedule(t('09:00'), lv).expectedLeave, t('16:00'));
});

test('自訂時段放到收服：提早上線的人可下線時間一起往前移', () => {
  // 08:30 上線（原本 17:30 可下線），17:30–18:00 請假 → 17:00
  assert.equal(evaluateSchedule(t('08:30'), [{ kind: 'custom', start: '17:30', end: '18:00' }]).expectedLeave, t('17:00'));
  assert.equal(evaluateSchedule(t('08:30'), [{ kind: 'custom', start: '17:29', end: '18:00' }]).expectedLeave, t('16:59'));
  // 假在可下線之後才開始也不會延後
  assert.equal(evaluateSchedule(t('09:00'), [{ kind: 'custom', start: '18:00', end: '19:00' }]).expectedLeave, t('18:00'));
});

test('重疊的閉關只算一次', () => {
  const am = { kind: 'am', date: D };
  const c = { kind: 'custom', start: '10:00', end: '12:00', date: D };
  assert.equal(leavesWorkMinutes([am, c]), 180);
  assert.equal(day([], { leaves: [am, c] }).requiredMinutes, 300);
  assert.equal(leavesOverlap(am, c), true);
  assert.equal(leavesOverlap(am, { kind: 'pm', date: D }), false); // 只在午休重疊
  assert.equal(leavesOverlap(am, { kind: 'custom', start: '14:00', end: '15:00', date: D }), false);
  assert.equal(leavesOverlap(am, { ...c, date: '2026-11-24' }), false);
});

test('整天假視為休假', () => {
  assert.equal(evaluateSchedule(0, [{ kind: 'full' }]).fullLeave, true);
  assert.equal(day([], { leaves: [{ kind: 'full', type: '特休' }] }).state, 'leave');
});

test('完整一天：工時扣午休', () => {
  const r = day([['08:50', 'makeup'], ['09:10', 'work'], ['12:00', 'lunch'], ['13:20', 'work'], ['18:10', 'off']]);
  assert.equal(r.state, 'complete');
  assert.equal(r.arrival, t('08:50'));
  assert.equal(r.expectedLeave, t('17:50'));
  assert.equal(r.overtimeMinutes, 20);
  assert.equal(r.lunchMinutes, 80);
  // 08:50–12:00 = 190 分；13:20–18:10 = 290 分
  assert.equal(r.workMinutes, 480);
});

test('離開座位算工時，並統計次數', () => {
  const r = day([['09:00', 'work'], ['10:00', 'away'], ['10:30', 'work'], ['17:00', 'off']]);
  assert.equal(r.awayCount, 1);
  assert.equal(r.awayMinutes, 30);
  assert.equal(r.workMinutes, 420);
  assert.equal(r.earlyMinutes, 60);
});

test('王座無人不算上線：一早只看到王座無人，以之後的上線起算遲到，之前的時段不算觀察時數', () => {
  const r = day([['09:12', 'away'], ['09:45', 'work'], ['18:00', 'off']]);
  assert.equal(r.arrival, t('09:45'));
  assert.equal(r.lateMinutes, 45);
  assert.equal(r.workMinutes, 435); // 09:45–18:00 扣午休
  assert.equal(r.awayCount, 0);
  assert.equal(r.awayMinutes, 0);
  assert.equal(r.state, 'complete');
});

test('王座無人不算上線：整天只有王座無人，視為沒看到上線', () => {
  const past = day([['09:12', 'away']]);
  assert.equal(past.arrival, null);
  assert.equal(past.state, 'noRecord');
  assert.equal(past.workMinutes, 0);
  const today = evaluateDay({ date: D, today: D, nowMin: t('10:00'), workday: true, events: [{ at: at(D, '09:12'), status: 'away' }] });
  assert.equal(today.state, 'pending');
  assert.equal(today.workMinutes, 0);
});

test('上線後的王座無人照常算觀察時數與次數', () => {
  const r = day([['08:50', 'work'], ['09:30', 'away'], ['10:00', 'back'], ['18:00', 'off']]);
  assert.equal(r.arrival, t('08:50'));
  assert.equal(r.awayCount, 1);
  assert.equal(r.awayMinutes, 30);
});

test('回到王座、睡覺回血都算工時，睡覺另計次數', () => {
  const r = day([['09:00', 'work'], ['10:00', 'away'], ['10:20', 'back'], ['14:00', 'nap'], ['14:30', 'work'], ['18:00', 'off']]);
  assert.equal(r.workMinutes, 480);
  assert.equal(r.napCount, 1);
  assert.equal(r.napMinutes, 30);
});

test('在家修煉：整天視為照班表上班，不計失誤', () => {
  const r = day([['10:30', 'remote']]); // 晚、也沒有下線紀錄
  assert.equal(r.remote, true);
  assert.equal(r.state, 'complete');
  assert.equal(r.lateMinutes, 0);
  assert.equal(r.earlyMinutes, 0);
  assert.equal(r.workMinutes, 480);
  // 下半場閉關：只算剩下的表定時數
  assert.equal(day([['09:30', 'remote']], { leaves: [{ kind: 'pm', type: 'x' }] }).workMinutes, 180);
  // 統計：算通關日，但不列入上線時刻
  const s = summarize([r, day([['08:50', 'work'], ['18:00', 'off']])]);
  assert.equal(s.completeDays, 2);
  assert.equal(s.remoteDays, 1);
  assert.equal(s.lateCount, 0);
  assert.equal(s.avgArrival, t('08:50'));
  assert.equal(s.workMinutes, 480 + 490); // 在家修煉 480 + 08:50–18:00 扣午休 490
});

test('發呆摸魚：算上線時數，另計次數與時間', () => {
  const r = day([['09:00', 'work'], ['10:00', 'slack'], ['10:40', 'work'], ['18:00', 'off']]);
  assert.equal(r.workMinutes, 480);
  assert.equal(r.slackCount, 1);
  assert.equal(r.slackMinutes, 40);
  const s = summarize([r]);
  assert.equal(s.slackCount, 1);
  assert.equal(s.slackMinutes, 40);
});

test('傳聞：不改變狀態、不算時數，但會留在日誌', () => {
  const r = day([['09:00', 'work'], ['10:00', 'rumor'], ['18:00', 'off']]);
  assert.equal(r.workMinutes, 480);
  assert.equal(r.events.length, 3);
  assert.equal(r.segments.length, 2);
  // 只有傳聞的日子＝無情報
  assert.equal(day([['10:00', 'rumor']]).state, 'noRecord');
});

test('休戰日在家修煉：不算假日加場，地圖顯示在家修煉', () => {
  const r = day([['10:00', 'remote']], { workday: false });
  assert.equal(r.state, 'holiday');
  assert.equal(r.remoteHoliday, true);
  assert.equal(r.remote, false); // 不鎖記錄（人可能後來進公司）
  assert.equal(day([['10:00', 'work']], { workday: false }).state, 'extra');
});

test('休戰日只看到王座無人，不算假日加場', () => {
  assert.equal(day([['10:00', 'away']], { workday: false }).state, 'holiday');
  assert.equal(day([['10:00', 'away'], ['10:30', 'work']], { workday: false }).state, 'extra');
});

test('範本舊變數 {今日上線} 對應到 {觀察時數}', () => {
  assert.equal(renderTemplate('今日上線：{今日上線}', { 觀察時數: '3 小時' }), '今日上線：3 小時');
});

test('過去日沒有下班紀錄 → missingOff', () => {
  assert.equal(day([['09:00', 'work']]).state, 'missingOff');
});

test('今天沒下班 → inProgress，工時算到現在', () => {
  const r = evaluateDay({
    date: '2026-11-25', today: '2026-11-25', nowMin: t('10:00'), workday: true,
    events: [{ at: at('2026-11-25', '09:00'), status: 'work' }],
  });
  assert.equal(r.state, 'inProgress');
  assert.equal(r.workMinutes, 60);
});

test('過去工作日沒任何紀錄 → noRecord；假日 → holiday', () => {
  assert.equal(day([]).state, 'noRecord');
  assert.equal(day([], { workday: false }).state, 'holiday');
});

test('上半場＋下半場，或兩段自訂假補滿整天 → 閉關', () => {
  assert.equal(day([], { leaves: [{ kind: 'am' }, { kind: 'pm' }] }).state, 'leave');
  assert.equal(day([], { leaves: [{ kind: 'custom', start: '09:00', end: '12:00' }, { kind: 'custom', start: '13:00', end: '18:00' }] }).state, 'leave');
  assert.notEqual(day([], { leaves: [{ kind: 'custom', start: '09:00', end: '11:00' }, { kind: 'custom', start: '13:00', end: '18:00' }] }).state, 'leave');
});

test('遲到、早退跨午休時扣掉午休', () => {
  assert.equal(evaluateSchedule(t('13:30')).lateMinutes, 210);
  const r = day([['09:00', 'work'], ['11:00', 'off']]);
  assert.equal(r.earlyMinutes, 360);
});

test('未來的閉關不論全日或半天都不計入統計', () => {
  const future = (leaves) => evaluateDay({ date: '2026-11-30', today: '2026-11-25', nowMin: 600, workday: true, events: [], leaves });
  const s = summarize([future([{ kind: 'full', type: 'a' }]), future([{ kind: 'am', type: 'b' }])]);
  assert.deepEqual(s.leaveByType, {});
  assert.equal(s.workdays, 0);
});

test('今天冒險中不算進情報完整度的分母', () => {
  const today = evaluateDay({ date: '2026-11-25', today: '2026-11-25', nowMin: 600, workday: true, events: [{ at: at('2026-11-25', '09:00'), status: 'work' }] });
  const s = summarize([day([['09:00', 'work'], ['18:00', 'off']]), today]);
  assert.equal(s.observableDays, 1);
  assert.equal(s.completeDays, 1);
});

test('bossLabel 與範本的 {魔王}', () => {
  assert.equal(bossLabel({ level: 30, name: '魔王' }), 'Lv.30 魔王');
  assert.equal(renderTemplate(DEFAULT_TEMPLATES.lunch, { 魔王: 'Lv.50 魔王', 時間: '12:00', 旁白: '' }), '🍖 Lv.50 魔王 吃飯中（12:00）');
});

test('maskEmail：只留前幾個字，看不出完整 email', () => {
  assert.equal(maskEmail('john.smith@gmail.com'), 'jo***@g***.com');
  assert.equal(maskEmail('AB@Yahoo.com.tw'), 'a***@y***.com.tw');
  assert.equal(maskEmail('x@localhost'), 'x***@l***');
  assert.equal(maskEmail(''), '***');
  assert.equal(maskEmail('not-an-email'), '***');
  assert.equal(maskEmail('😀a@gmail.com'), '😀***@g***.com'); // 只有 2 個字元，只留 1 個
});

test('fmtDurationShort：窄欄位用的短格式', () => {
  assert.equal(fmtDurationShort(472), '7時52分');
  assert.equal(fmtDurationShort(120), '2時');
  assert.equal(fmtDurationShort(5), '5分');
});

test('19:00 後停止計時：今天還沒下線的時段只算到 19:00', () => {
  const r = day([['09:00', 'work']], { today: D, nowMin: t('21:30') });
  assert.equal(r.workMinutes, 9 * 60); // 09:00–19:00 扣午休 1 小時
  const before = day([['09:00', 'work']], { today: D, nowMin: t('18:00') });
  assert.equal(before.workMinutes, 8 * 60);
  const late = day([['19:30', 'work']], { today: D, nowMin: t('21:00') }); // 19:00 後才記錄的不算時數
  assert.equal(late.workMinutes, 0);
  assert.equal(observedSince(t('17:35'), t('20:22')), 85);
  assert.equal(observedSince(t('17:35'), t('18:00')), 25);
  assert.equal(observedSince(t('19:30'), t('20:00')), 0);
});

test('statusStartAt：連續相同狀態從第一筆起算', () => {
  const ev = (hhmm, status) => ({ at: at(D, hhmm), status });
  assert.equal(statusStartAt([]), null);
  assert.equal(statusStartAt([ev('09:58', 'away')]), at(D, '09:58'));
  assert.equal(statusStartAt([ev('11:09', 'away'), ev('09:58', 'away')]), at(D, '09:58'));
  assert.equal(statusStartAt([ev('09:00', 'away'), ev('09:30', 'back'), ev('10:00', 'away'), ev('11:00', 'away')]), at(D, '10:00'));
});

test('leaveSpanText', () => {
  assert.equal(leaveSpanText({ kind: 'pm' }), '下半場');
  assert.equal(leaveSpanText({ kind: 'custom', start: '14:00', end: '16:00' }), '14:00–16:00');
});

test('時間一律以台灣時間計算，與執行環境時區無關', () => {
  const ms = taipeiMs('2026-11-24', '00:30'); // 台灣 11/24 00:30 = UTC 11/23 16:30
  assert.equal(new Date(ms).toISOString(), '2026-11-23T16:30:00.000Z');
  assert.equal(dateKey(ms), '2026-11-24');
  assert.equal(minutesOf(ms), 30);
  assert.ok(Number.isNaN(taipeiMs('2026-11-24', '')));
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('dayType：手動覆寫 > 行事曆 > 週末', () => {
  const cal = { '2026-12-25': { isHoliday: true, description: '行憲紀念日' } };
  assert.equal(dayType('2026-12-25', cal).workday, false);
  assert.equal(dayType('2026-12-25', cal, { '2026-12-25': 'workday' }).workday, true);
  assert.equal(dayType('2026-11-28', {}).workday, false); // 週六
  assert.equal(dayType('2026-11-27', {}).workday, true);
});

test('休假天數', () => {
  assert.equal(leaveDays({ kind: 'full' }), 1);
  assert.equal(leaveDays({ kind: 'pm' }), 0.5);
  assert.equal(leaveDays({ kind: 'custom', start: '14:00', end: '16:00' }), 0.25);
});

test('summarize：未完整的天數不算進工時與早退', () => {
  const days = [
    day([['09:10', 'work'], ['18:00', 'off']]),
    day([['08:40', 'work']]), // 未記錄下班
    day([]),
    day([], { leaves: [{ kind: 'full', type: '特休' }] }),
  ];
  const s = summarize(days);
  assert.equal(s.workdays, 4);
  assert.equal(s.completeDays, 1);
  assert.equal(s.missingOffDays, 1);
  assert.equal(s.noRecordDays, 1);
  assert.equal(s.lateCount, 1);
  assert.equal(s.lateMinutes, 10);
  assert.equal(s.requiredMinutes, 480);
  assert.equal(s.leaveByType['特休'], 1);
  assert.equal(s.avgArrival, t('08:55'));
  assert.equal(s.earliestArrival.minutes, t('08:40'));
  assert.equal(s.latestArrival.minutes, t('09:10'));
});

test('faultText：註明遲到／早退，沒有失誤時為空', () => {
  assert.equal(faultText(day([['09:10', 'work'], ['17:30', 'off']])), '⚠️ 失誤（遲到 10 分、早退 30 分）');
  assert.equal(faultText(day([['09:10', 'work']])), '⚠️ 失誤（遲到 10 分）');
  assert.equal(faultText(day([['09:00', 'work'], ['18:00', 'off']])), '');
});

test('renderTemplate：替換變數並清掉多餘空行', () => {
  assert.equal(renderTemplate('{狀態}・{時間}\n{旁白}\n', { 狀態: '吃飯中', 時間: '12:03', 旁白: '' }), '吃飯中・12:03');
  // 中間的空變數行也要拿掉，不留空行
  assert.equal(renderTemplate('上線\n{失誤}\n{旁白}', { 失誤: '', 旁白: '開會' }), '上線\n開會');
  // 帶標籤的行，變數沒資料時整行拿掉
  assert.equal(renderTemplate('上線\n備註：{旁白}', { 旁白: '' }), '上線');
  // 舊名稱 {備註} 仍可用
  assert.equal(renderTemplate('備註：{備註}', { 旁白: '去銀行' }), '備註：去銀行');
  // 不認得的變數原樣保留
  assert.equal(renderTemplate('{不存在}', {}), '{不存在}');
  // 內建屬性名稱不會被替換
  assert.equal(renderTemplate('x {constructor}', {}), 'x {constructor}');
});

test('定時開放：只有平日的時段內開放（台灣時間），手動關閉優先', () => {
  const h = { ...DEFAULT_HOURS, hoursOn: true }; // 平日 09:00–17:00
  assert.equal(hoursText(h), '平日 09:00–17:00');
  assert.equal(inOpenHours(h, at('2026-11-23', '08:59')), false); // 週一
  assert.equal(inOpenHours(h, at('2026-11-23', '09:00')), true);
  assert.equal(inOpenHours(h, at('2026-11-27', '16:59')), true); // 週五
  assert.equal(inOpenHours(h, at('2026-11-27', '17:00')), false);
  assert.equal(inOpenHours(h, at('2026-11-28', '10:00')), false); // 週六
  assert.equal(inOpenHours(h, at('2026-11-29', '10:00')), false); // 週日
  assert.equal(inOpenHours({ ...h, hoursOn: false }, at('2026-11-28', '03:00')), true); // 沒啟用：不受時段限制
  assert.equal(siteOpenAt({ ...h, siteOpen: true }, at('2026-11-23', '10:00')), true);
  assert.equal(siteOpenAt({ ...h, siteOpen: false }, at('2026-11-23', '10:00')), false);
  assert.equal(siteOpenAt({ ...h, siteOpen: true }, at('2026-11-23', '18:00')), false);
  // 網頁：開放晚 5 秒、關閉不延後
  assert.equal(siteOpenNowAt(h, at('2026-11-23', '09:00') + 3000), false);
  assert.equal(siteOpenNowAt(h, at('2026-11-23', '09:00') + 6000), true);
  assert.equal(siteOpenNowAt(h, at('2026-11-23', '17:00')), false);
});

test('定時開放的預設時段：資料庫規則與 rules.js 一致', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
  assert.equal(Number(src.match(/function defaultFrom\(\) \{ return (\d+); \}/)[1]), DEFAULT_HOURS.openFrom);
  assert.equal(Number(src.match(/function defaultTo\(\) \{ return (\d+); \}/)[1]), DEFAULT_HOURS.openTo);
});

test('在線人數：同一台裝置只算一人（不論帳號、視窗數）；同一個帳號在多台裝置也算一人；不看 IP', () => {
  const r = countOnline([
    { key: 'p1', d: 'devA', uid: 'u1' },
    { key: 'p2', d: 'devA', uid: 'u1' }, // 同一台的另一個視窗
    { key: 'p3', d: 'devB', uid: 'u1' }, // 同一個帳號在手機上
    { key: 'p4', d: 'devC', uid: 'u2' }, // 另一台電腦、另一個帳號（即使同一個 IP）→ 另一人
    { key: 'p5', d: 'devC', uid: 'u3' }, // 同一台電腦換帳號 → 仍是同一人
    { key: 'p6', d: 'devD' },            // 沒登入的觀戰者
    { key: 'p7', d: 'devD' },            // 同一位觀戰者的另一個視窗
    { key: 'p8', d: 'devA' },            // devA 上沒登入的視窗 → 跟 u1 同一人
    { key: 'p9' },                       // 舊版網頁沒有帶裝置：每筆各算一人
  ]);
  assert.equal(r.total, 4); // devA/devB/u1、devC/u2/u3、devD、p9
  assert.deepEqual([...r.uids].sort(), ['u1', 'u2', 'u3']);
  assert.equal(r.anon, 2); // devD、p9：沒有任何登入帳號的人
  assert.deepEqual([...r.anonDevices], ['devD']); // 未登入且在線的裝置（舊版紀錄沒有裝置代號，不列入）
});

test('裝置類型：把 User-Agent 轉成「系統・瀏覽器」短標籤', () => {
  const cases = [
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', 'iPhone・Safari'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.9.0', 'iPhone・LINE'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1', 'iPhone・Chrome'],
    ['Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0 Mobile Safari/537.36', 'Android・Samsung'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36', 'Android・Chrome'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0', 'Windows・Edge'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0', 'Windows・Firefox'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', 'Mac・Chrome'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15', 'Mac・Safari'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', 'iPhone・App'], // App 內建瀏覽器
    ['', ''],
  ];
  for (const [ua, label] of cases) assert.equal(deviceLabel(ua), label, ua);
  // iPadOS 預設偽裝成 Mac，用觸控判斷
  assert.equal(deviceLabel(cases[8][0], { touch: true }), 'iPad・Safari');
  // 格式與資料庫規則一致：英文短字＋「・」
  for (const [ua] of cases) assert.match(deviceLabel(ua), /^([A-Za-z]{1,10}・[A-Za-z]{1,10})?$/);
});

test('即時提醒：剛記錄的狀態與傳聞才提醒，補登的舊紀錄、很久才同步到的、已隱藏的不提醒', () => {
  const now = at(D, '10:00');
  const min = 60 * 1000;
  assert.equal(shouldAlert({ status: 'work', at: now - 2 * min, loggedAt: now - min }, now), true);
  assert.equal(shouldAlert({ status: 'rumor', note: '聽說', at: now, loggedAt: now }, now), true);
  assert.equal(shouldAlert({ status: 'work', at: now - 30 * min, loggedAt: now }, now), true); // 晚 30 分才記：仍提醒
  assert.equal(shouldAlert({ status: 'work', at: now - 61 * min, loggedAt: now }, now), false); // 補登 1 小時前的
  assert.equal(shouldAlert({ status: 'work', at: now - 11 * min, loggedAt: now - 11 * min }, now), false); // 很久才同步到
  assert.equal(shouldAlert({ status: 'work', at: now, loggedAt: now + 2 * min }, now), true); // 記錄者時鐘快一點
  assert.equal(shouldAlert({ status: 'work', at: now }, now), true); // 沒有記錄時間：以發生時間判斷
  assert.equal(shouldAlert({ status: 'work', at: now, loggedAt: now, deleted: true }, now), false);
  assert.equal(shouldAlert({ status: 'bogus', at: now, loggedAt: now }, now), false);
});
