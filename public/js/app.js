/* =====================================================
   TradeDesk — Main Application Logic
   ===================================================== */

// ---- State ----
let allData = { strategies: [], entries: [] };
let activeStrategies = new Set(['all']); // 'all' means everything selected
let fromDate = null;
let toDate = null;
let activePreset = 'ALL';
let calYear = 2025;
let calMonth = 0;
let calInitialised = false;

// ---- Charts registry ----
const charts = {};

// ---- Palette (polarity validated for CVD on the dark card surface) ----
const C = {
  green: '#2fcf93',
  red: '#e0364f',
  greenA: a => `rgba(47,207,147,${a})`,
  redA: a => `rgba(224,54,79,${a})`,
  accent: '#3ee8ff',
  series1: '#1fa9d6',  // all-time
  series2: '#8b6cf0',  // focus month
  text: '#e9f1ff',
  text2: '#8fa0c2',
  text3: '#56658a',
  grid: 'rgba(120,170,255,0.07)',
  zero: 'rgba(160,190,255,0.35)',
};

// ---- Utility ----
const fmt = n => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.abs(n));
const fmtSigned = n => (n >= 0 ? '+₹' : '-₹') + fmt(n);
const fmtPct = n => (n >= 0 ? '+' : '') + Number(n).toFixed(2) + '%';
const sum = arr => arr.reduce((s, v) => s + v, 0);
const pnlClass = v => (v >= 0 ? 'pnl-pos' : 'pnl-neg');
const pnlColor = v => (v >= 0 ? 'var(--green)' : 'var(--red)');

function fmtCompact(v, signed = false) {
  const a = Math.abs(v);
  let s;
  if (a >= 1e7) s = (a / 1e7).toFixed(2) + 'Cr';
  else if (a >= 1e5) s = (a / 1e5).toFixed(2) + 'L';
  else if (a >= 1e3) s = (a / 1e3).toFixed(1) + 'k';
  else s = String(Math.round(a));
  const sign = v < 0 ? '-' : (signed && v > 0 ? '+' : '');
  return sign + '₹' + s;
}

const shortDate = d => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
const longDate = d => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const isoDate = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

function getFilteredEntries() {
  let entries = [...allData.entries];
  if (!activeStrategies.has('all')) {
    entries = entries.filter(e => activeStrategies.has(e.strategy));
  }
  if (fromDate) entries = entries.filter(e => e.date >= fromDate);
  if (toDate) entries = entries.filter(e => e.date <= toDate);
  return entries;
}

function getStrategyColor(id) {
  const s = allData.strategies.find(s => s.id === id);
  return s ? s.color : '#666';
}

function getStrategyName(id) {
  const s = allData.strategies.find(s => s.id === id);
  return s ? s.name : id;
}

// Strategy part of "Trader - Strategy". If two traders share a strategy name,
// the trader is added after it so the labels stay distinct.
function stripTrader(name) {
  const idx = name.indexOf(' - ');
  return idx > -1 ? name.substring(idx + 3).trim() : name;
}
function getShortName(id) {
  const name = getStrategyName(id);
  const short = stripTrader(name);
  if (short === name) return name;
  const clash = allData.strategies.some(s => s.id !== id && stripTrader(s.name).toLowerCase() === short.toLowerCase());
  return clash ? `${short} · ${getTraderName(name)}` : short;
}

function destroyChart(key) {
  if (charts[key]) {
    charts[key].destroy();
    delete charts[key];
  }
}

function setEmpty(canvasId, empty) {
  const wrap = document.getElementById(canvasId).parentElement;
  wrap.classList.toggle('is-empty', !!empty);
}

// ---- JSONBin Cloud Data Layer ----
const JSONBIN_URL = 'https://api.jsonbin.io/v3/b/6a277c11f5f4af5e29cf0aa4';
const JSONBIN_KEY = '$2a$10$ltL1rqkRTTpPVWDvXbVxLuhZKAjDWwkiKyLBfufm3HuTKj7yUGPZe';

let lastFetchOk = true;

async function getData() {
  try {
    const res = await fetch(JSONBIN_URL + '/latest', {
      headers: { 'X-Access-Key': JSONBIN_KEY }
    });
    const json = await res.json();
    lastFetchOk = res.ok;
    return json.record || { strategies: [], entries: [] };
  } catch {
    lastFetchOk = false;
    return { strategies: [], entries: [] };
  }
}

async function saveData(data) {
  const res = await fetch(JSONBIN_URL, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-Access-Key': JSONBIN_KEY
    },
    body: JSON.stringify(data)
  });
  return res.ok;
}

async function loadData() {
  showLoader(true);
  allData = await getData();
  showLoader(false);
  if (!calInitialised && allData.entries.length) {
    // open the heatmap on the most recent month that has trades
    const latest = allData.entries.map(e => e.date).sort().pop();
    calYear = +latest.substring(0, 4);
    calMonth = +latest.substring(5, 7) - 1;
    calInitialised = true;
  }
  updateSyncStatus();
  renderTraderFilters();
  renderStrategyFilters();
  renderDashboard();
  populateStrategyDropdown();
  if (!document.getElementById('section-strategies').classList.contains('hidden')) renderStrategiesPage();
  if (!document.getElementById('section-entries').classList.contains('hidden')) renderEntriesTable();
  if (!document.getElementById('section-compare').classList.contains('hidden') && typeof renderCompare === 'function') renderCompare();
}

function updateSyncStatus() {
  const el = document.getElementById('syncStatus');
  const dot = document.querySelector('.live-dot');
  if (!lastFetchOk) {
    el.textContent = 'offline — could not reach cloud store';
    dot.classList.add('off');
    return;
  }
  dot.classList.remove('off');
  const n = allData.entries.length;
  const latest = n ? allData.entries.map(e => e.date).sort().pop() : null;
  el.textContent = `synced · ${n} entries${latest ? ' · last ' + shortDate(latest) : ''}`;
}

function showLoader(on) {
  let el = document.getElementById('globalLoader');
  if (!el) {
    el = document.createElement('div');
    el.id = 'globalLoader';
    document.body.appendChild(el);
  }
  el.style.opacity = on ? '1' : '0';
}

// ---- Navigation ----
function navigate(section) {
  document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
  document.querySelectorAll('.nav-item, .mobile-tab').forEach(n => n.classList.remove('active'));

  document.getElementById(`section-${section}`).classList.remove('hidden');
  document.querySelectorAll(`[data-section="${section}"]`).forEach(el => el.classList.add('active'));

  const titles = { dashboard: 'Execution Analysis', entries: 'Log Entry', strategies: 'Manage Strategies', compare: 'Backtest vs Live' };
  document.getElementById('pageTitle').textContent = titles[section];
  document.getElementById('rangePresets').style.visibility = section === 'strategies' ? 'hidden' : '';

  closeMobileSidebar();

  if (section === 'entries') { populateStrategyDropdown(); renderEntriesTable(); }
  if (section === 'strategies') renderStrategiesPage();
  if (section === 'compare' && typeof renderCompare === 'function') renderCompare();
}

document.querySelectorAll('.nav-item, .mobile-tab').forEach(el => {
  el.addEventListener('click', e => {
    e.preventDefault();
    navigate(el.dataset.section);
  });
});

// ---- Mobile sidebar drawer ----
function closeMobileSidebar() {
  document.querySelector('.sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('active');
}

document.getElementById('mobileMenuBtn').addEventListener('click', () => {
  document.querySelector('.sidebar').classList.toggle('open');
  document.getElementById('sidebarOverlay').classList.toggle('active');
});

document.getElementById('sidebarOverlay').addEventListener('click', closeMobileSidebar);

// ---- Strategy Filter Chips ----
function renderStrategyFilters() {
  const container = document.getElementById('strategyFilters');
  const isAll = activeStrategies.has('all');

  container.innerHTML = `
    <label class="strategy-chip ${isAll ? 'active' : ''}" data-id="all">
      <span class="chip-dot" style="background:linear-gradient(135deg,#3ee8ff,#8b6cf0)"></span> All Strategies
    </label>
    ${allData.strategies.map(s => `
      <label class="strategy-chip ${!isAll && activeStrategies.has(s.id) ? 'active' : ''}" data-id="${s.id}">
        <span class="chip-dot" style="background:${s.color};--dot:${s.color}"></span> ${s.name}
      </label>
    `).join('')}
  `;

  container.querySelectorAll('.strategy-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const id = chip.dataset.id;
      if (id === 'all') {
        activeStrategies = new Set(['all']);
      } else {
        activeStrategies.delete('all');
        if (activeStrategies.has(id)) {
          activeStrategies.delete(id);
          if (activeStrategies.size === 0) activeStrategies = new Set(['all']);
        } else {
          activeStrategies.add(id);
          if (activeStrategies.size === allData.strategies.length) activeStrategies = new Set(['all']);
        }
      }
      container.querySelectorAll('.strategy-chip').forEach(c => {
        const cid = c.dataset.id;
        c.classList.toggle('active',
          cid === 'all' ? activeStrategies.has('all') : (!activeStrategies.has('all') && activeStrategies.has(cid))
        );
      });
      renderTraderFilters();
      renderDashboard();
    });
  });
}

