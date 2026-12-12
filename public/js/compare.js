/* =====================================================
   TradeDesk — Backtest vs Live comparison page
   Backtest: Algotest backtest export (summary row + leg rows, CSV/XLS/XLSX)
   Live:     logged daily entries for the chosen strategy (P&L, the source of truth)
             + optional Algotest "Historical Trades" file for entry/exit fills
   Uploaded files are parsed in the browser and kept on this device (localStorage).
   Uses globals from app.js / importer.js.
   ===================================================== */
(() => {
  const STORE_KEY = 'tradedesk_compare_v1';
  const COL_BT = C.series1;   // backtest
  const COL_LIVE = C.series2; // live
  const COL_ENTRY = '#3ee8ff';
  const COL_EXIT = '#f06595';

  // ---------- helpers ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const num = v => {
    if (typeof v === 'number') return v;
    const s = String(v ?? '').replace(/[,₹\s]/g, '');
    return s === '' || /nan/i.test(s) ? NaN : Number(s);
  };
  const r2 = n => Math.round(n * 100) / 100;
  const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const avg = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
  const hhmm = v => { const m = String(v ?? '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''; };
  const minutes = v => { const m = String(v ?? '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/); return m ? +m[1] * 60 + +m[2] + (+m[3] || 0) / 60 : NaN; };
  const signedPts = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
  const monthKey = d => d.slice(0, 7);
  const monthLabel = k => new Date(k + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });

  function findHeader(rows, required) {
    for (let i = 0; i < Math.min(rows.length, 60); i++) {
      const map = {};
      (rows[i] || []).forEach((c, j) => { const k = norm(c); if (k && !(k in map)) map[k] = j; });
      if (required.every(k => k in map)) return { row: i, map };
    }
    return null;
  }

  // ---------- storage ----------
  function load() {
    let s;
    try { s = Object.assign({ backtests: {}, fills: [], settings: {}, last: null }, JSON.parse(localStorage.getItem(STORE_KEY)) || {}); }
    catch { s = { backtests: {}, fills: [], settings: {}, last: null }; }
    if (!Array.isArray(s.fills)) s.fills = s.fills && s.fills.runs ? [{ source: 'Algotest', ...s.fills }] : [];
    return s;
  }
  let store = load();
  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); return true; }
    catch { toast('Could not save on this device (storage full)', 'err'); return false; }
  }

  // ---------- parsers ----------
  // Algotest backtest: integer "Index" = trade summary (date, VIX, P/L), "n.1" rows = legs
  function parseBacktest(rows, h) {
    const ix = h.map;
    const cell = (r, k) => (ix[k] != null ? r[ix[k]] : '');
    const list = [];
    let cur = null;
    for (const r of rows.slice(h.row + 1)) {
      const date = TradeImport.toISO(cell(r, 'entrydate'));
      if (!date) continue;
      const idx = String(cell(r, 'index') ?? '').trim();
      const ep = num(cell(r, 'entryprice'));
      if (!(isFinite(ep) && ep > 0)) { // trade summary row
        cur = { date, vix: num(cell(r, 'vix')), pnl: num(cell(r, 'pl')), legs: [], fromLegs: false };
        list.push(cur);
        continue;
      }
      // leg row: belongs to the summary above it, unless it is a stand-alone trade
      if (!cur || cur.date !== date || (idx && !idx.includes('.'))) {
        cur = { date, vix: num(cell(r, 'vix')), pnl: 0, legs: [], fromLegs: true };
        list.push(cur);
      }
      const side = /^s/i.test(String(cell(r, 'bs'))) ? 'sell' : 'buy';
      const qty = num(cell(r, 'qty'));
      const xp = num(cell(r, 'exitprice'));
      cur.legs.push({
        type: String(cell(r, 'type') || '').trim(), strike: String(cell(r, 'strike') || '').trim(),
        side, qty, ep, xp, et: hhmm(cell(r, 'entrytime')), xt: hhmm(cell(r, 'exittime')),
      });
      if (cur.fromLegs) {
        const lp = num(cell(r, 'pl'));
        cur.pnl += isFinite(lp) ? lp : (side === 'buy' ? xp - ep : ep - xp) * qty;
      }
    }
    const byDate = new Map(); // more than one trade on a day → one combined row
    for (const t of list) {
      const prev = byDate.get(t.date);
      if (prev) { prev.pnl = (prev.pnl || 0) + (t.pnl || 0); prev.legs.push(...t.legs); if (!isFinite(prev.vix)) prev.vix = t.vix; }
      else byDate.set(t.date, { ...t, legs: [...t.legs] });
    }
    const trades = [...byDate.values()]
      .filter(t => t.legs.length || (isFinite(t.pnl) && t.pnl !== 0))
      .map(t => ({ date: t.date, vix: isFinite(t.vix) ? t.vix : null, pnl: r2(t.pnl || 0), legs: t.legs }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const qty = median(trades.flatMap(t => t.legs.map(l => l.qty)).filter(q => q > 0)) || null;
    return { trades, qty };
  }

  // Algotest "Historical Trades" (live): one run per strategy/day/symbol with entry + exit legs
  function parseLiveFills(rows, h) {
    const ix = h.map;
    const cell = (r, k) => (ix[k] != null ? r[ix[k]] : '');
    const runs = new Map();
    for (const r of rows.slice(h.row + 1)) {
      const name = String(cell(r, 'strategyname') || '').trim();
      const runDay = TradeImport.toISO(cell(r, 'date'));
      if (!name || !runDay) continue;
      const sym = String(cell(r, 'symbol') || '').trim();
      const key = `${name}|${runDay}|${sym}`;
      if (!runs.has(key)) runs.set(key, { name, runDay, sym, strike: String(cell(r, 'strike') || '').trim(), type: String(cell(r, 'instr') || '').trim(), legs: [] });
      runs.get(key).legs.push({
        side: /^s/i.test(String(cell(r, 'buysell'))) ? 'sell' : 'buy',
        price: num(cell(r, 'tradeprice')), qty: num(cell(r, 'qty')),
        exit: /exit/i.test(String(cell(r, 'entryexit'))), time: String(cell(r, 'exchangetime') || ''),
      });
    }
    const out = [];
    for (const run of runs.values()) {
      const ok = run.legs.filter(l => isFinite(l.price) && l.price > 0 && isFinite(l.qty) && l.qty > 0);
      const ins = ok.filter(l => !l.exit), outs = ok.filter(l => l.exit);
      const qIn = ins.reduce((a, l) => a + l.qty, 0), qOut = outs.reduce((a, l) => a + l.qty, 0);
      if (!qIn || qIn !== qOut) continue;
      const ep = ins.reduce((a, l) => a + l.price * l.qty, 0) / qIn;
      const xp = outs.reduce((a, l) => a + l.price * l.qty, 0) / qOut;
      const side = ins[0].side;
      const et = ins.map(l => l.time).sort()[0];
      const xt = outs.map(l => l.time).sort().pop();
      out.push({
        name: run.name, date: TradeImport.toISO(xt) || run.runDay, strike: run.strike, type: run.type, side,
        qty: qIn, ep: r2(ep), xp: r2(xp), et: hhmm(et), xt: hhmm(xt),
        pnl: r2((side === 'buy' ? xp - ep : ep - xp) * qIn),
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  // Paytm Money F&O P&L — "Realized F&O P&L Detail" sheet: qty, buy/sell price, sell date (no times)
  function parsePaytmFills(rows, h) {
    const ix = h.map;
    const cell = (r, k) => (ix[k] != null ? r[ix[k]] : '');
    const out = [];
    for (const r of rows.slice(h.row + 1)) {
      const scrip = String(cell(r, 'scripname') || '').trim();
      if (!scrip) continue;
      if (/^total/i.test(scrip)) break;
      const date = TradeImport.toISO(cell(r, 'selldate'));
      const qty = num(cell(r, 'quantity')), ep = num(cell(r, 'buyprice')), xp = num(cell(r, 'sellprice'));
      if (!date || !(qty > 0) || !(ep > 0) || !(xp > 0)) continue;
      const parts = scrip.split('-').map(x => x.trim());
      const isOpt = /^opt/i.test(parts[0]);
      out.push({
        name: (parts.length > 1 && /^(opt|fut)/i.test(parts[0]) ? parts[1] : parts[0]).toUpperCase(),
        date, strike: isOpt && parts.length >= 7 ? String(+parts[parts.length - 2]) : '', type: isOpt ? parts[parts.length - 1].toUpperCase() : '',
        side: 'buy', qty, ep, xp, et: '', xt: '', pnl: num(cell(r, 'realizedpl')),
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  function addFills(source, fileName, runs) {
    store.fills = store.fills.filter(f => f.source !== source);
    store.fills.push({ source, fileName, loadedAt: new Date().toISOString(), runs });
    Object.values(store.settings).forEach(st => delete st.names); // re-pick defaults with the new file
    persist();
  }

  async function handleFile(file) {
    const msg = document.getElementById('cmpMsg');
    msg.className = 'form-msg'; msg.textContent = `Reading ${file.name}…`;
    try {
      const tables = await TradeImport.readTables(file);
      for (const t of tables) {
        const hb = findHeader(t.rows, ['entrydate', 'exitdate', 'entryprice', 'exitprice', 'pl']);
        if (hb) {
          const sid = currentStrategy();
          if (!sid) throw new Error('Add a strategy first, then upload its backtest.');
          const { trades, qty } = parseBacktest(t.rows, hb);
          if (!trades.length) throw new Error('Backtest file found, but it has no trades.');
          store.backtests[sid] = { fileName: file.name, loadedAt: new Date().toISOString(), qty, trades };
          if (!store.settings[sid]) store.settings[sid] = {};
          delete store.settings[sid].mult; // re-suggest scaling for the new file
          persist();
          msg.className = 'form-msg ok';
          msg.textContent = `✓ Backtest loaded for ${getStrategyName(sid)}: ${trades.length} trades`;
          renderCompare();
          return;
        }
        const hl = findHeader(t.rows, ['strategyname', 'date', 'buysell', 'tradeprice', 'qty', 'entryexit']);
        if (hl) {
          const runs = parseLiveFills(t.rows, hl);
          if (!runs.length) throw new Error('Algotest live trades file found, but it has no closed trades.');
          addFills('Algotest', file.name, runs);
          msg.className = 'form-msg ok';
          msg.textContent = `✓ Algotest live fills loaded: ${runs.length} trades`;
          renderCompare();
          return;
        }
      }
      for (const t of tables) {
        const hp = findHeader(t.rows, ['scripname', 'quantity', 'buyprice', 'sellprice', 'selldate', 'realizedpl']);
        if (hp) {
          const runs = parsePaytmFills(t.rows, hp);
          if (!runs.length) throw new Error('Paytm Money file found, but it has no closed trades.');
          addFills('Paytm Money', file.name, runs);
          msg.className = 'form-msg ok';
          msg.textContent = `✓ Paytm Money fills loaded: ${runs.length} trades`;
          renderCompare();
          return;
        }
      }
      throw new Error('Not recognised. Upload an Algotest backtest export, or a live trades file (Algotest Historical Trades / Paytm Money F&O P&L).');
    } catch (err) {
      msg.className = 'form-msg err';
      msg.textContent = '✗ ' + err.message;
    }
  }

  // ---------- settings ----------
  function currentStrategy() {
    const sel = document.getElementById('cmpStrategy');
    return sel && sel.value ? sel.value : null;
  }
  const settingsFor = sid => (store.settings[sid] = store.settings[sid] || {});

  // Every fills run tagged "Source::Name" — the same key the importer uses to remember matches
  const allRuns = () => store.fills.flatMap(f => f.runs.map(r => ({ ...r, source: f.source, key: `${f.source}::${r.name}` })));

  // A live run "looks like" the backtest when it is the same option type at a nearby strike
  const sameInstrument = (run, leg) => !!leg && (!run.type || !leg.type || run.type === leg.type)
    && (!run.strike || !leg.strike || Math.abs(+run.strike - +leg.strike) <= 500);

  // Default fills for a strategy: those the importer mapped to it, else those that resemble its backtest
  function defaultFillNames(sid) {
    const runs = allRuns();
    const keys = [...new Set(runs.map(r => r.key))];
    let map = {};
    try { map = JSON.parse(localStorage.getItem('tradedesk_import_map')) || {}; } catch {}
    const mapped = keys.filter(k => map[k] === sid);
    if (mapped.length) return mapped;
    const bt = store.backtests[sid];
    if (!bt) return keys;
    const legByDate = new Map(bt.trades.map(t => [t.date, t.legs[0]]));
    const alike = keys.filter(k => {
      const rs = runs.filter(r => r.key === k);
      return rs.filter(r => sameInstrument(r, legByDate.get(r.date))).length >= rs.length / 2;
    });
    return alike.length ? alike : keys;
  }

  // One combined fill per day; Algotest wins over Paytm because it also has times
  function combineRuns(runs) {
    const qty = runs.reduce((a, r) => a + r.qty, 0);
    const w = k => runs.reduce((a, r) => a + r[k] * r.qty, 0) / qty;
    const ets = runs.map(r => r.et).filter(Boolean).sort(), xts = runs.map(r => r.xt).filter(Boolean).sort();
    return {
      source: runs[0].source, strike: runs[0].strike, type: runs[0].type, side: runs[0].side,
      qty, ep: r2(w('ep')), xp: r2(w('xp')), et: ets[0] || '', xt: xts.at(-1) || '', n: runs.length,
    };
  }

  function populateStrategySelect() {
    const sel = document.getElementById('cmpStrategy');
    const prev = sel.value || store.last;
    const list = allData.strategies;
    sel.innerHTML = list.map(s => `<option value="${esc(s.id)}">${esc(s.name)}${store.backtests[s.id] ? '  · backtest ✓' : ''}</option>`).join('');
    const pick = list.find(s => s.id === prev) || list.find(s => store.backtests[s.id]) || list[0];
    if (pick) sel.value = pick.id;
  }

  // ---------- the comparison model ----------
  function buildModel(sid) {
    const bt = store.backtests[sid];
    const st = settingsFor(sid);
    const liveEntries = allData.entries.filter(e => e.strategy === sid && e.pnl !== 0);
    const liveByDate = new Map();
    liveEntries.forEach(e => liveByDate.set(e.date, (liveByDate.get(e.date) || 0) + e.pnl));
    const btByDate = new Map((bt ? bt.trades : []).map(t => [t.date, t]));

    const names = st.names || defaultFillNames(sid);
    const grouped = new Map();
    allRuns().filter(r => names.includes(r.key)).forEach(r => {
      if (!grouped.has(r.date)) grouped.set(r.date, {});
      const g = grouped.get(r.date);
      (g[r.source] = g[r.source] || []).push(r);
    });
    const fillByDate = new Map();
    grouped.forEach((g, d) => {
      let runs = g.Algotest || g['Paytm Money'] || Object.values(g)[0];
      const leg = btByDate.get(d) && btByDate.get(d).legs[0];
      const alike = runs.filter(r => sameInstrument(r, leg));
      if (alike.length) runs = alike; // ignore unrelated instruments traded the same day
      fillByDate.set(d, combineRuns(runs));
    });

    // scaling: each day with a live fill uses that day's live qty; other days use the multiplier
    const qtyRatio = bt && bt.qty ? median([...fillByDate.values()].map(f => f.qty / bt.qty)) : NaN;
    const ratios = [];
    btByDate.forEach((t, d) => {
      const a = liveByDate.get(d);
      if (a != null && Math.abs(t.pnl) > 300 && Math.sign(a) === Math.sign(t.pnl)) ratios.push(a / t.pnl);
    });
    const est = median(ratios);
    const suggestion = isFinite(qtyRatio) ? { value: r2(qtyRatio), why: `typical live qty ÷ backtest qty ${bt.qty}` }
      : isFinite(est) && ratios.length >= 5 ? { value: Math.max(1, Math.round(est)), why: `estimated from ${ratios.length} matched days` }
      : null;
    const mult = isFinite(st.mult) && st.mult > 0 ? st.mult : (suggestion ? suggestion.value : 1);
    const cost = isFinite(st.cost) && st.cost >= 0 ? st.cost : 0;

    // comparison window: overlap of both histories, narrowed by the page's date filter
    const btDates = [...btByDate.keys()].sort();
    const liveDates = [...liveByDate.keys()].sort();
    let from = btDates.length && liveDates.length ? (btDates[0] > liveDates[0] ? btDates[0] : liveDates[0]) : null;
    let to = btDates.length && liveDates.length ? (btDates.at(-1) < liveDates.at(-1) ? btDates.at(-1) : liveDates.at(-1)) : null;
    if (from && fromDate && fromDate > from) from = fromDate;
    if (to && toDate && toDate < to) to = toDate;

    const dates = from && to && from <= to
      ? [...new Set([...btDates, ...liveDates])].filter(d => d >= from && d <= to).sort()
      : [];

    const rows = dates.map(date => {
      const t = btByDate.get(date);
      const live = liveByDate.has(date) ? r2(liveByDate.get(date)) : null;
      const fill = fillByDate.get(date) || null;
      const leg = t && t.legs[0];
      const scale = fill && leg && leg.qty > 0 ? fill.qty / leg.qty : mult;
      const btScaled = t ? r2(t.pnl * scale - cost) : null;
      let status = t && live != null ? 'matched' : t ? 'missed' : 'extra';
      if (status === 'matched' && Math.sign(live) !== Math.sign(btScaled) && btScaled !== 0) status = 'opposite';
      const ex = {};
      if (fill && leg) {
        const sgn = leg.side === 'sell' ? -1 : 1;
        ex.entrySlip = r2(sgn * (fill.ep - leg.ep));   // + = paid more than backtest
        ex.exitSlip = r2(sgn * (leg.xp - fill.xp));    // + = got less than backtest
        ex.entryCost = r2(ex.entrySlip * fill.qty);
        ex.exitCost = r2(ex.exitSlip * fill.qty);
        ex.delay = r2(minutes(fill.et) - minutes(leg.et));
        ex.strikeMatch = String(+fill.strike) === String(+leg.strike);
      }
      return {
        date, vix: t ? t.vix : null, bt: t, btScaled, scale: r2(scale), qtyMatched: !!(fill && leg && leg.qty > 0), live, fill, ex, status,
        gap: r2((live ?? 0) - (btScaled ?? 0)),
      };
    });

    const sumBy = (arr, f) => r2(arr.reduce((a, r) => a + f(r), 0));
    const btRows = rows.filter(r => r.bt), liveRows = rows.filter(r => r.live != null);
    const both = rows.filter(r => r.bt && r.live != null);
    const withFills = both.filter(r => r.ex.entrySlip != null);
    return {
      sid, bt, mult, cost, suggestion, names, from, to, rows,
      qtyMatchedDays: rows.filter(r => r.bt && r.qtyMatched).length,
      totals: {
        bt: sumBy(btRows, r => r.btScaled), live: sumBy(liveRows, r => r.live),
        missed: sumBy(rows.filter(r => r.status === 'missed'), r => r.btScaled),
        extra: sumBy(rows.filter(r => r.status === 'extra'), r => r.live),
        exec: sumBy(both, r => r.live - r.btScaled),
      },
      counts: {
        bt: btRows.length, live: liveRows.length, both: both.length,
        missed: rows.filter(r => r.status === 'missed').length,
        extra: rows.filter(r => r.status === 'extra').length,
        opposite: rows.filter(r => r.status === 'opposite').length,
        btWins: btRows.filter(r => r.btScaled > 0).length, liveWins: liveRows.filter(r => r.live > 0).length,
      },
      fills: withFills.length ? {
        n: withFills.length,
        entrySlip: avg(withFills.map(r => r.ex.entrySlip)), exitSlip: avg(withFills.map(r => r.ex.exitSlip)),
        cost: avg(withFills.map(r => r.ex.entryCost + r.ex.exitCost)),
        delay: median(withFills.map(r => r.ex.delay).filter(isFinite)),
        strikeMatch: withFills.filter(r => r.ex.strikeMatch).length,
      } : null,
    };
  }

  // ---------- rendering ----------
  let tableFilter = 'all';

  function renderSetup(m) {
    const st = settingsFor(m.sid);
    const multEl = document.getElementById('cmpMult');
    const costEl = document.getElementById('cmpCost');
    if (document.activeElement !== multEl) multEl.value = m.mult;
    if (document.activeElement !== costEl) costEl.value = m.cost;
    const hint = document.getElementById('cmpMultHint');
    if (m.suggestion && Math.abs(m.suggestion.value - m.mult) > 0.001) {
      hint.innerHTML = `Suggested <b>${m.suggestion.value}×</b> (${esc(m.suggestion.why)}) <button type="button" class="link-btn" id="cmpUseSuggest">Use</button>`;
      document.getElementById('cmpUseSuggest').onclick = () => { st.mult = m.suggestion.value; persist(); renderCompare(); };
    } else if (m.suggestion) {
      hint.textContent = `${m.suggestion.why}`;
    } else hint.textContent = 'Backtest P&L is multiplied by this';
    if (m.qtyMatchedDays) hint.innerHTML += `<br>Days with live fills (${m.qtyMatchedDays}) use that day's actual qty instead`;

    const files = [];
    if (m.bt) {
      const d = m.bt.trades;
      files.push(`<div class="cmp-file"><span class="cmp-file-dot" style="background:${COL_BT}"></span>
        <div class="cmp-file-info"><b>Backtest</b> · ${esc(m.bt.fileName)}<span>${d.length} trades · ${shortDate(d[0].date)} ${d[0].date.slice(2, 4)} → ${shortDate(d.at(-1).date)} ${d.at(-1).date.slice(2, 4)} · qty ${m.bt.qty ?? '—'}</span></div>
        <button type="button" class="del-btn" data-rm="bt">Remove</button></div>`);
    }
    store.fills.forEach((f, i) => {
      const keys = [...new Set(f.runs.map(r => `${f.source}::${r.name}`))];
      files.push(`<div class="cmp-file"><span class="cmp-file-dot" style="background:${COL_LIVE}"></span>
        <div class="cmp-file-info"><b>Live fills · ${esc(f.source)}</b> · ${esc(f.fileName)}<span>${f.runs.length} trades · qty and prices${f.source === 'Algotest' ? ' and times' : ' (prices include charges)'} · tap to include / exclude</span>
          <div class="cmp-names">${keys.map(k => `<button type="button" class="cmp-chip ${m.names.includes(k) ? 'on' : ''}" data-name="${esc(k)}">${esc(k.split('::')[1])}</button>`).join('')}</div>
        </div>
        <button type="button" class="del-btn" data-rm="fills" data-i="${i}">Remove</button></div>`);
    });
    const box = document.getElementById('cmpFiles');
    box.innerHTML = files.join('');
    box.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => {
      if (b.dataset.rm === 'bt') delete store.backtests[m.sid];
      else { store.fills.splice(+b.dataset.i, 1); Object.values(store.settings).forEach(st => delete st.names); }
      persist(); renderCompare();
    });
    box.querySelectorAll('[data-name]').forEach(b => b.onclick = () => {
      const set = new Set(m.names);
      set.has(b.dataset.name) ? set.delete(b.dataset.name) : set.add(b.dataset.name);
      st.names = [...set]; persist(); renderCompare();
    });
  }

  function renderKpis(m) {
    const t = m.totals, c = m.counts;
    const capture = t.bt > 0 ? (t.live / t.bt) * 100 : null;
    const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
    const kpis = [
      { label: 'Backtest P&L', badge: '◇', color: COL_BT, value: fmtSigned(t.bt), sub: `${c.bt} trades · ${m.qtyMatchedDays ? `live qty on ${m.qtyMatchedDays}, ` : ''}${m.mult}× ${m.qtyMatchedDays ? 'else' : 'qty'}${m.cost ? ` · −₹${fmt(m.cost)}/trade` : ''}` },
      { label: 'Live P&L', badge: '◆', color: COL_LIVE, value: fmtSigned(t.live), sub: `${c.live} trades logged` },
      { label: 'Gap (live − bt)', badge: 'Δ', color: t.live - t.bt >= 0 ? 'var(--green)' : 'var(--red)', value: fmtSigned(t.live - t.bt), sub: capture !== null ? `captured ${Math.round(capture)}% of backtest` : 'backtest not profitable here' },
      { label: 'Trades taken', badge: '⇄', color: 'var(--accent)', value: `${c.both}/${c.bt}`, sub: `${c.missed} missed · ${c.extra} extra` },
      { label: 'Win rate', badge: '◎', color: 'var(--accent2)', value: `${pct(c.liveWins, c.live)}`, sub: `backtest ${pct(c.btWins, c.bt)}` },
      { label: 'Same result', badge: '≈', color: c.opposite ? 'var(--gold)' : 'var(--green)', value: pct(c.both - c.opposite, c.both), sub: `${c.opposite} day${c.opposite === 1 ? '' : 's'} won/lost opposite` },
    ];
    if (m.fills) {
      const f = m.fills;
      kpis.push(
        { label: 'Entry slippage', badge: '↘', color: f.entrySlip > 0 ? 'var(--red)' : 'var(--green)', value: `${signedPts(f.entrySlip)} pts`, sub: `avg over ${f.n} trades · + = paid more` },
        { label: 'Exit slippage', badge: '↗', color: f.exitSlip > 0 ? 'var(--red)' : 'var(--green)', value: `${signedPts(f.exitSlip)} pts`, sub: '+ = got less than backtest' },
        { label: 'Slippage / trade', badge: '₹', color: f.cost > 0 ? 'var(--red)' : 'var(--green)', value: (f.cost > 0 ? '-₹' : '+₹') + fmt(f.cost), sub: 'entry + exit, at live qty' },
        { label: 'Entry timing', badge: '⏱', color: 'var(--accent)', value: isFinite(f.delay) ? `${f.delay >= 0 ? '+' : '−'}${Math.abs(f.delay).toFixed(1)} min` : '—', sub: `median vs backtest · strike same ${f.strikeMatch}/${f.n}` },
      );
    }
    document.getElementById('cmpKpis').innerHTML = kpis.map(kpiHtml).join('');
  }

  function ttTitle(rows) { return items => longDate(rows[items[0].dataIndex].date); }

  function renderEquity(m) {
    destroyChart('cmpEquity');
    setEmpty('chartCmpEquity', !m.rows.length);
    if (!m.rows.length) return;
    // both curves start at ₹0 just before the first compared day
    let b = 0, l = 0;
    const btCum = [0], liveCum = [0];
    m.rows.forEach(r => { b += r.btScaled ?? 0; l += r.live ?? 0; btCum.push(r2(b)); liveCum.push(r2(l)); });
    const line = (label, data, color) => ({
      label, data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0,
      pointHoverRadius: 5, pointHoverBorderColor: '#0a0f1c', pointHoverBorderWidth: 2, cubicInterpolationMode: 'monotone',
    });
    charts.cmpEquity = new Chart(document.getElementById('chartCmpEquity'), {
      type: 'line',
      data: { labels: ['Start', ...m.rows.map(r => shortDate(r.date))], datasets: [line('Backtest', btCum, COL_BT), line('Live', liveCum, COL_LIVE)] },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: {
          crosshair: { enabled: true },
          legend: { position: 'bottom' },
          tooltip: {
            callbacks: {
              title: items => (items[0].dataIndex ? longDate(m.rows[items[0].dataIndex - 1].date) : `Start · ${longDate(m.rows[0].date)}`),
              label: c => ` ${c.dataset.label}  ${fmtSigned(c.raw)}`,
              footer: items => {
                if (!items[0].dataIndex) return '';
                const r = m.rows[items[0].dataIndex - 1];
                return [`Day: bt ${r.btScaled == null ? '—' : fmtSigned(r.btScaled)} · live ${r.live == null ? '—' : fmtSigned(r.live)}`,
                  `Gap so far ${fmtSigned(liveCum[items[0].dataIndex] - btCum[items[0].dataIndex])}`];
              },
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0, autoSkipPadding: 16 } },
          y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } },
        }
      }
    });
  }

  function renderWaterfall(m) {
    destroyChart('cmpWaterfall');
    setEmpty('chartCmpWaterfall', !m.rows.length);
    if (!m.rows.length) return;
    const t = m.totals;
    const s1 = t.bt, s2 = s1 - t.missed, s3 = s2 + t.extra, s4 = s3 + t.exec;
    const steps = [
      { label: 'Backtest', range: [0, s1], color: COL_BT, delta: s1, note: `${m.counts.bt} backtest trades` },
      { label: 'Missed', range: [s1, s2], delta: -t.missed, note: `${m.counts.missed} days traded only in backtest` },
      { label: 'Extra', range: [s2, s3], delta: t.extra, note: `${m.counts.extra} days traded only live` },
      { label: 'Execution', range: [s3, s4], delta: t.exec, note: `difference on ${m.counts.both} shared days` },
      { label: 'Live', range: [0, s4], color: COL_LIVE, delta: s4, note: `${m.counts.live} live trades` },
    ];
    charts.cmpWaterfall = new Chart(document.getElementById('chartCmpWaterfall'), {
      type: 'bar',
      data: {
        labels: steps.map(s => s.label),
        datasets: [{
          data: steps.map(s => s.range),
          backgroundColor: steps.map(s => s.color || (s.delta >= 0 ? C.green : C.red)),
          borderRadius: 4, borderSkipped: false, maxBarThickness: 46,
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            displayColors: false,
            callbacks: {
              label: c => { const s = steps[c.dataIndex]; return `${s.color ? 'Total' : 'Effect'}  ${fmtSigned(s.delta)}`; },
              afterLabel: c => steps[c.dataIndex].note,
            }
          }
        },
        scales: { x: { grid: { display: false } }, y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } } }
      }
    });
  }

  function renderScatter(m) {
    destroyChart('cmpScatter');
    const pts = m.rows.filter(r => r.bt && r.live != null);
    setEmpty('chartCmpScatter', !pts.length);
    if (!pts.length) return;
    const vals = pts.flatMap(r => [r.btScaled, r.live]);
    const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    charts.cmpScatter = new Chart(document.getElementById('chartCmpScatter'), {
      type: 'scatter',
      data: {
        datasets: [
          {
            label: 'Shared days', data: pts.map(r => ({ x: r.btScaled, y: r.live })),
            backgroundColor: pts.map(r => (r.status === 'opposite' ? 'rgba(251,191,36,0.9)' : 'rgba(139,108,240,0.85)')),
            borderColor: '#0a0f1c', borderWidth: 1.5, pointRadius: 5, pointHoverRadius: 7,
          },
          { type: 'line', label: 'Live = backtest', data: [{ x: lo, y: lo }, { x: hi, y: hi }], borderColor: 'rgba(160,190,255,0.35)', borderDash: [5, 5], borderWidth: 1, pointRadius: 0 },
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            filter: i => i.datasetIndex === 0,
            displayColors: false,
            callbacks: {
              title: items => longDate(pts[items[0].dataIndex].date),
              label: c => { const r = pts[c.dataIndex]; return [`Backtest ${fmtSigned(r.btScaled)}`, `Live     ${fmtSigned(r.live)}`, `Gap      ${fmtSigned(r.gap)}`]; },
            }
          }
        },
        scales: {
          x: { type: 'linear', grid: zeroGrid, title: { display: true, text: 'Backtest ₹', color: C.text3 }, ticks: { callback: rupeeTick, maxTicksLimit: 6 } },
          y: { grid: zeroGrid, title: { display: true, text: 'Live ₹', color: C.text3 }, ticks: { callback: rupeeTick, maxTicksLimit: 6 } },
        }
      }
    });
  }

  function renderGap(m) {
    destroyChart('cmpGap');
    setEmpty('chartCmpGap', !m.rows.length);
    if (!m.rows.length) return;
    const statusText = { matched: 'both traded', opposite: 'opposite result', missed: 'missed live', extra: 'extra live trade' };
    charts.cmpGap = new Chart(document.getElementById('chartCmpGap'), {
      type: 'bar',
      data: {
        labels: m.rows.map(r => shortDate(r.date)),
        datasets: [{ label: 'Gap', data: m.rows.map(r => r.gap), backgroundColor: m.rows.map(r => (r.gap >= 0 ? C.green : C.red)), borderRadius: 4, borderSkipped: false, maxBarThickness: 14 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false }, crosshair: { enabled: true },
          tooltip: {
            displayColors: false,
            callbacks: {
              title: ttTitle(m.rows),
              label: c => { const r = m.rows[c.dataIndex]; return [`Gap ${fmtSigned(r.gap)} · ${statusText[r.status]}`, `bt ${r.btScaled == null ? '—' : fmtSigned(r.btScaled)} · live ${r.live == null ? '—' : fmtSigned(r.live)}`]; },
            }
          }
        },
        scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 7, maxRotation: 0, autoSkipPadding: 14 } }, y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } } }
      }
    });
  }

  function renderMonthly(m) {
    destroyChart('cmpMonthly');
    setEmpty('chartCmpMonthly', !m.rows.length);
    if (!m.rows.length) return;
    const months = [...new Set(m.rows.map(r => monthKey(r.date)))];
    const agg = k => months.map(mo => r2(m.rows.filter(r => monthKey(r.date) === mo).reduce((a, r) => a + (r[k] ?? 0), 0)));
    const bar = (label, data, color) => ({ label, data, backgroundColor: color, borderRadius: 4, borderSkipped: false, maxBarThickness: 22 });
    charts.cmpMonthly = new Chart(document.getElementById('chartCmpMonthly'), {
      type: 'bar',
      data: { labels: months.map(monthLabel), datasets: [bar('Backtest', agg('btScaled'), COL_BT), bar('Live', agg('live'), COL_LIVE)] },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}  ${fmtSigned(c.raw)}`, footer: items => items.length > 1 ? `Gap ${fmtSigned(items[1].raw - items[0].raw)}` : '' } } },
        scales: { x: { grid: { display: false } }, y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } } }
      }
    });
  }

  function renderSlippage(m) {
    destroyChart('cmpSlip');
    const rows = m.rows.filter(r => r.ex.entryCost != null);
    const wrap = document.getElementById('chartCmpSlip').parentElement;
    wrap.querySelector('.empty-state').textContent = store.fills.length ? 'No shared days with live fills' : 'Upload a live trades file (Algotest or Paytm) to see entry/exit slippage';
    setEmpty('chartCmpSlip', !rows.length);
    if (!rows.length) return;
    const bar = (label, data, color) => ({ label, data, backgroundColor: color, borderRadius: 3, borderSkipped: false, maxBarThickness: 14, stack: 's' });
    charts.cmpSlip = new Chart(document.getElementById('chartCmpSlip'), {
      type: 'bar',
      data: {
        labels: rows.map(r => shortDate(r.date)),
        datasets: [bar('Entry', rows.map(r => -r.ex.entryCost), COL_ENTRY), bar('Exit', rows.map(r => -r.ex.exitCost), COL_EXIT)]
      },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'bottom' }, crosshair: { enabled: true },
          tooltip: {
            callbacks: {
              title: ttTitle(rows),
              label: c => { const r = rows[c.dataIndex]; const pts = c.datasetIndex ? r.ex.exitSlip : r.ex.entrySlip; return ` ${c.dataset.label}  ${fmtSigned(c.raw)}  (${signedPts(-pts)} pts)`; },
              footer: items => { const r = rows[items[0].dataIndex]; return `${r.fill.et ? `Entry ${r.fill.et} vs ${r.bt.legs[0].et} · ` : ''}strike ${r.fill.strike}${r.ex.strikeMatch ? '' : ` ≠ ${r.bt.legs[0].strike}`} · ${r.fill.qty} qty (${r.fill.source})`; },
            }
          }
        },
        scales: { x: { stacked: true, grid: { display: false }, ticks: { maxTicksLimit: 7, maxRotation: 0, autoSkipPadding: 14 } }, y: { stacked: true, grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } } }
      }
    });
  }

  function renderVix(m) {
    destroyChart('cmpVix');
    const buckets = [[0, 12, '<12'], [12, 14, '12–14'], [14, 16, '14–16'], [16, 18, '16–18'], [18, 99, '18+']];
    const rows = m.rows.filter(r => r.vix != null);
    const stats = buckets.map(([a, b, label]) => {
      const inB = rows.filter(r => r.vix >= a && r.vix < b);
      const bt = inB.filter(r => r.btScaled != null), lv = inB.filter(r => r.live != null);
      return { label, nBt: bt.length, nLive: lv.length, bt: bt.length ? r2(avg(bt.map(r => r.btScaled))) : null, live: lv.length ? r2(avg(lv.map(r => r.live))) : null };
    }).filter(s => s.nBt || s.nLive);
    setEmpty('chartCmpVix', !stats.length);
    if (!stats.length) return;
    const bar = (label, data, color) => ({ label, data, backgroundColor: color, borderRadius: 4, borderSkipped: false, maxBarThickness: 24 });
    charts.cmpVix = new Chart(document.getElementById('chartCmpVix'), {
      type: 'bar',
      data: { labels: stats.map(s => 'VIX ' + s.label), datasets: [bar('Backtest', stats.map(s => s.bt), COL_BT), bar('Live', stats.map(s => s.live), COL_LIVE)] },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: c => { const s = stats[c.dataIndex]; const n = c.datasetIndex ? s.nLive : s.nBt; return ` ${c.dataset.label}  ${c.raw == null ? '—' : fmtSigned(c.raw)} avg · ${n} trades`; } } } },
        scales: { x: { grid: { display: false } }, y: { grid: zeroGrid, ticks: { callback: rupeeTick, maxTicksLimit: 6 } } }
      }
    });
  }

  function legCell(strike, type, et, ep, xt, xp, extra = '') {
    const at = (t, p) => (t ? `${esc(t)} @ ` : '') + p.toFixed(2);
    return `<div class="cmp-leg">${esc(strike)} ${esc(type)}${extra}</div>
      <div class="cmp-sub">${at(et, ep)} → ${at(xt, xp)}</div>`;
  }

  function renderTable(m) {
    const filters = [
      ['all', 'All', m.rows.length],
      ['matched', 'Both traded', m.rows.filter(r => r.status === 'matched' || r.status === 'opposite').length],
      ['opposite', 'Opposite result', m.counts.opposite],
      ['missed', 'Missed live', m.counts.missed],
      ['extra', 'Extra live', m.counts.extra],
    ];
    const chips = document.getElementById('cmpFilter');
    chips.innerHTML = filters.map(([k, label, n]) => `<button type="button" class="cmp-chip ${tableFilter === k ? 'on' : ''}" data-f="${k}">${label} <span>${n}</span></button>`).join('');
    chips.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { tableFilter = b.dataset.f; renderTable(m); });

    const show = m.rows.filter(r => tableFilter === 'all' || r.status === tableFilter || (tableFilter === 'matched' && r.status === 'opposite')).reverse();
    const badge = { matched: ['Both', 'matched'], opposite: ['Opposite', 'opposite'], missed: ['Missed', 'missed'], extra: ['Extra', 'extra'] };
    const el = document.getElementById('cmpTable');
    if (!show.length) { el.innerHTML = '<div class="imp-empty">No trades for this filter.</div>'; return; }
    el.innerHTML = `
      <table class="data-table cmp-table">
        <thead><tr><th>Date</th><th>Status</th><th>Backtest (scaled)</th><th>Live</th><th title="Live minus backtest. Points: negative = worse fill than backtest">Gap <span class="cmp-scale">pts − = worse</span></th></tr></thead>
        <tbody>${show.map(r => {
          const leg = r.bt && r.bt.legs[0];
          const btCell = r.bt
            ? `${leg ? legCell(leg.strike, leg.type, leg.et, leg.ep, leg.xt, leg.xp) : ''}<div class="cmp-pnl ${pnlClass(r.btScaled)}">${fmtSigned(r.btScaled)} <span class="cmp-scale">×${r.scale}${r.qtyMatched ? ' live qty' : ''}</span></div>`
            : '<span class="cmp-none">No trade</span>';
          const f = r.fill;
          const liveCell = r.live != null
            ? `${f ? legCell(f.strike, f.type, f.et, f.ep, f.xt, f.xp, `${r.ex.strikeMatch === false ? ' <span class="cmp-warn">≠ strike</span>' : ''} <span class="cmp-scale">${f.qty} qty</span>`) : ''}<div class="cmp-pnl ${pnlClass(r.live)}">${fmtSigned(r.live)}</div>`
            : '<span class="cmp-none">Not traded</span>';
          const slip = r.ex.entrySlip != null
            ? `<div class="cmp-sub">entry ${signedPts(-r.ex.entrySlip)} · exit ${signedPts(-r.ex.exitSlip)} pts</div>${isFinite(r.ex.delay) && Math.abs(r.ex.delay) >= 1 ? `<div class="cmp-sub">${r.ex.delay > 0 ? '+' : '−'}${Math.abs(r.ex.delay).toFixed(0)} min entry</div>` : ''}`
            : '';
          return `<tr>
            <td><div class="cmp-date">${shortDate(r.date)} ${r.date.slice(2, 4)}</div><div class="cmp-sub">${new Date(r.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' })}${r.vix != null ? ` · VIX ${r.vix.toFixed(1)}` : ''}</div></td>
            <td><span class="cmp-badge ${badge[r.status][1]}">${badge[r.status][0]}</span></td>
            <td>${btCell}</td>
            <td>${liveCell}</td>
            <td><div class="cmp-pnl ${pnlClass(r.gap)}">${fmtSigned(r.gap)}</div>${slip}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>`;
  }

  function renderCompare() {
    if (!document.getElementById('cmpStrategy')) return;
    populateStrategySelect();
    const sid = currentStrategy();
    const empty = document.getElementById('cmpEmpty');
    const body = document.getElementById('cmpBody');
    if (!sid) { body.hidden = true; empty.hidden = false; empty.textContent = 'Add a strategy first.'; return; }
    store.last = sid;
    const m = buildModel(sid);
    renderSetup(m);

    const liveCount = allData.entries.filter(e => e.strategy === sid && e.pnl !== 0).length;
    let why = '';
    if (!m.bt) why = `Upload the backtest for <b>${esc(getStrategyName(sid))}</b> to start comparing.`;
    else if (!liveCount) why = `No live entries logged for <b>${esc(getStrategyName(sid))}</b> yet.`;
    else if (!m.rows.length) why = 'The backtest and your live entries do not overlap in the selected period.';
    if (why) { body.hidden = true; empty.hidden = false; empty.innerHTML = why; return; }
    empty.hidden = true; body.hidden = false;

    document.getElementById('cmpWindow').innerHTML =
      `Comparing <b>${longDate(m.rows[0].date)}</b> → <b>${longDate(m.rows.at(-1).date)}</b> · dates where both histories overlap${fromDate || toDate ? ', within ' + esc(rangeLabel()) : ''}`;
    renderKpis(m);
    renderEquity(m);
    renderWaterfall(m);
    renderScatter(m);
    renderGap(m);
    renderMonthly(m);
    renderSlippage(m);
    renderVix(m);
    renderTable(m);
  }
  window.renderCompare = renderCompare;

  // ---------- wiring ----------
  const sel = document.getElementById('cmpStrategy');
  if (!sel) return;
  sel.addEventListener('change', () => { tableFilter = 'all'; store.last = sel.value; persist(); renderCompare(); });

  let t;
  const onNum = (key, el) => el.addEventListener('input', () => {
    const v = Number(String(el.value).replace(/[,₹\s]/g, ''));
    const sid = currentStrategy();
    if (!sid) return;
    if (el.value.trim() === '') delete settingsFor(sid)[key];
    else if (isFinite(v) && v >= 0) settingsFor(sid)[key] = v;
    else return;
    clearTimeout(t);
    t = setTimeout(() => { persist(); renderCompare(); }, 350);
  });
  onNum('mult', document.getElementById('cmpMult'));
  onNum('cost', document.getElementById('cmpCost'));

  const input = document.getElementById('cmpFile');
  const zone = document.getElementById('cmpDrop');
  input.addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) handleFile(f); });
  ['dragenter', 'dragover'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.remove('drag'); }));
  zone.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });

  window.TradeCompare = { handleFile, buildModel, parseBacktest, parseLiveFills };
})();
