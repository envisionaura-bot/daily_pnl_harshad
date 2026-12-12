/* =====================================================
   TradeDesk — Trade file import (Algotest CSV, Paytm Money F&O P&L)
   Turns broker / platform exports into one entry per day per strategy.
   Relies on globals from app.js: allData, getData, saveData, loadData,
   lastFetchOk, toast, fmt, fmtSigned, renderEntriesTable.
   ===================================================== */
(() => {
  const SHEETJS_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
  const MAP_KEY = 'tradedesk_import_map';
  const NEW_COLORS = ['#2db6fb', '#cb3af2', '#fbc42d', '#2fcf93', '#ff7a45', '#8b6cf0', '#3ee8ff', '#f06595'];
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const round2 = n => Math.round(n * 100) / 100;
  const pad = n => String(n).padStart(2, '0');

  function num(v) {
    if (typeof v === 'number') return v;
    const s = String(v ?? '').replace(/[,₹\s]/g, '').replace(/^\((.*)\)$/, '-$1');
    if (s === '' || /nan/i.test(s)) return NaN;
    return Number(s);
  }

  // Accepts 2026-12-11[ ...], 11-Dec-2026, 11/12/2026 (day first), Date, Excel serial
  function toISO(v) {
    if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      const d = new Date(Math.round((v - 25569) * 86400000));
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }
    const s = String(v ?? '').trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
    m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{2,4})/);
    if (m && MONTHS[m[2].toLowerCase()]) {
      const y = m[3].length === 2 ? '20' + m[3] : m[3];
      return `${y}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
    }
    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
    return null;
  }

  // ---- File reading ----
  function parseCSV(text) {
    text = text.replace(/^﻿/, '');
    const rows = []; let row = []; let field = ''; let q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(c => String(c).trim() !== ''));
  }

  let sheetJsPromise = null;
  function loadSheetJS() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (!sheetJsPromise) {
      sheetJsPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = SHEETJS_URL;
        s.onload = () => resolve(window.XLSX);
        s.onerror = () => { sheetJsPromise = null; reject(new Error('Could not load the Excel reader — check your internet connection.')); };
        document.head.appendChild(s);
      });
    }
    return sheetJsPromise;
  }

  async function readTables(file) {
    const isCsv = /\.csv$/i.test(file.name) || file.type === 'text/csv';
    if (isCsv) return [{ name: file.name, rows: parseCSV(await file.text()) }];
    const XLSX = await loadSheetJS();
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
    return wb.SheetNames.map(name => ({
      name,
      rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }),
    }));
  }

  function findHeader(rows, required) {
    for (let i = 0; i < Math.min(rows.length, 60); i++) {
      const map = {};
      rows[i].forEach((c, j) => { const k = norm(c); if (k && !(k in map)) map[k] = j; });
      if (required.every(k => k in map)) return { row: i, map };
    }
    return null;
  }

  // ---- Algotest "Historical Trades" ----
  const ALGO_COLS = ['strategyname', 'date', 'buysell', 'tradeprice', 'qty', 'entryexit'];

  function parseAlgotest(rows, h) {
    const ix = h.map;
    const runs = new Map();
    for (const r of rows.slice(h.row + 1)) {
      const strat = String(r[ix.strategyname] ?? '').trim();
      const runDay = toISO(r[ix.date]);
      if (!strat || !runDay) continue;
      const sym = ix.symbol != null ? String(r[ix.symbol] ?? '').trim() : '';
      const key = `${strat}|${runDay}|${sym}`;
      if (!runs.has(key)) runs.set(key, { strat, runDay, sym, legs: [] });
      runs.get(key).legs.push({
        side: String(r[ix.buysell] ?? '').trim().toLowerCase(),
        price: num(r[ix.tradeprice]),
        qty: num(r[ix.qty]),
        isExit: /exit/i.test(String(r[ix.entryexit] ?? '')),
        time: ix.exchangetime != null ? String(r[ix.exchangetime] ?? '') : '',
      });
    }

    const trades = []; let notTriggered = 0; let open = 0;
    for (const run of runs.values()) {
      const legs = run.legs.filter(l => isFinite(l.price) && l.price > 0 && isFinite(l.qty) && l.qty > 0);
      if (!legs.length) { notTriggered++; continue; }
      const buys = legs.filter(l => l.side.startsWith('b'));
      const sells = legs.filter(l => l.side.startsWith('s'));
      const buyQ = buys.reduce((a, l) => a + l.qty, 0);
      const sellQ = sells.reduce((a, l) => a + l.qty, 0);
      if (!buyQ || buyQ !== sellQ) { open++; continue; }
      const buyVal = buys.reduce((a, l) => a + l.price * l.qty, 0);
      const sellVal = sells.reduce((a, l) => a + l.price * l.qty, 0);
      // P&L lands on the day the position was closed
      const exitDays = legs.filter(l => l.isExit).map(l => toISO(l.time)).filter(Boolean).sort();
      trades.push({
        date: exitDays.pop() || run.runDay,
        group: run.strat,
        label: run.sym,
        pnl: round2(sellVal - buyVal),
        value: Math.max(buyVal, sellVal),
      });
    }
    return {
      source: 'Algotest',
      trades,
      notes: [
        notTriggered ? `${notTriggered} day${notTriggered > 1 ? 's' : ''} with no fill (not triggered) ignored` : null,
        open ? `${open} open / unmatched position${open > 1 ? 's' : ''} ignored` : null,
        'Algotest P&L is gross — brokerage and charges are not included',
      ].filter(Boolean),
    };
  }

  // ---- Paytm Money "F&O P&L" (Realized F&O P&L Detail sheet) ----
  const PAYTM_COLS = ['scripname', 'selldate', 'realizedpl'];

  function underlying(scrip) {
    const parts = String(scrip).split('-').map(p => p.trim()).filter(Boolean);
    if (parts.length > 1 && /^(opt|fut)/i.test(parts[0])) return parts[1].toUpperCase();
    return (parts[0] || 'OTHER').toUpperCase();
  }

  function parsePaytm(rows, h) {
    const ix = h.map;
    const trades = [];
    for (const r of rows.slice(h.row + 1)) {
      const scrip = String(r[ix.scripname] ?? '').trim();
      if (!scrip) continue;
      if (/^total/i.test(scrip)) break;
      const date = toISO(r[ix.selldate]);
      const pnl = num(r[ix.realizedpl]);
      if (!date || !isFinite(pnl)) continue;
      const value = ix.buyvalue != null ? num(r[ix.buyvalue]) : NaN;
      trades.push({ date, group: underlying(scrip), label: scrip, pnl: round2(pnl), value: isFinite(value) ? value : 0 });
    }
    return { source: 'Paytm Money', trades, notes: ['Paytm Money realized P&L is net of charges'] };
  }

  function detect(tables) {
    for (const t of tables) {
      const h = findHeader(t.rows, PAYTM_COLS);
      if (h) return parsePaytm(t.rows, h);
    }
    for (const t of tables) {
      const h = findHeader(t.rows, ALGO_COLS);
      if (h) return parseAlgotest(t.rows, h);
    }
    return null;
  }

  // ---- Strategy helpers ----
  function latestFunds(strategyId) {
    const es = allData.entries.filter(e => e.strategy === strategyId && e.investedFunds > 0);
    if (!es.length) return '';
    return es.reduce((a, b) => (b.date > a.date ? b : a)).investedFunds;
  }
  const loadMap = () => { try { return JSON.parse(localStorage.getItem(MAP_KEY)) || {}; } catch { return {}; } };
  const strategyIdFor = name => name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '') || 'strategy';

  // ---- Preview & mapping modal ----
  function openPreview(result, fileName) {
    const remembered = loadMap();
    const groups = [...new Set(result.trades.map(t => t.group))].map(name => {
      const ts = result.trades.filter(t => t.group === name);
      let target = remembered[`${result.source}::${name}`] || '';
      if (target && !allData.strategies.some(s => s.id === target)) target = '';
      if (!target) {
        const byName = allData.strategies.find(s => norm(s.name) === norm(name));
        if (byName) target = byName.id;
      }
      return {
        name, target, capital: target ? latestFunds(target) : '', capitalEdited: false,
        count: ts.length, pnl: round2(ts.reduce((a, t) => a + t.pnl, 0)),
      };
    });
    let mode = 'skip';

    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay import-overlay';
    overlay.innerHTML = `
      <div class="import-box" role="dialog" aria-modal="true" aria-label="Import preview">
        <div class="import-head">
          <div>
            <div class="import-kicker">${esc(result.source)} · ${esc(fileName)}</div>
            <h3 class="import-title">Review import</h3>
          </div>
          <button class="import-x" aria-label="Close">✕</button>
        </div>
        <div class="import-body">
          <div class="import-stats" id="impStats"></div>
          <div class="import-notes">${result.notes.map(n => `<div>• ${esc(n)}</div>`).join('')}</div>

          <div class="import-step">1 · Match each ${result.source === 'Paytm Money' ? 'instrument' : 'Algotest strategy'} to a TradeDesk strategy</div>
          <div class="map-list" id="impMap"></div>

          <div class="import-step">2 · Days already logged for that strategy</div>
          <div class="mode-toggle" role="radiogroup">
            <label><input type="radio" name="impMode" value="skip" checked /> Keep my existing entry</label>
            <label><input type="radio" name="impMode" value="replace" /> Replace with file value</label>
          </div>

          <div class="import-step">3 · Preview <span id="impCount"></span></div>
          <div class="data-table-wrap import-preview" id="impPreview"></div>
        </div>
        <div class="import-foot">
          <div class="import-foot-msg" id="impFootMsg"></div>
          <button class="confirm-cancel" id="impCancel">Cancel</button>
          <button class="btn-primary" id="impGo">Import</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add('modal-open');
    const $ = sel => overlay.querySelector(sel);

    const close = () => { overlay.remove(); document.body.classList.remove('modal-open'); };
    $('.import-x').addEventListener('click', close);
    $('#impCancel').addEventListener('click', close);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

    function buildRows() {
      const agg = new Map();
      for (const t of result.trades) {
        const g = groups.find(x => x.name === t.group);
        if (!g.target || g.target === '__skip') continue;
        const sid = g.target === '__new' ? `__new:${g.name}` : g.target;
        const key = `${t.date}|${sid}`;
        if (!agg.has(key)) agg.set(key, { date: t.date, sid, group: g, pnl: 0, trades: 0, funds: +g.capital || 0 });
        const a = agg.get(key);
        a.pnl = round2(a.pnl + t.pnl); a.trades++;
        a.funds = Math.max(a.funds, +g.capital || 0);
      }
      return [...agg.values()].sort((a, b) => b.date.localeCompare(a.date)).map(r => {
        const existing = r.sid.startsWith('__new:') ? null
          : allData.entries.find(e => e.date === r.date && e.strategy === r.sid);
        return { ...r, existing };
      });
    }

    function stratLabel(r) {
      if (r.sid.startsWith('__new:')) return { name: r.group.name + ' (new)', color: 'var(--accent)' };
      const s = allData.strategies.find(x => x.id === r.sid);
      const name = s ? (typeof getShortName === 'function' ? getShortName(s.id) : s.name) : r.sid;
      return { name, color: s ? s.color : 'var(--text3)' };
    }

    function renderMap() {
      const opts = g => `
        <option value="" ${!g.target ? 'selected' : ''} disabled>Choose strategy…</option>
        ${allData.strategies.map(s => `<option value="${esc(s.id)}" ${g.target === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        <option value="__new" ${g.target === '__new' ? 'selected' : ''}>+ New strategy “${esc(g.name)}”</option>
        <option value="__skip" ${g.target === '__skip' ? 'selected' : ''}>Skip — don't import</option>`;
      $('#impMap').innerHTML = groups.map((g, i) => `
        <div class="map-row ${g.target === '__skip' ? 'is-skip' : ''}">
          <div class="map-src">
            <div class="map-name">${esc(g.name)}</div>
            <div class="map-meta">${g.count} trade${g.count > 1 ? 's' : ''} · <span class="${g.pnl >= 0 ? 'pnl-pos' : 'pnl-neg'}">${fmtSigned(g.pnl)}</span></div>
          </div>
          <span class="map-arrow">→</span>
          <select class="form-input map-target" data-i="${i}" aria-label="Strategy for ${esc(g.name)}">${opts(g)}</select>
          <label class="map-cap">
            <span>Capital ₹</span>
            <input class="form-input map-capital" data-i="${i}" type="text" inputmode="numeric" autocomplete="off"
              value="${g.capital === '' ? '' : esc(g.capital)}" placeholder="e.g. 200000" ${g.target === '__skip' ? 'disabled' : ''} />
          </label>
        </div>`).join('');
      overlay.querySelectorAll('.map-target').forEach(sel => sel.addEventListener('change', () => {
        const g = groups[+sel.dataset.i];
        g.target = sel.value;
        if (!g.capitalEdited && g.target && !g.target.startsWith('__')) g.capital = latestFunds(g.target);
        renderMap(); renderPreview();
      }));
      overlay.querySelectorAll('.map-capital').forEach(inp => inp.addEventListener('input', () => {
        const g = groups[+inp.dataset.i];
        g.capital = inp.value.replace(/[^\d.]/g, '');
        g.capitalEdited = true;
        renderPreview();
      }));
    }

    function renderPreview() {
      const rows = buildRows();
      const dates = result.trades.map(t => t.date).sort();
      const total = round2(result.trades.reduce((a, t) => a + t.pnl, 0));
      $('#impStats').innerHTML = `
        <div class="imp-stat"><span>Trades</span><b>${result.trades.length}</b></div>
        <div class="imp-stat"><span>Range</span><b>${dates.length ? `${dates[0]} → ${dates[dates.length - 1]}` : '—'}</b></div>
        <div class="imp-stat"><span>Net P&amp;L</span><b class="${total >= 0 ? 'pnl-pos' : 'pnl-neg'}">${fmtSigned(total)}</b></div>`;

      const unassigned = groups.filter(g => !g.target).length;
      const missingCap = groups.filter(g => g.target && g.target !== '__skip' && !(+g.capital > 0)).length;
      const fresh = rows.filter(r => !r.existing).length;
      const dup = rows.length - fresh;
      const same = rows.filter(r => r.existing && Math.abs(r.existing.pnl - r.pnl) < 1).length;
      const willWrite = fresh + (mode === 'replace' ? dup - same : 0);

      $('#impCount').textContent = rows.length ? `· ${rows.length} daily entr${rows.length === 1 ? 'y' : 'ies'}` : '';
      $('#impPreview').innerHTML = rows.length ? `
        <table class="data-table">
          <thead><tr><th>Date</th><th>Strategy</th><th>Trades</th><th>P&amp;L</th><th>Status</th></tr></thead>
          <tbody>${rows.map(r => {
            const s = stratLabel(r);
            let status = '<span class="imp-badge new">New</span>';
            if (r.existing) {
              const isSame = Math.abs(r.existing.pnl - r.pnl) < 1;
              status = isSame
                ? '<span class="imp-badge same">Already logged</span>'
                : `<span class="imp-badge dup">${mode === 'replace' ? 'Replace' : 'Keep'} ${fmtSigned(r.existing.pnl)}</span>`;
            }
            return `<tr>
              <td>${r.date}</td>
              <td><span class="imp-strat"><i style="background:${esc(s.color)}"></i>${esc(s.name)}</span></td>
              <td>${r.trades}</td>
              <td class="${r.pnl >= 0 ? 'pnl-pos' : 'pnl-neg'}">${fmtSigned(r.pnl)}</td>
              <td>${status}</td></tr>`;
          }).join('')}</tbody>
        </table>` : '<div class="imp-empty">Choose a strategy above to see the entries that will be created.</div>';

      const msg = unassigned ? `Match ${unassigned} more item${unassigned > 1 ? 's' : ''} (or choose Skip)`
        : missingCap ? 'Enter capital for each strategy you import'
        : `${fresh} new${dup ? ` · ${dup} already logged${mode === 'replace' ? ` (${dup - same} will be replaced)` : ' (kept)'}` : ''}`;
      $('#impFootMsg').textContent = msg;
      const go = $('#impGo');
      go.disabled = !!unassigned || !!missingCap || willWrite === 0;
      go.textContent = unassigned || missingCap ? 'Import'
        : willWrite ? `Import ${willWrite} entr${willWrite === 1 ? 'y' : 'ies'}` : 'Nothing new to import';
    }

    overlay.querySelectorAll('input[name="impMode"]').forEach(r => r.addEventListener('change', () => { mode = r.value; renderPreview(); }));

    $('#impGo').addEventListener('click', async () => {
      const go = $('#impGo');
      go.disabled = true; go.textContent = 'Saving…';
      try {
        const data = await getData();
        if (!lastFetchOk) throw new Error('Could not reach the cloud store — nothing was saved.');

        // create any new strategies first
        const used = new Set(data.strategies.map(s => s.color));
        for (const g of groups.filter(x => x.target === '__new')) {
          let id = strategyIdFor(g.name); let n = 2;
          while (data.strategies.some(s => s.id === id)) id = `${strategyIdFor(g.name)}_${n++}`;
          const suggested = typeof unusedColors === 'function' ? unusedColors().find(c => !used.has(c)) : null;
          const color = suggested || NEW_COLORS.find(c => !used.has(c)) || NEW_COLORS[data.strategies.length % NEW_COLORS.length];
          used.add(color);
          data.strategies.push({ id, name: g.name, color });
          g.target = id;
        }

        let added = 0, replaced = 0;
        for (const r of buildRows()) {
          const entry = { date: r.date, strategy: r.sid, investedFunds: r.funds, pnl: r.pnl };
          const idx = data.entries.findIndex(e => e.date === r.date && e.strategy === r.sid);
          if (idx < 0) { data.entries.push(entry); added++; }
          else if (mode === 'replace' && Math.abs(data.entries[idx].pnl - r.pnl) >= 1) { data.entries[idx] = entry; replaced++; }
        }
        data.entries.sort((a, b) => a.date.localeCompare(b.date));
        const ok = await saveData(data);
        if (ok === false) throw new Error('Saving to the cloud failed — nothing was changed.');

        const map = loadMap();
        groups.forEach(g => { if (g.target && g.target !== '__new') map[`${result.source}::${g.name}`] = g.target; });
        localStorage.setItem(MAP_KEY, JSON.stringify(map));

        close();
        toast(`Imported ${added} new${replaced ? `, replaced ${replaced}` : ''} entr${added + replaced === 1 ? 'y' : 'ies'} from ${result.source}`);
        await loadData();
        renderEntriesTable();
      } catch (err) {
        $('#impFootMsg').textContent = err.message;
        $('#impFootMsg').classList.add('err');
        go.disabled = false; go.textContent = 'Try again';
      }
    });

    renderMap();
    renderPreview();
  }

  // ---- Wiring ----
  async function handleFile(file) {
    const msg = document.getElementById('importMsg');
    if (!file) return;
    msg.className = 'form-msg';
    msg.textContent = `Reading ${file.name}…`;
    try {
      const result = detect(await readTables(file));
      if (!result) throw new Error('Not recognised. Use an Algotest “Historical Trades” CSV or a Paytm Money F&O P&L Excel.');
      if (!result.trades.length) throw new Error(`${result.source} file found, but it has no closed trades.`);
      msg.textContent = '';
      openPreview(result, file.name);
    } catch (err) {
      msg.textContent = '✗ ' + err.message;
      msg.className = 'form-msg err';
    }
  }

  const input = document.getElementById('tradeFile');
  const zone = document.getElementById('dropZone');
  if (input) input.addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; handleFile(f); });
  if (zone) {
    ['dragenter', 'dragover'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.remove('drag'); }));
    zone.addEventListener('drop', e => handleFile(e.dataTransfer.files[0]));
  }

  // exposed for testing in the console
  window.TradeImport = { parseCSV, detect, readTables, toISO, handleFile };
})();