// ---- Trader Filter ----
function getTraderName(strategyName) {
  const idx = strategyName.indexOf(' - ');
  return idx > -1 ? strategyName.substring(0, idx).trim() : strategyName;
}

function getTraderGroups() {
  const groups = {};
  allData.strategies.forEach(s => {
    const trader = getTraderName(s.name);
    if (!groups[trader]) groups[trader] = [];
    groups[trader].push(s.id);
  });
  return groups;
}

function activeTrader() {
  if (activeStrategies.has('all')) return null;
  const groups = getTraderGroups();
  for (const [trader, ids] of Object.entries(groups)) {
    if (ids.length > 0 && ids.every(id => activeStrategies.has(id)) && activeStrategies.size === ids.length) {
      return trader;
    }
  }
  return null;
}

function renderTraderFilters() {
  const container = document.getElementById('traderFilters');
  const section = container.closest('.sidebar-section');
  const groups = getTraderGroups();
  const traders = Object.keys(groups);

  if (traders.length < 2) {
    container.innerHTML = '';
    section.style.display = 'none';
    return;
  }
  section.style.display = '';

  const current = activeTrader();

  container.innerHTML = `
    <label class="strategy-chip ${current === null ? 'active' : ''}" data-trader="all">
      <span class="chip-dot" style="background:linear-gradient(135deg,#3ee8ff,#8b6cf0)"></span> All
    </label>
    ${traders.map(t => `
      <label class="strategy-chip ${current === t ? 'active' : ''}" data-trader="${t}">
        ${t}
      </label>
    `).join('')}
  `;

  container.querySelectorAll('.strategy-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const trader = chip.dataset.trader;
      activeStrategies = trader === 'all' ? new Set(['all']) : new Set(groups[trader]);
      renderTraderFilters();
      renderStrategyFilters();
      renderDashboard();
    });
  });
}

// ---- Date Filter ----
function setPresetActive(key) {
  activePreset = key;
  document.querySelectorAll('#rangePresets button').forEach(b => b.classList.toggle('active', b.dataset.range === key));
}

function rerenderAfterDateChange() {
  updateDateLabel();
  renderDashboard();
  if (!document.getElementById('section-entries').classList.contains('hidden')) renderEntriesTable();
  if (!document.getElementById('section-compare').classList.contains('hidden') && typeof renderCompare === 'function') renderCompare();
}

document.getElementById('applyFilter').addEventListener('click', () => {
  fromDate = document.getElementById('dateFrom').value || null;
  toDate = document.getElementById('dateTo').value || null;
  setPresetActive(fromDate || toDate ? null : 'ALL');
  rerenderAfterDateChange();
  closeMobileSidebar();
});

document.getElementById('resetFilter').addEventListener('click', () => {
  fromDate = null;
  toDate = null;
  document.getElementById('dateFrom').value = '';
  document.getElementById('dateTo').value = '';
  setPresetActive('ALL');
  rerenderAfterDateChange();
});

// Calendar periods; the financial year runs 1 Apr – 31 Mar (India)
const PRESET_NAMES = { TM: 'This month', LM: 'Last month', TQ: 'This quarter', TFY: 'This FY', LFY: 'Last FY' };

function presetRange(key, now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth();
  const fyStart = m >= 3 ? y : y - 1; // FY containing today starts 1 Apr of this year
  const q = Math.floor(m / 3) * 3;
  const span = {
    TM: [new Date(y, m, 1), new Date(y, m + 1, 0)],
    LM: [new Date(y, m - 1, 1), new Date(y, m, 0)],
    TQ: [new Date(y, q, 1), new Date(y, q + 3, 0)],
    TFY: [new Date(fyStart, 3, 1), new Date(fyStart + 1, 2, 31)],
    LFY: [new Date(fyStart - 1, 3, 1), new Date(fyStart, 2, 31)],
  }[key];
  return span ? span.map(isoDate) : [null, null];
}

function presetDetail(key) {
  const [from, to] = presetRange(key);
  if (!from) return '';
  const d = s => new Date(s + 'T00:00:00');
  const mon = s => d(s).toLocaleDateString('en-IN', { month: 'short' });
  const yr = s => d(s).getFullYear();
  if (key === 'TM' || key === 'LM') return `${mon(from)} ${yr(from)}`;
  if (key === 'TQ') return `${mon(from)} – ${mon(to)} ${yr(to)}`;
  return `FY ${yr(from)}-${String(yr(to)).slice(2)}`;
}

document.querySelectorAll('#rangePresets button').forEach(btn => {
  const key = btn.dataset.range;
  if (PRESET_NAMES[key]) btn.title = `${PRESET_NAMES[key]} · ${presetDetail(key)}`;
  btn.addEventListener('click', () => {
    [fromDate, toDate] = presetRange(key);
    document.getElementById('dateFrom').value = fromDate || '';
    document.getElementById('dateTo').value = toDate || '';
    setPresetActive(key);
    rerenderAfterDateChange();
  });
});

function rangeLabel() {
  if (fromDate || toDate) {
    if (activePreset && PRESET_NAMES[activePreset]) return `${PRESET_NAMES[activePreset]} · ${presetDetail(activePreset)}`;
    return `${fromDate ? shortDate(fromDate) : '…'} → ${toDate ? shortDate(toDate) : '…'}`;
  }
  return 'All time';
}

function updateDateLabel() {
  document.getElementById('dateRangeLabel').textContent = rangeLabel();
}

// ---- Core statistics ----
function dailySeries(entries) {
  const map = {};
  entries.forEach(e => {
    const d = map[e.date] || (map[e.date] = { date: e.date, pnl: 0, funds: 0, items: [] });
    d.pnl += e.pnl;
    d.funds += e.investedFunds;
    d.items.push(e);
  });
  return Object.values(map).sort((a, b) => a.date.localeCompare(b.date));
}

function computeStats(entries) {
  const days = dailySeries(entries);
  const pnls = days.map(d => d.pnl);
  const total = sum(pnls);
  const wins = pnls.filter(p => p > 0);
  const losses = pnls.filter(p => p < 0);
  const flats = pnls.length - wins.length - losses.length;
  const grossWin = sum(wins);
  const grossLoss = Math.abs(sum(losses));

  // equity + drawdown (peak starts at 0 = starting capital)
  let cum = 0, peak = 0, maxDD = 0, maxDDDate = null;
  const cumArr = [], ddArr = [];
  days.forEach(d => {
    cum += d.pnl;
    peak = Math.max(peak, cum);
    const dd = cum - peak;
    if (dd < maxDD) { maxDD = dd; maxDDDate = d.date; }
    cumArr.push(cum);
    ddArr.push(dd);
  });

  // streaks
  let longestW = 0, longestL = 0, run = 0, runSign = 0;
  pnls.forEach(p => {
    const s = p > 0 ? 1 : p < 0 ? -1 : 0;
    if (s !== 0 && s === runSign) run++;
    else { run = s ? 1 : 0; runSign = s; }
    if (s > 0) longestW = Math.max(longestW, run);
    if (s < 0) longestL = Math.max(longestL, run);
  });

  // risk-adjusted: daily return on deployed capital
  const rets = days.filter(d => d.funds > 0).map(d => d.pnl / d.funds);
  let sharpe = null;
  if (rets.length >= 2) {
    const mean = sum(rets) / rets.length;
    const sd = Math.sqrt(sum(rets.map(r => (r - mean) ** 2)) / (rets.length - 1));
    if (sd > 0) sharpe = (mean / sd) * Math.sqrt(252);
  }

  const latest = days.length ? days[days.length - 1] : null;
  const latestFunds = latest ? latest.funds : 0;

  return {
    days, pnls, total, wins, losses, flats, grossWin, grossLoss,
    winRate: days.length ? (wins.length / days.length) * 100 : 0,
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? -grossLoss / losses.length : 0,
    bestDay: wins.length ? Math.max(...wins) : 0,
    worstDay: losses.length ? Math.min(...losses) : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    expectancy: days.length ? total / days.length : 0,
    cumArr, ddArr, maxDD, maxDDDate,
    currentDD: ddArr.length ? ddArr[ddArr.length - 1] : 0,
    longestW, longestL,
    currentStreak: run, currentStreakSign: runSign,
    sharpe, latest, latestFunds,
    returnPct: latestFunds > 0 ? (total / latestFunds) * 100 : 0,
  };
}

// The "month to date" view: current month, or the latest month with trades if this month is empty
function getFocusMonth(entries) {
  const now = new Date();
  const cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthName = p => new Date(+p.substring(0, 4), +p.substring(5, 7) - 1, 1)
    .toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  if (!entries.length || entries.some(e => e.date.startsWith(cur))) {
    return { prefix: cur, isCurrent: true, label: monthName(cur), short: 'MTD' };
  }
  const latest = entries.map(e => e.date).sort().pop().substring(0, 7);
  return { prefix: latest, isCurrent: false, label: monthName(latest), short: monthName(latest) };
}

// ---- Chart.js global look ----
Chart.defaults.color = C.text2;
Chart.defaults.font.family = "'JetBrains Mono', monospace";
Chart.defaults.font.size = 10;
Chart.defaults.borderColor = C.grid;
Chart.defaults.animation.duration = 650;
Chart.defaults.plugins.legend.labels.usePointStyle = true;
Chart.defaults.plugins.legend.labels.pointStyleWidth = 8;
Chart.defaults.plugins.legend.labels.boxHeight = 7;
Chart.defaults.plugins.legend.labels.padding = 14;
Chart.defaults.plugins.legend.labels.color = C.text2;
Object.assign(Chart.defaults.plugins.tooltip, {
  backgroundColor: 'rgba(8,12,24,0.94)',
  borderColor: 'rgba(62,232,255,0.35)',
  borderWidth: 1,
  padding: 10,
  cornerRadius: 10,
  titleColor: C.text2,
  bodyColor: C.text,
  titleFont: { family: "'JetBrains Mono', monospace", size: 11, weight: '500' },
  bodyFont: { family: "'JetBrains Mono', monospace", size: 12 },
  boxPadding: 5,
  usePointStyle: true,
});

// Vertical crosshair on hover (enabled per chart)
Chart.register({
  id: 'crosshair',
  afterDatasetsDraw(chart, args, opts) {
    if (!opts || !opts.enabled) return;
    const act = chart.getActiveElements();
    if (!act.length) return;
    const x = act[0].element.x;
    const { top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = 'rgba(62,232,255,0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.restore();
  }
});

// Gridlines: faint everywhere, a brighter hairline at zero
const zeroGrid = { color: c => (c.tick && c.tick.value === 0 ? C.zero : C.grid) };
const rupeeTick = v => fmtCompact(v);
const pctTick = v => v + '%';

function lineGradient(context, rgb, top = 0.32, bottom = 0.0) {
  const { ctx, chartArea } = context.chart;
  if (!chartArea) return 'transparent';
  const g = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
  g.addColorStop(0, `rgba(${rgb},${top})`);
  g.addColorStop(1, `rgba(${rgb},${bottom})`);
  return g;
}

// ---- HTML tooltip (calendar, ring) ----
const tipEl = document.getElementById('vizTip');
function showTip(html, x, y) {
  tipEl.innerHTML = html;
  tipEl.classList.add('show');
  const r = tipEl.getBoundingClientRect();
  let left = x + 14, top = y + 14;
  if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > window.innerHeight - 8) top = y - r.height - 14;
  tipEl.style.left = left + 'px';
  tipEl.style.top = top + 'px';
}
function hideTip() { tipEl.classList.remove('show'); }

// ---- Count-up animation for headline numbers ----
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function countUp(el, target, format) {
  if (reduceMotion) { el.textContent = format(target); return; }
  const start = performance.now(), dur = 800;
  const step = now => {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = format(target * eased);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---- RENDER ALL ----
function renderAll() {
  renderTraderFilters();
  renderStrategyFilters();
  renderDashboard();
}

function renderDashboard() {
  const entries = getFilteredEntries();
  const stats = computeStats(entries);
  const focus = getFocusMonth(entries);
  renderHero(stats);
  renderWinRing(stats);
  renderSession(stats);
  renderKPIs(stats);
  renderMTDKPIs(entries, focus);
  renderLast30Chart(stats);
  renderWeekdayChart(stats);
  renderCalendar(entries);
  renderMonthlyChart(entries);
  renderDistributionChart(stats);
  renderStratCharts(entries, focus);
  renderDailyStrategyChart(entries);
  renderStrategyTable(entries);
}

// ---- Hero: Net P&L + equity curve + drawdown ----
function renderHero(s) {
  document.getElementById('heroRange').textContent = rangeLabel();
  const valEl = document.getElementById('heroValue');
  valEl.className = 'hero-value ' + (s.total >= 0 ? 'pos' : 'neg');
  if (!s.days.length) valEl.textContent = '₹0';
  else countUp(valEl, s.total, v => fmtSigned(v));

  const first = s.days[0], last = s.latest;
  document.getElementById('heroSub').innerHTML = s.days.length
    ? `<b class="${pnlClass(s.returnPct)}">${fmtPct(s.returnPct)}</b> on ₹${fmt(s.latestFunds)} deployed · ${shortDate(first.date)} → ${shortDate(last.date)}`
    : 'No trades for the selected filters';

  const pf = s.avgLoss !== 0 ? (s.avgWin / Math.abs(s.avgLoss)).toFixed(2) : '∞';
  const stats = [
    { k: 'Sessions', v: s.days.length },
    { k: 'Avg win', v: '+₹' + fmt(s.avgWin), c: 'var(--green)' },
    { k: 'Avg loss', v: s.avgLoss ? '-₹' + fmt(s.avgLoss) : '—', c: 'var(--red)' },
    { k: 'Win/Loss ratio', v: s.days.length ? pf : '—' },
    { k: 'Sharpe (ann.)', v: s.sharpe !== null ? s.sharpe.toFixed(2) : '—' },
  ];
  document.getElementById('heroStats').innerHTML = stats.map(x =>
    `<div class="hero-stat"><div class="k">${x.k}</div><div class="v" style="${x.c ? 'color:' + x.c : ''}">${x.v}</div></div>`
  ).join('');

  const labels = s.days.map(d => shortDate(d.date));
  destroyChart('equity');
  destroyChart('drawdown');
  setEmpty('chartEquity', !s.days.length);
  setEmpty('chartDrawdown', !s.days.length);
  if (!s.days.length) return;

  const up = s.total >= 0;
  const lineColor = up ? C.green : C.red;
  const rgb = up ? '47,207,147' : '224,54,79';

  // keep hover in sync between equity and drawdown
  const syncHover = (src, dstKey) => (evt, active) => {
    const dst = charts[dstKey];
    if (!dst) return;
    const els = active.length ? [{ datasetIndex: 0, index: active[0].index }] : [];
    dst.setActiveElements(els);
    dst.tooltip.setActiveElements(els, els.length ? { x: dst.getDatasetMeta(0).data[els[0].index].x, y: dst.chartArea.top } : { x: 0, y: 0 });
    dst.update('none');
  };

  const tooltipTitle = items => longDate(s.days[items[0].dataIndex].date);

  charts.equity = new Chart(document.getElementById('chartEquity'), {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Equity',
        data: s.cumArr,
        borderColor: lineColor,
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBackgroundColor: lineColor,
        pointHoverBorderColor: '#0a0f1c',
        pointHoverBorderWidth: 2,
        fill: 'origin',
        backgroundColor: ctx => lineGradient(ctx, rgb, 0.28, 0.0),
        cubicInterpolationMode: 'monotone',
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onHover: syncHover('equity', 'drawdown'),
      plugins: {
        legend: { display: false },
        crosshair: { enabled: true },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: tooltipTitle,
            label: c => `Equity   ${fmtSigned(c.raw)}`,
            afterLabel: c => `Day P&L  ${fmtSigned(s.pnls[c.dataIndex])}`,
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0, autoSkipPadding: 16 } },
        y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } }
      }
    }
  });

  charts.drawdown = new Chart(document.getElementById('chartDrawdown'), {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Drawdown',
        data: s.ddArr,
        borderColor: C.red,
        borderWidth: 1.5,
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHoverBackgroundColor: C.red,
        fill: 'origin',
        backgroundColor: ctx => {
          const { ctx: c, chartArea } = ctx.chart;
          if (!chartArea) return 'transparent';
          const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
          g.addColorStop(0, 'rgba(224,54,79,0.05)');
          g.addColorStop(1, 'rgba(224,54,79,0.35)');
          return g;
        },
        cubicInterpolationMode: 'monotone',
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onHover: syncHover('drawdown', 'equity'),
      plugins: {
        legend: { display: false },
        crosshair: { enabled: true },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: tooltipTitle,
            label: c => c.raw < 0 ? `Below peak  -₹${fmt(c.raw)}` : 'At a new high',
          }
        }
      },
      scales: {
        x: { display: false },
        y: { max: 0, grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 3 } }
      }
    }
  });
}

// ---- Win-rate ring (SVG) ----
function renderWinRing(s) {
  const wrap = document.getElementById('winRing');
  const n = s.days.length;
  const r = 52, circ = 2 * Math.PI * r, gap = n ? 3 : 0;
  const wFrac = n ? s.wins.length / n : 0;
  const lFrac = n ? s.losses.length / n : 0;
  const wLen = Math.max(0, wFrac * circ - (wFrac > 0 && lFrac > 0 ? gap : 0));
  const lLen = Math.max(0, lFrac * circ - (wFrac > 0 && lFrac > 0 ? gap : 0));
  const lOffset = -(wFrac * circ);

  wrap.innerHTML = `
    <svg class="ring" viewBox="0 0 140 140" role="img" aria-label="Win rate ${s.winRate.toFixed(1)} percent">
      <defs>
        <filter id="ringGlow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <circle class="ring-track" cx="70" cy="70" r="${r}"/>
      <g transform="rotate(-90 70 70)" filter="url(#ringGlow)">
        <circle class="ring-seg" data-k="w" cx="70" cy="70" r="${r}" stroke="${C.green}" stroke-dasharray="${wLen} ${circ}" />
        <circle class="ring-seg" data-k="l" cx="70" cy="70" r="${r}" stroke="${C.red}" stroke-dasharray="${lLen} ${circ}" stroke-dashoffset="${lOffset}" />
      </g>
      <g class="ring-center">
        <text class="big" x="70" y="72" text-anchor="middle">${n ? s.winRate.toFixed(0) + '%' : '—'}</text>
        <text class="small" x="70" y="92" text-anchor="middle">${s.wins.length}W · ${s.losses.length}L${s.flats ? ' · ' + s.flats + 'F' : ''}</text>
      </g>
    </svg>`;

  wrap.querySelectorAll('.ring-seg').forEach(seg => {
    seg.addEventListener('mousemove', ev => {
      const w = seg.dataset.k === 'w';
      const arr = w ? s.wins : s.losses;
      showTip(`<div class="t">${w ? 'Winning' : 'Losing'} days</div>
        <div class="tot ${w ? 'pnl-pos' : 'pnl-neg'}">${arr.length} days · ${w ? '+' : '-'}₹${fmt(sum(arr))}</div>
        <div class="row"><span class="n">Average</span><span>${w ? '+' : '-'}₹${fmt(arr.length ? sum(arr) / arr.length : 0)}</span></div>`, ev.clientX, ev.clientY);
    });
    seg.addEventListener('mouseleave', hideTip);
  });

  const cur = s.currentStreak;
  const curTxt = !n || !s.currentStreakSign ? '—' : `${cur}${s.currentStreakSign > 0 ? 'W' : 'L'}`;
  const curColor = s.currentStreakSign > 0 ? 'var(--green)' : s.currentStreakSign < 0 ? 'var(--red)' : 'var(--text)';
  document.getElementById('streakRow').innerHTML = `
    <div class="streak"><div class="k">Current</div><div class="v" style="color:${curColor}">${curTxt}</div></div>
    <div class="streak"><div class="k">Best run</div><div class="v pnl-pos">${s.longestW}W</div></div>
    <div class="streak"><div class="k">Worst run</div><div class="v pnl-neg">${s.longestL}L</div></div>`;
}

// ---- Latest session card ----
function renderSession(s) {
  const card = document.getElementById('sessionCard');
  if (!s.latest) {
    card.innerHTML = `<div class="chart-header"><span class="chart-title">Latest Session</span></div><div class="kpi-empty">No sessions yet.</div>`;
    return;
  }
  const d = s.latest;
  const items = [...d.items].sort((a, b) => b.pnl - a.pnl);
  const maxAbs = Math.max(...items.map(i => Math.abs(i.pnl)), 1);
  const ret = d.funds > 0 ? (d.pnl / d.funds) * 100 : 0;
  card.innerHTML = `
    <div class="chart-header"><span class="chart-title">Latest Session</span><span class="chart-badge">${fmtPct(ret)}</span></div>
    <div>
      <div class="session-date">${longDate(d.date)}</div>
      <div class="session-pnl ${pnlClass(d.pnl)}">${fmtSigned(d.pnl)}</div>
    </div>
    <div class="session-list">
      ${items.map(i => `
        <div>
          <div class="session-item">
            <span class="strat-dot" style="background:${getStrategyColor(i.strategy)};color:${getStrategyColor(i.strategy)}"></span>
            <span class="name">${getShortName(i.strategy)}</span>
            <span class="val ${pnlClass(i.pnl)}">${fmtSigned(i.pnl)}</span>
          </div>
          <div class="session-bar"><i style="width:${(Math.abs(i.pnl) / maxAbs * 100).toFixed(1)}%;background:${i.pnl >= 0 ? C.green : C.red}"></i></div>
        </div>`).join('')}
    </div>`;
}

// ---- KPI tiles ----
function kpiHtml(k) {
  return `
    <div class="kpi-card" style="--kpi-color:${k.color}">
      <div class="kpi-badge">${k.badge}</div>
      <div class="kpi-label">${k.label}</div>
      <div class="kpi-value" style="color:${k.color}">${k.value}</div>
      <div class="kpi-sub">${k.sub}</div>
    </div>`;
}

function renderKPIs(s) {
  const pf = s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2);
  const kpis = [
    {
      label: 'Return %', value: fmtPct(s.returnPct),
      sub: `on ₹${fmt(s.latestFunds)} deployed`, color: pnlColor(s.returnPct), badge: '%'
    },
    {
      label: 'Profit Factor', value: s.days.length ? pf : '—',
      sub: `${fmtCompact(s.grossWin)} won / ${fmtCompact(s.grossLoss)} lost`,
      color: s.profitFactor >= 1 ? 'var(--gold)' : 'var(--red)', badge: '⚡'
    },
    {
      label: 'Expectancy / Day', value: s.days.length ? fmtSigned(s.expectancy) : '—',
      sub: 'average P&L per session', color: pnlColor(s.expectancy), badge: 'μ'
    },
    {
      label: 'Max Drawdown', value: s.maxDD < 0 ? '-₹' + fmt(s.maxDD) : '₹0',
      sub: s.maxDDDate ? `trough ${shortDate(s.maxDDDate)} · now ${s.currentDD < 0 ? '-₹' + fmt(s.currentDD) : 'at peak'}` : 'no drawdown',
      color: s.maxDD < 0 ? 'var(--red)' : 'var(--text2)', badge: '⤓'
    },
    {
      label: 'Best Day', value: s.wins.length ? '+₹' + fmt(s.bestDay) : '—',
      sub: s.wins.length ? 'single session high' : 'no winning days', color: s.wins.length ? 'var(--green)' : 'var(--text2)', badge: '★'
    },
    {
      label: 'Worst Day', value: s.worstDay !== null ? '-₹' + fmt(s.worstDay) : '—',
      sub: s.worstDay !== null ? 'single session low' : 'no loss days',
      color: s.worstDay !== null ? 'var(--red)' : 'var(--text2)', badge: '↓'
    }
  ];
  document.getElementById('kpiRow').innerHTML = kpis.map(kpiHtml).join('');
}

// ---- MTD KPIs ----
function renderMTDKPIs(entries, focus) {
  const container = document.getElementById('mtdKpiRow');
  const label = document.getElementById('mtdLabel');
  const mtdEntries = entries.filter(e => e.date.startsWith(focus.prefix));

  label.textContent = focus.isCurrent
    ? `MONTH TO DATE · ${focus.label.toUpperCase()}`
    : `LATEST MONTH · ${focus.label.toUpperCase()} — no trades yet this month`;

  if (!mtdEntries.length) {
    container.innerHTML = `<div class="kpi-empty">No trades this month yet.</div>`;
    return;
  }

  const ms = computeStats(mtdEntries);
  const kpis = [
    {
      label: `${focus.short} Profit`, value: fmtSigned(ms.total),
      sub: `${ms.days.length} sessions · ${ms.wins.length}W / ${ms.losses.length}L`, color: pnlColor(ms.total), badge: '◷'
    },
    {
      label: `${focus.short} Return`, value: fmtPct(ms.returnPct),
      sub: `on ₹${fmt(ms.latestFunds)} deployed`, color: pnlColor(ms.returnPct), badge: '%'
    },
    {
      label: `${focus.short} Best Day`, value: fmtSigned(Math.max(...ms.pnls)),
      sub: 'highest single day', color: 'var(--green)', badge: '★'
    },
    {
      label: `${focus.short} Worst Day`, value: fmtSigned(Math.min(...ms.pnls)),
      sub: 'lowest single day', color: Math.min(...ms.pnls) < 0 ? 'var(--red)' : 'var(--text2)', badge: '↓'
    }
  ];
  container.innerHTML = kpis.map(kpiHtml).join('');
}

// ---- Chart: Last 30 sessions ----
function renderLast30Chart(s) {
  const days = s.days.slice(-30);
  destroyChart('last30');
  setEmpty('chartLast30', !days.length);
  const total = sum(days.map(d => d.pnl));
  const badge = document.getElementById('last30Badge');
  badge.textContent = days.length ? `${fmtSigned(total)} · ${days.filter(d => d.pnl > 0).length}/${days.length} green` : '₹';
  if (!days.length) return;

  charts.last30 = new Chart(document.getElementById('chartLast30'), {
    type: 'bar',
    data: {
      labels: days.map(d => shortDate(d.date)),
      datasets: [{
        label: 'P&L',
        data: days.map(d => d.pnl),
        backgroundColor: days.map(d => d.pnl >= 0 ? C.greenA(0.85) : C.redA(0.85)),
        hoverBackgroundColor: days.map(d => d.pnl >= 0 ? C.green : C.red),
        borderRadius: 4,
        borderSkipped: 'start',
        maxBarThickness: 22,
        categoryPercentage: 0.8,
        barPercentage: 0.9,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: items => longDate(days[items[0].dataIndex].date),
            label: c => fmtSigned(c.raw),
            afterLabel: c => days[c.dataIndex].items.length > 1
              ? days[c.dataIndex].items.map(i => `  ${getShortName(i.strategy)}: ${fmtSigned(i.pnl)}`).join('\n')
              : '',
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 10 } },
        y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } }
      }
    }
  });
}

// ---- Chart: Weekday edge ----
function renderWeekdayChart(s) {
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const buckets = names.map(() => []);
  s.days.forEach(d => {
    const dow = new Date(d.date + 'T00:00:00').getDay();
    if (dow >= 1 && dow <= 5) buckets[dow - 1].push(d.pnl);
  });
  const avgs = buckets.map(b => (b.length ? sum(b) / b.length : 0));

  destroyChart('weekday');
  setEmpty('chartWeekday', !s.days.length);
  if (!s.days.length) return;

  charts.weekday = new Chart(document.getElementById('chartWeekday'), {
    type: 'bar',
    data: {
      labels: names,
      datasets: [{
        label: 'Avg P&L',
        data: avgs,
        backgroundColor: avgs.map(v => v >= 0 ? C.greenA(0.8) : C.redA(0.8)),
        hoverBackgroundColor: avgs.map(v => v >= 0 ? C.green : C.red),
        borderRadius: 4,
        borderSkipped: 'start',
        maxBarThickness: 34,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: items => names[items[0].dataIndex] + 'days',
            label: c => `Avg    ${fmtSigned(c.raw)}`,
            afterLabel: c => {
              const b = buckets[c.dataIndex];
              const w = b.filter(v => v > 0).length;
              return `Total  ${fmtSigned(sum(b))}\nDays   ${b.length} · ${b.length ? Math.round(w / b.length * 100) : 0}% green`;
            }
          }
        }
      },
      scales: {
        x: { grid: { display: false } },
        y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } }
      }
    }
  });
}

// ---- Calendar heatmap (3 months, intensity = size of the day) ----
let calDayMap = {};

function buildOneMonth(year, month, maxAbs) {
  const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const days = ['S','M','T','W','T','F','S'];
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayStr = isoDate(new Date());
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  const monthTotal = sum(Object.values(calDayMap).filter(d => d.date.startsWith(prefix)).map(d => d.pnl));
  const hasTrades = Object.keys(calDayMap).some(k => k.startsWith(prefix));

  let html = `<div class="cal-month-block">`;
  html += `<div class="cal-month-title"><span>${monthNames[month]} ${year}</span>${hasTrades ? `<span class="cal-month-total ${pnlClass(monthTotal)}">${fmtCompact(monthTotal, true)}</span>` : ''}</div>`;
  html += `<div class="cal-mini-grid">`;
  html += days.map(d => `<div class="cal-day-header">${d}</div>`).join('');

  for (let i = 0; i < firstDay; i++) html += `<div class="cal-day empty"></div>`;

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${prefix}-${String(d).padStart(2, '0')}`;
    const dow = new Date(year, month, d).getDay();
    const isWeekend = dow === 0 || dow === 6;
    const day = calDayMap[dateStr];
    const today = dateStr === todayStr ? ' today' : '';

    if (day) {
      const ratio = maxAbs > 0 ? Math.abs(day.pnl) / maxAbs : 0;
      const a = (0.22 + 0.7 * Math.sqrt(ratio)).toFixed(2);
      const bg = day.pnl >= 0 ? C.greenA(a) : C.redA(a);
      html += `<div class="cal-day ${day.pnl >= 0 ? 'profit' : 'loss'}${today}" data-date="${dateStr}" style="background:${bg}">
        <span class="cal-day-num">${d}</span><span class="cal-day-pnl">${fmtCompact(day.pnl, true).replace('₹', '')}</span></div>`;
    } else {
      html += `<div class="cal-day ${isWeekend ? 'weekend' : 'no-trade'}${today}"><span class="cal-day-num">${d}</span></div>`;
    }
  }
  html += `</div></div>`;
  return html;
}

function renderCalendar(entries) {
  calDayMap = {};
  dailySeries(entries).forEach(d => { calDayMap[d.date] = d; });

  const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const months = [-2, -1, 0].map(offset => {
    let m = calMonth + offset, y = calYear;
    while (m < 0) { m += 12; y--; }
    while (m > 11) { m -= 12; y++; }
    return { y, m };
  });

  // intensity scale shared across the visible months
  const visible = Object.values(calDayMap).filter(d => months.some(({ y, m }) => d.date.startsWith(`${y}-${String(m + 1).padStart(2, '0')}`)));
  const maxAbs = Math.max(0, ...visible.map(d => Math.abs(d.pnl)));

  document.getElementById('calMonthLabel').textContent =
    `${monthNames[months[0].m]} – ${monthNames[months[2].m]} ${months[2].y}`;

  const grid = document.getElementById('calendarGrid');
  grid.innerHTML = months.map(({ y, m }) => buildOneMonth(y, m, maxAbs)).join('');
}

const calGrid = document.getElementById('calendarGrid');
calGrid.addEventListener('mousemove', ev => {
  const cell = ev.target.closest('.cal-day[data-date]');
  if (!cell) { hideTip(); return; }
  const d = calDayMap[cell.dataset.date];
  if (!d) return;
  const ret = d.funds > 0 ? (d.pnl / d.funds) * 100 : 0;
  showTip(`<div class="t">${longDate(d.date)}</div>
    <div class="tot ${pnlClass(d.pnl)}">${fmtSigned(d.pnl)} <span style="font-size:11px;color:var(--text2)">${fmtPct(ret)}</span></div>
    ${d.items.map(i => `<div class="row"><span class="n"><i style="background:${getStrategyColor(i.strategy)}"></i>${getShortName(i.strategy)}</span><span class="${pnlClass(i.pnl)}">${fmtSigned(i.pnl)}</span></div>`).join('')}`,
    ev.clientX, ev.clientY);
});
calGrid.addEventListener('mouseleave', hideTip);

document.getElementById('calPrev').addEventListener('click', () => {
  calMonth--;
  if (calMonth < 0) { calMonth = 11; calYear--; }
  renderCalendar(getFilteredEntries());
});

document.getElementById('calNext').addEventListener('click', () => {
  calMonth++;
  if (calMonth > 11) { calMonth = 0; calYear++; }
  renderCalendar(getFilteredEntries());
});

// ---- Chart: Monthly return % — split by strategy ----
function renderMonthlyChart(entries) {
  const activeIds = [...new Set(entries.map(e => e.strategy))];
  const strategies = allData.strategies.filter(s => activeIds.includes(s.id));
  const months = [...new Set(entries.map(e => e.date.substring(0, 7)))].sort();

  destroyChart('monthly');
  setEmpty('chartMonthly', !months.length);
  if (!months.length) return;

  const monthLabels = months.map(m => {
    const [y, mo] = m.split('-');
    return new Date(+y, +mo - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
  });

  const datasets = strategies.map(s => {
    const data = months.map(month => {
      const sEntries = entries.filter(e => e.strategy === s.id && e.date.startsWith(month));
      if (!sEntries.length) return null;
      const pnl = sum(sEntries.map(e => e.pnl));
      const maxFunds = Math.max(...sEntries.map(e => e.investedFunds));
      return maxFunds > 0 ? +((pnl / maxFunds) * 100).toFixed(2) : 0;
    });
    return {
      label: getShortName(s.id),
      data,
      backgroundColor: s.color + 'd9',
      hoverBackgroundColor: s.color,
      borderRadius: 4,
      borderSkipped: 'start',
      maxBarThickness: 26,
      skipNull: true,
      order: 1,
    };
  });

  if (strategies.length > 1) {
    const totalData = months.map(month => {
      const mEntries = entries.filter(e => e.date.startsWith(month));
      if (!mEntries.length) return null;
      const pnl = sum(mEntries.map(e => e.pnl));
      const stratFunds = [...new Set(mEntries.map(e => e.strategy))].reduce((acc, sid) => {
        const se = mEntries.filter(e => e.strategy === sid);
        return acc + Math.max(...se.map(e => e.investedFunds));
      }, 0);
      return stratFunds > 0 ? +((pnl / stratFunds) * 100).toFixed(2) : 0;
    });
    datasets.push({
      label: 'Total',
      data: totalData,
      type: 'line',
      borderColor: C.text,
      backgroundColor: C.text,
      borderWidth: 2,
      pointRadius: 4,
      pointHoverRadius: 6,
      pointBorderColor: '#0a0f1c',
      pointBorderWidth: 2,
      tension: 0.3,
      order: 0,
    });
  }

  charts.monthly = new Chart(document.getElementById('chartMonthly'), {
    type: 'bar',
    data: { labels: monthLabels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: datasets.length > 1, position: 'bottom' },
        tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${c.raw !== null ? fmtPct(c.raw) : '—'}` } }
      },
      scales: {
        x: { grid: { display: false } },
        y: { grid: zeroGrid, ticks: { callback: pctTick, maxTicksLimit: 6 } }
      }
    }
  });
}

// ---- Chart: Daily P&L distribution ----
function niceStep(raw) {
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

function renderDistributionChart(s) {
  destroyChart('dist');
  setEmpty('chartDist', !s.pnls.length);
  if (!s.pnls.length) return;

  // bucket size from the typical day (90th percentile), so one outlier day doesn't flatten the shape
  const absSorted = s.pnls.map(Math.abs).sort((a, b) => a - b);
  const p90 = absSorted[Math.floor((absSorted.length - 1) * 0.9)] || 1;
  const span = Math.max(...s.pnls) - Math.min(0, ...s.pnls);
  let step = niceStep(Math.max(p90 / 4, 1));
  while (span / step > 24) step = niceStep(step * 1.5);
  const lo = Math.floor(Math.min(...s.pnls) / step) * step;
  const hi = Math.ceil(Math.max(...s.pnls) / step) * step;
  const bins = [];
  for (let b = Math.min(lo, 0); b < Math.max(hi, step); b += step) bins.push({ from: b, to: b + step, n: 0 });
  s.pnls.forEach(p => {
    const bin = bins.find(b => p >= b.from && p < b.to) || bins[bins.length - 1];
    bin.n++;
  });

  charts.dist = new Chart(document.getElementById('chartDist'), {
    type: 'bar',
    data: {
      labels: bins.map(b => fmtCompact(b.from)),
      datasets: [{
        label: 'Days',
        data: bins.map(b => b.n),
        backgroundColor: bins.map(b => b.from >= 0 ? C.greenA(0.8) : C.redA(0.8)),
        hoverBackgroundColor: bins.map(b => b.from >= 0 ? C.green : C.red),
        borderRadius: 4,
        borderSkipped: 'start',
        categoryPercentage: 0.92,
        barPercentage: 0.95,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: items => { const b = bins[items[0].dataIndex]; return `${fmtCompact(b.from)} to ${fmtCompact(b.to)}`; },
            label: c => `${c.raw} day${c.raw === 1 ? '' : 's'}`,
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 6 } },
        y: { grid: { color: C.grid }, ticks: { precision: 0, maxTicksLimit: 5 } }
      }
    }
  });
}

// ---- Helper: compute per-strategy stats from an entry set ----
function stratStats(entries) {
  const map = {};
  allData.strategies.forEach(s => {
    map[s.id] = { id: s.id, name: s.name, color: s.color, pnl: 0, maxFunds: 0 };
  });
  entries.forEach(e => {
    if (!map[e.strategy]) return;
    map[e.strategy].pnl += e.pnl;
    map[e.strategy].maxFunds = Math.max(map[e.strategy].maxFunds, e.investedFunds);
  });
  return Object.values(map).filter(s => s.maxFunds > 0);
}

// ---- Charts: Net P&L and Return % by strategy (period vs focus month) ----
function renderStratCharts(entries, focus) {
  const all = stratStats(entries);
  const month = stratStats(entries.filter(e => e.date.startsWith(focus.prefix)));
  const ids = all.sort((a, b) => b.pnl - a.pnl).map(s => s.id);
  const byId = (arr, id) => arr.find(s => s.id === id);
  const labels = ids.map(getShortName);
  const periodName = rangeLabel();
  const monthName = focus.isCurrent ? `MTD (${focus.label})` : focus.label;

  destroyChart('stratProfit');
  destroyChart('stratReturn');
  setEmpty('chartStratProfit', !ids.length);
  setEmpty('chartStratReturn', !ids.length);
  if (!ids.length) return;

  const ret = s => (s && s.maxFunds > 0 ? +((s.pnl / s.maxFunds) * 100).toFixed(2) : null);
  const ds = (label, data, color) => ({
    label, data,
    backgroundColor: color + 'd9',
    hoverBackgroundColor: color,
    borderRadius: 4,
    borderSkipped: 'start',
    maxBarThickness: 16,
    categoryPercentage: 0.7,
    barPercentage: 0.85,
  });

  const opts = (tickCb, labelCb) => ({
    indexAxis: 'y',
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false, axis: 'y' },
    plugins: {
      legend: { position: 'bottom' },
      tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${c.raw === null ? '—' : labelCb(c.raw)}` } }
    },
    scales: {
      x: { grid: zeroGrid, ticks: { callback: tickCb, maxTicksLimit: 6 } },
      y: { grid: { display: false }, ticks: { color: C.text, font: { family: "'Space Grotesk', sans-serif", size: 11 } } }
    }
  });

  charts.stratProfit = new Chart(document.getElementById('chartStratProfit'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        ds(periodName, ids.map(id => byId(all, id).pnl), C.series1),
        ds(monthName, ids.map(id => (byId(month, id) ? byId(month, id).pnl : null)), C.series2),
      ]
    },
    options: opts(rupeeTick, v => fmtSigned(v))
  });

  charts.stratReturn = new Chart(document.getElementById('chartStratReturn'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        ds(periodName, ids.map(id => ret(byId(all, id))), C.series1),
        ds(monthName, ids.map(id => ret(byId(month, id))), C.series2),
      ]
    },
    options: opts(pctTick, v => fmtPct(v))
  });
}

// ---- Chart: Daily P&L by strategy (stacked) ----
function renderDailyStrategyChart(entries) {
  destroyChart('dailyStrategy');
  setEmpty('chartDailyStrategy', !entries.length);
  if (!entries.length) return;

  const dateSet = [...new Set(entries.map(e => e.date))].sort();
  const strategies = allData.strategies.filter(s => entries.some(e => e.strategy === s.id));

  const datasets = strategies.map(s => ({
    label: getShortName(s.id),
    data: dateSet.map(d => {
      const e = entries.find(e => e.date === d && e.strategy === s.id);
      return e ? e.pnl : null;
    }),
    backgroundColor: s.color + 'd0',
    hoverBackgroundColor: s.color,
    borderColor: '#0a0f1c',
    borderWidth: { top: 1, bottom: 1, left: 0, right: 0 },
    borderRadius: 3,
    borderSkipped: false,
    maxBarThickness: 20,
    stack: 'pnl',
  }));

  charts.dailyStrategy = new Chart(document.getElementById('chartDailyStrategy'), {
    type: 'bar',
    data: { labels: dateSet.map(shortDate), datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: strategies.length > 1, position: 'bottom' },
        tooltip: {
          filter: item => item.raw !== null,
          callbacks: {
            title: items => longDate(dateSet[items[0].dataIndex]),
            label: c => ` ${c.dataset.label}: ${fmtSigned(c.raw)}`,
            footer: items => {
              const t = sum(items.map(i => i.raw || 0));
              return items.length > 1 ? `Day total: ${fmtSigned(t)}` : '';
            }
          }
        }
      },
      scales: {
        x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 12 } },
        y: { stacked: true, grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 7 } }
      }
    }
  });
}

// ---- Tiny SVG sparkline of cumulative P&L ----
function sparkline(values, color, w = 110, h = 28) {
  if (values.length < 2) return '<span class="muted">—</span>';
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  const span = max - min || 1;
  const x = i => (i / (values.length - 1)) * (w - 4) + 2;
  const y = v => h - 3 - ((v - min) / span) * (h - 6);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const zeroY = y(0).toFixed(1);
  const lastX = x(values.length - 1).toFixed(1), lastY = y(values[values.length - 1]).toFixed(1);
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">
    <line x1="2" x2="${w - 2}" y1="${zeroY}" y2="${zeroY}" stroke="rgba(160,190,255,0.25)" stroke-width="1"/>
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${lastX}" cy="${lastY}" r="2.4" fill="${color}"/>
  </svg>`;
}

// ---- Strategy Table ----
function renderStrategyTable(entries) {
  const container = document.getElementById('strategyTable');

  const rows = allData.strategies.map(s => {
    const se = entries.filter(e => e.strategy === s.id);
    if (!se.length) return null;
    const st = computeStats(se);
    const maxFunds = Math.max(...se.map(e => e.investedFunds));
    return { s, st, maxFunds, wins: se.filter(e => e.pnl > 0).length, trades: se.length };
  }).filter(Boolean).sort((a, b) => b.st.total - a.st.total);

  if (!rows.length) {
    container.innerHTML = '<div class="kpi-empty" style="padding:20px">No data for selected filters.</div>';
    return;
  }

  container.innerHTML = `
    <table class="strat-table">
      <thead>
        <tr>
          <th>Strategy</th>
          <th>Total P&amp;L</th>
          <th>Return %</th>
          <th>Days</th>
          <th>Win Rate</th>
          <th>Max DD</th>
          <th>Capital</th>
          <th>Equity Trend</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(({ s, st, maxFunds, wins, trades }) => {
          const ret = maxFunds > 0 ? (st.total / maxFunds) * 100 : 0;
          const wr = trades > 0 ? ((wins / trades) * 100).toFixed(1) : 0;
          return `
            <tr>
              <td><div class="strat-name-cell"><span class="strat-dot" style="background:${s.color};color:${s.color}"></span><span title="${s.name}">${getShortName(s.id)}</span></div></td>
              <td class="${pnlClass(st.total)}">${fmtSigned(st.total)}</td>
              <td class="${pnlClass(ret)}">${fmtPct(ret)}</td>
              <td>${trades}</td>
              <td>${wr}%</td>
              <td class="${st.maxDD < 0 ? 'pnl-neg' : ''}">${st.maxDD < 0 ? '-₹' + fmt(st.maxDD) : '—'}</td>
              <td>₹${fmt(maxFunds)}</td>
              <td>${sparkline(st.cumArr, s.color)}</td>
            </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

// ---- Entries Table ----
function renderEntriesTable() {
  const entries = getFilteredEntries();
  const sorted = [...entries].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50);
  const container = document.getElementById('entriesTable');

  if (!sorted.length) {
    container.innerHTML = '<div style="padding:20px;color:var(--text3);font-family:var(--mono)">No entries found.</div>';
    return;
  }

  container.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>Date</th>
          <th>Strategy</th>
          <th>Invested Funds</th>
          <th>P&L</th>
          <th>Return</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        ${sorted.map(e => {
          const ret = e.investedFunds > 0 ? ((e.pnl / e.investedFunds) * 100).toFixed(2) : 0;
          return `
            <tr>
              <td>${e.date}</td>
              <td>
                <span style="display:flex;align-items:center;gap:6px">
                  <span style="width:7px;height:7px;border-radius:50%;background:${getStrategyColor(e.strategy)};display:inline-block"></span>
                  ${getStrategyName(e.strategy)}
                </span>
              </td>
              <td>₹${fmt(e.investedFunds)}</td>
              <td class="${e.pnl >= 0 ? 'pnl-pos' : 'pnl-neg'}">${fmtSigned(e.pnl)}</td>
              <td class="${ret >= 0 ? 'pnl-pos' : 'pnl-neg'}">${fmtPct(ret)}</td>
              <td>
                <button class="del-btn" onclick="deleteEntry('${e.date}','${e.strategy}')">✕</button>
              </td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

async function deleteEntry(date, strategy) {
  if (!await confirmModal(`Delete entry for <b>${getStrategyName(strategy)}</b> on ${date}?`)) return;
  if (!await secretKeyModal()) return;
  const data = await getData();
  data.entries = data.entries.filter(e => !(e.date === date && e.strategy === strategy));
  await saveData(data);
  await loadData();
  renderEntriesTable();
}

async function deleteAllEntries() {
  const count = allData.entries.length;
  if (!count) { toast('No entries to delete', 'err'); return; }
  if (!await confirmModal(
    `Delete <b>all ${count} entries</b> across every strategy?<br><br>` +
    `Your strategies are kept. A backup file (JSON) of everything downloads first.`
  )) return;
  if (!await secretKeyModal()) return;

  const data = await getData();
  if (!lastFetchOk) { toast('Could not reach the cloud store — nothing deleted', 'err'); return; }
  const deleted = data.entries.length;
  downloadBackup(data);
  data.entries = [];
  if (!await saveData(data)) { toast('Delete failed — nothing changed', 'err'); return; }
  toast(`Deleted ${deleted} entries · backup downloaded`);
  await loadData();
  renderEntriesTable();
}
document.getElementById('deleteAllEntries').addEventListener('click', deleteAllEntries);

// ---- Log Entry Form ----
function populateStrategyDropdown() {
  const sel = document.getElementById('entryStrategy');
  sel.innerHTML = '<option value="">Select strategy</option>' +
    allData.strategies.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
}

// Phone number pads have no minus key, so the sign is a Profit / Loss toggle.
let entrySign = 1;
function setEntrySign(sign) {
  entrySign = sign;
  document.querySelectorAll('.sign-btn').forEach(b => {
    const on = +b.dataset.sign === sign;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on);
  });
}
document.querySelectorAll('.sign-btn').forEach(b => b.addEventListener('click', () => setEntrySign(+b.dataset.sign)));

// Accepts "1,500", "₹1500", "-800" (a typed minus also flips the toggle to Loss)
function readAmount(raw) {
  const s = String(raw).replace(/[,₹\s]/g, '').replace(/[−–]/g, '-');
  if (s === '' || s === '-') return NaN;
  return Number(s);
}
document.getElementById('entryPnl').addEventListener('input', e => {
  if (/^\s*[-−–]/.test(e.target.value)) {
    setEntrySign(-1);
    e.target.value = e.target.value.replace(/^\s*[-−–]\s*/, '');
  }
});

// Pre-fill capital with the strategy's most recent value
document.getElementById('entryStrategy').addEventListener('change', e => {
  const funds = document.getElementById('entryFunds');
  if (funds.value.trim()) return;
  const prev = allData.entries.filter(x => x.strategy === e.target.value && x.investedFunds > 0)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (prev) funds.value = prev.investedFunds;
});

document.getElementById('saveEntry').addEventListener('click', async () => {
  const date = document.getElementById('entryDate').value;
  const strategy = document.getElementById('entryStrategy').value;
  const investedFunds = readAmount(document.getElementById('entryFunds').value);
  const pnlAbs = readAmount(document.getElementById('entryPnl').value);
  const msg = document.getElementById('entryMsg');

  if (!date || !strategy || !isFinite(investedFunds) || !isFinite(pnlAbs)) {
    msg.textContent = '✗ All fields required (numbers only)';
    msg.className = 'form-msg err';
    return;
  }
  const pnl = Math.abs(pnlAbs) * (pnlAbs < 0 ? -1 : entrySign);

  const data = await getData();
  if (!lastFetchOk) {
    msg.textContent = '✗ Could not reach the cloud store — try again';
    msg.className = 'form-msg err';
    return;
  }
  const existingIdx = data.entries.findIndex(e => e.date === date && e.strategy === strategy);
  const entry = { date, strategy, investedFunds, pnl };
  if (existingIdx >= 0) {
    data.entries[existingIdx] = entry;
  } else {
    data.entries.push(entry);
  }
  data.entries.sort((a, b) => a.date.localeCompare(b.date));
  if (!await saveData(data)) {
    msg.textContent = '✗ Save failed — try again';
    msg.className = 'form-msg err';
    return;
  }

  msg.textContent = '✓ Entry saved!';
  msg.className = 'form-msg ok';
  document.getElementById('entryDate').value = '';
  document.getElementById('entryPnl').value = '';
  setEntrySign(1);
  await loadData();
  renderEntriesTable();
  setTimeout(() => msg.textContent = '', 3000);
});

// ---- Strategies Page ----
// ---- Strategy color picker: suggestions not used by other strategies + full picker ----
// Pure green/red are left out: they mean profit/loss everywhere on the dashboard.
const STRATEGY_PALETTE = [
  '#2db6fb', '#cb3af2', '#fbc42d', '#ff7a45', '#8b6cf0', '#3ee8ff',
  '#f06595', '#60a5fa', '#e879f9', '#fde68a', '#c4b5fd', '#94a3b8',
  '#d4a373', '#f9a8d4',
];

function colorDist(a, b) {
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

// Palette colors not already taken (or too close to one taken) by another strategy
function unusedColors(excludeId) {
  const used = allData.strategies
    .filter(s => s.id !== excludeId)
    .map(s => String(s.color || '').toLowerCase())
    .filter(c => /^#[0-9a-f]{6}$/.test(c));
  return STRATEGY_PALETTE.filter(c => used.every(u => colorDist(c, u) > 70));
}

// wrap: .color-pick element containing a .swatch-more with the native <input type="color">
function mountColorPicker(wrap, input, excludeId, onChange) {
  const render = () => {
    const current = input.value.toLowerCase();
    const options = unusedColors(excludeId);
    const more = wrap.querySelector('.swatch-more');
    wrap.querySelectorAll('.swatch-opt').forEach(n => n.remove());
    options.forEach(c => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch-opt' + (c === current ? ' selected' : '');
      b.style.setProperty('--sw', c);
      b.title = c;
      b.setAttribute('aria-label', `Use color ${c}`);
      b.addEventListener('click', () => { input.value = c; render(); onChange && onChange(c, false); });
      wrap.insertBefore(b, more);
    });
    const custom = !options.includes(current);
    more.classList.toggle('selected', custom);
    more.style.setProperty('--sw', custom ? current : 'transparent');
    more.title = custom ? `Custom color ${current} — tap to change` : 'Pick any color';
  };
  input.addEventListener('input', () => { render(); onChange && onChange(input.value, true); });
  render();
  return render;
}

let addColorCustom = false;
let addColorRender = null;
function refreshAddColorPicker() {
  const input = document.getElementById('stratColor');
  if (!addColorRender) {
    addColorRender = mountColorPicker(document.getElementById('stratColorPick'), input, null,
      (c, fromPicker) => { addColorCustom = fromPicker; });
  }
  // keep the user's pick unless another strategy has since taken it
  const options = unusedColors(null);
  if (!addColorCustom && !options.includes(input.value.toLowerCase()) && options.length) input.value = options[0];
  addColorRender();
}

function renderStrategiesPage() {
  populateStrategyDropdown();
  refreshAddColorPicker();
  const list = document.getElementById('strategiesList');

  if (!allData.strategies.length) {
    list.innerHTML = '<div style="padding:20px;color:var(--text3);font-family:var(--mono)">No strategies yet.</div>';
    return;
  }

  const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  list.innerHTML = allData.strategies.map(s => {
    const trades = allData.entries.filter(e => e.strategy === s.id).length;
    const pnl = allData.entries.filter(e => e.strategy === s.id).reduce((a, e) => a + e.pnl, 0);
    if (editingStrategy === s.id) {
      return `
      <div class="strategy-row editing" data-id="${escHtml(s.id)}">
        <div class="strat-color-swatch strat-edit-preview" style="background:${escHtml(s.color)}"></div>
        <div class="strat-info">
          <input type="text" class="form-input strat-edit-name" value="${escHtml(s.name)}" maxlength="60" aria-label="Strategy name" />
          <div class="color-pick small strat-edit-pick">
            <span class="swatch-more">
              <span>+ More</span>
              <input type="color" class="strat-edit-color" value="${escHtml(s.color)}" aria-label="Pick any color" />
            </span>
          </div>
          <div class="strat-row-id">${trades} trades stay linked · Enter to save, Esc to cancel</div>
          <div class="strat-edit-msg"></div>
        </div>
        <div class="strat-actions">
          <button class="edit-btn save" data-act="save">Save</button>
          <button class="del-btn" data-act="cancel">Cancel</button>
        </div>
      </div>`;
    }
    return `
      <div class="strategy-row" data-id="${escHtml(s.id)}">
        <div class="strat-color-swatch" style="background:${escHtml(s.color)}"></div>
        <div class="strat-info">
          <div class="strat-row-name">${escHtml(s.name)}</div>
          <div class="strat-row-id">id: ${escHtml(s.id)} · ${trades} trades · ${fmtSigned(pnl)}</div>
        </div>
        <div class="strat-actions">
          <button class="edit-btn" data-act="edit">Edit</button>
          <button class="del-btn" onclick="deleteStrategy('${s.id}')">Delete</button>
        </div>
      </div>`;
  }).join('');

  list.querySelectorAll('[data-act]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.closest('.strategy-row').dataset.id;
    if (btn.dataset.act === 'edit') { editingStrategy = id; renderStrategiesPage(); }
    if (btn.dataset.act === 'cancel') { editingStrategy = null; renderStrategiesPage(); }
    if (btn.dataset.act === 'save') saveStrategyEdit(id);
  }));
  const editPick = list.querySelector('.strat-edit-pick');
  if (editPick) {
    const preview = list.querySelector('.strat-edit-preview');
    mountColorPicker(editPick, editPick.querySelector('.strat-edit-color'), editingStrategy,
      c => { preview.style.background = c; });
  }
  const nameInput = list.querySelector('.strat-edit-name');
  if (nameInput) {
    nameInput.focus();
    nameInput.select();
    nameInput.addEventListener('input', () => { list.querySelector('.strat-edit-msg').textContent = ''; });
    nameInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') saveStrategyEdit(editingStrategy);
      if (e.key === 'Escape') { editingStrategy = null; renderStrategiesPage(); }
    });
  }
}

// Rename / recolor a strategy. The id never changes, so its entries stay attached.
let editingStrategy = null;
async function saveStrategyEdit(id) {
  const row = document.querySelector(`.strategy-row.editing`);
  if (!row) return;
  const name = row.querySelector('.strat-edit-name').value.trim().replace(/\s+/g, ' ');
  const color = row.querySelector('.strat-edit-color').value;
  const msg = row.querySelector('.strat-edit-msg');
  const fail = t => { msg.textContent = '✗ ' + t; };

  if (!name) return fail('Name required');
  if (allData.strategies.some(s => s.id !== id && s.name.toLowerCase() === name.toLowerCase())) {
    return fail('Another strategy already has this name');
  }
  const current = allData.strategies.find(s => s.id === id);
  if (current && current.name === name && current.color === color) {
    editingStrategy = null; renderStrategiesPage(); return;
  }

  row.querySelectorAll('button').forEach(b => b.disabled = true);
  const data = await getData();
  if (!lastFetchOk) { row.querySelectorAll('button').forEach(b => b.disabled = false); return fail('Could not reach the cloud store — try again'); }
  const target = data.strategies.find(s => s.id === id);
  if (!target) { row.querySelectorAll('button').forEach(b => b.disabled = false); return fail('Strategy no longer exists'); }
  const oldName = target.name;
  target.name = name;
  target.color = color;
  if (!await saveData(data)) { row.querySelectorAll('button').forEach(b => b.disabled = false); return fail('Save failed — try again'); }

  editingStrategy = null;
  await loadData();
  renderStrategiesPage();
  toast(oldName === name ? `Updated ${name}` : `Renamed “${oldName}” to “${name}”`);
}

async function deleteStrategy(id) {
  if (!await confirmModal(`Delete strategy "<b>${getStrategyName(id)}</b>" and all its entries?`)) return;
  if (!await secretKeyModal()) return;
  const data = await getData();
  data.strategies = data.strategies.filter(s => s.id !== id);
  data.entries = data.entries.filter(e => e.strategy !== id);
  await saveData(data);
  await loadData();
  renderStrategiesPage();
}

document.getElementById('saveStrategy').addEventListener('click', async () => {
  const name = document.getElementById('stratName').value.trim();
  const color = document.getElementById('stratColor').value;
  const msg = document.getElementById('stratMsg');

  if (!name) {
    msg.textContent = '✗ Name required';
    msg.className = 'form-msg err';
    return;
  }

  const data = await getData();
  const id = name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
  if (data.strategies.find(s => s.id === id)) {
    msg.textContent = '✗ Strategy already exists';
    msg.className = 'form-msg err';
    return;
  }
  data.strategies.push({ id, name, color });
  await saveData(data);

  addColorCustom = false;
  msg.textContent = '✓ Strategy added!';
  msg.className = 'form-msg ok';
  document.getElementById('stratName').value = '';
  await loadData();
  renderStrategiesPage();
  setTimeout(() => msg.textContent = '', 3000);
});

// ---- Confirm modal ----
function confirmModal(message) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
      <div class="confirm-box">
        <div class="confirm-msg">${message}</div>
        <div class="confirm-actions">
          <button class="confirm-cancel">Cancel</button>
          <button class="confirm-ok">Delete</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const cleanup = (result) => { overlay.remove(); resolve(result); };
    overlay.querySelector('.confirm-ok').addEventListener('click', () => cleanup(true));
    overlay.querySelector('.confirm-cancel').addEventListener('click', () => cleanup(false));
    overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(false); });
  });
}

// ---- Secret key modal ----
const DELETE_SECRET = '7357567373';

function secretKeyModal() {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `
      <div class="confirm-box">
        <div class="confirm-msg">Enter secret key to confirm deletion:</div>
        <input class="secret-input" type="password" placeholder="Secret key" autocomplete="off" />
        <div class="secret-error" style="display:none;color:var(--red);font-family:var(--mono);font-size:12px;margin-top:6px">Incorrect key</div>
        <div class="confirm-actions" style="margin-top:16px">
          <button class="confirm-cancel">Cancel</button>
          <button class="confirm-ok">Confirm</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('.secret-input');
    const errEl = overlay.querySelector('.secret-error');
    input.focus();

    const cleanup = (result) => { overlay.remove(); resolve(result); };

    overlay.querySelector('.confirm-ok').addEventListener('click', () => {
      if (input.value === DELETE_SECRET) {
        cleanup(true);
      } else {
        errEl.style.display = 'block';
        input.value = '';
        input.focus();
      }
    });
    overlay.querySelector('.confirm-cancel').addEventListener('click', () => cleanup(false));
    overlay.addEventListener('click', e => { if (e.target === overlay) cleanup(false); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') overlay.querySelector('.confirm-ok').click();
      if (e.key === 'Escape') cleanup(false);
    });
  });
}

// ---- Toast notification ----
function toast(msg, type = 'ok', duration = 3000) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ---- Backup download (used before Delete all) ----
function downloadBackup(data) {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const date = new Date().toISOString().split('T')[0];
  a.href = url;
  a.download = `trades-backup-${date}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- Migrate localStorage → JSONBin (runs once, then removes the local key) ----
async function migrateLocalStorage() {
  const raw = localStorage.getItem('tradedesk_data');
  if (!raw) return;
  try {
    const local = JSON.parse(raw);
    if (!local.entries?.length && !local.strategies?.length) return;
    const remote = await getData();
    if (remote.entries.length === 0 && remote.strategies.length === 0) {
      await saveData(local);
      toast('Migrated local data to cloud ✓');
    }
    localStorage.removeItem('tradedesk_data');
  } catch {}
}

// ---- Init ----
async function init() {
  const now = new Date();
  calYear = now.getFullYear();
  calMonth = now.getMonth();
  await migrateLocalStorage();
  await loadData();
}
init();
