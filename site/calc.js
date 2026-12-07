/* Compare Legal calculators: stamp duty (SDLT, LBTT, LTT), Land Registry fees and a
   conveyancing total. Pure functions first (tested in tests/calc.test.mjs against
   tests/calc_vectors.json), then the page wiring. Rates come from site/rates.json, inlined
   into each page as window.CL_RATES. Nothing typed into a calculator leaves the browser. */
(function (root) {
  'use strict';

  // Tax on each slice of the price. bands: [[upper limit or null, rate %], ...]
  function banded(price, bands, addPp) {
    // Integer maths in tenths of a penny (rates have at most one decimal place), so
    // there is no floating-point drift; the total is rounded half up to the penny.
    var lo = 0, total = 0, rows = [];
    addPp = addPp || 0;
    for (var i = 0; i < bands.length; i++) {
      var hi = bands[i][0] === null ? Infinity : bands[i][0];
      var rate = bands[i][1] + addPp;
      if (price > lo) {
        var slice = Math.min(price, hi) - lo;
        var milli = Math.round(slice * Math.round(rate * 10));
        rows.push({ from: lo, to: Math.min(price, hi), rate: rate, tax: Math.round(milli / 10) / 100 });
        total += milli;
      }
      lo = hi;
    }
    return { tax: Math.round(total / 10) / 100, rows: rows };
  }

  function lookup(value, table, col) {
    for (var i = 0; i < table.length; i++) {
      if (table[i][0] === null || value <= table[i][0]) return table[i][col];
    }
    return null;
  }

  // England and Northern Ireland. buyer: moving | ftb | additional
  function sdlt(R, price, o) {
    var S = R.sdlt, buyer = (o && o.buyer) || 'moving', nonres = !!(o && o.nonres);
    var add = nonres ? S.nonres_pp : 0, notes = [];
    if (buyer === 'additional' && price >= S.additional_min) add += S.additional_pp;
    var ftbOk = buyer === 'ftb' && price <= S.ftb_max;
    if (buyer === 'ftb' && !ftbOk) notes.push('ftb_lost');
    var r = banded(price, ftbOk ? S.ftb : S.standard, add);
    r.notes = notes;
    r.standard = banded(price, S.standard, nonres ? S.nonres_pp : 0).tax;
    return r;
  }

  // Scotland. Additional Dwelling Supplement is a % of the whole price.
  function lbtt(R, price, o) {
    var L = R.lbtt, buyer = (o && o.buyer) || 'moving';
    var r = banded(price, buyer === 'ftb' ? L.ftb : L.standard, 0);
    r.lbtt = r.tax; r.ads = 0; r.notes = [];
    if (buyer === 'additional' && price >= L.ads_min) {
      r.ads = Math.round(price * L.ads_pct) / 100;
      r.tax = Math.round((r.lbtt + r.ads) * 100) / 100;
    }
    r.standard = banded(price, L.standard, 0).tax;
    return r;
  }

  // Wales. No first-time buyer relief. additional => higher residential rates.
  function ltt(R, price, o) {
    var buyer = (o && o.buyer) || 'moving';
    var r = banded(price, buyer === 'additional' ? R.ltt.higher : R.ltt.main, 0);
    r.notes = buyer === 'ftb' ? ['no_ftb'] : [];
    r.standard = banded(price, R.ltt.main, 0).tax;
    return r;
  }

  // HM Land Registry (England and Wales). method: portal | post
  function hmlr(R, value, o) {
    var t = (o && o.scale) === 2 ? R.hmlr.scale2 : R.hmlr.scale1;
    return lookup(value, t, (o && o.method) === 'post' ? 1 : 2);
  }
  function ros(R, value) { return lookup(value, R.ros.table1, 1); }
  function lrni(R, value, o) { return lookup(value, R.lrni.scale, (o && o.method) === 'paper' ? 1 : 2); }

  function tax(R, nation, price, o) {
    if (nation === 'scotland') return lbtt(R, price, o);
    if (nation === 'wales') return ltt(R, price, o);
    return sdlt(R, price, o);
  }

  // Official registration fee on a purchase, by nation.
  function regFee(R, nation, value, method) {
    if (nation === 'scotland') return ros(R, value);
    if (nation === 'ni') return lrni(R, value, { method: method === 'post' ? 'paper' : 'electronic' });
    return hmlr(R, value, { scale: 1, method: method });
  }
  function chargeFee(R, nation, amount, method) {
    if (nation === 'scotland') return R.ros.security;
    if (nation === 'ni') return R.lrni.charge[method === 'post' ? 0 : 1];
    return hmlr(R, amount, { scale: 2, method: method });
  }

  var api = { banded: banded, sdlt: sdlt, lbtt: lbtt, ltt: ltt, hmlr: hmlr, ros: ros, lrni: lrni, tax: tax, regFee: regFee, chargeFee: chargeFee };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CLCalc = api;
  if (typeof document === 'undefined') return;

  // ------------------------------------------------------------------ page wiring
  var R = root.CL_RATES;
  var TAXNAME = { england: 'Stamp Duty Land Tax', ni: 'Stamp Duty Land Tax', scotland: 'LBTT', wales: 'Land Transaction Tax' };
  var NATION = { england: 'England', ni: 'Northern Ireland', scotland: 'Scotland', wales: 'Wales' };
  var fmt = function (n) {
    var whole = Math.round(n * 100) % 100 === 0;
    return '£' + n.toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  };
  var money = function (v) { var n = parseFloat(String(v || '').replace(/[^0-9.]/g, '')); return isFinite(n) && n >= 0 ? n : null; };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var val = function (f, name) {
    var el = f.elements[name];
    if (!el) return null;
    if (el.type === 'checkbox') return el.checked;
    return el.value;
  };
  var tracked = {};
  function track(f, params) {
    // Fires once per page view, only after a visitor has used the calculator, and only if
    // analytics consent was given (clTrack is a no-op otherwise). No prices or typed text.
    var id = f.getAttribute('data-calc');
    if (tracked[id] || !f.getAttribute('data-touched')) return;
    tracked[id] = 1;
    if (root.clTrack) root.clTrack('calculator_use', Object.assign({ calculator: id }, params));
  }
  function bandTable(r) {
    var rows = r.rows.map(function (b) {
      return '<tr><td>' + fmt(b.from) + ' to ' + fmt(b.to) + '</td><td>' + b.rate + '%</td><td>' + fmt(b.tax) + '</td></tr>';
    }).join('');
    return '<div class="tbl" tabindex="0"><table><thead><tr><th>Part of the price</th><th>Rate</th><th>Tax</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function renderTax(f, out) {
    var nation = f.getAttribute('data-nation') || val(f, 'nation') || 'england';
    var price = money(val(f, 'price'));
    var buyer = val(f, 'buyer') || 'moving';
    if (price === null || price === 0) { out.innerHTML = '<p class="muted">Enter the purchase price to see the tax.</p>'; return; }
    var r = tax(R, nation, price, { buyer: buyer, nonres: !!val(f, 'nonres') });
    var h = '<p class="calc-big">' + fmt(r.tax) + '</p><p class="calc-sub">' + esc(TAXNAME[nation]) + ' on a ' + fmt(price) + ' home in ' + NATION[nation] +
      (price ? ' · effective rate ' + (r.tax / price * 100).toFixed(2) + '%' : '') + '</p>';
    if (nation === 'scotland' && r.ads) h += '<p>LBTT ' + fmt(r.lbtt) + ' plus Additional Dwelling Supplement ' + fmt(r.ads) + ' (' + R.lbtt.ads_pct + '% of the price).</p>';
    if (r.notes.indexOf('ftb_lost') >= 0) h += '<p class="calc-note">First-time buyer relief does not apply above ' + fmt(R.sdlt.ftb_max) + ', so the standard rates apply to the whole price.</p>';
    if (r.notes.indexOf('no_ftb') >= 0) h += '<p class="calc-note">Wales has no first-time buyer relief, so the main rates apply.</p>';
    if (buyer === 'ftb' && r.standard > r.tax) h += '<p>First-time buyer relief saves you ' + fmt(r.standard - r.tax) + ' compared with the standard rates.</p>';
    if (buyer === 'additional' && r.tax > r.standard) h += '<p>That is ' + fmt(r.tax - r.standard) + ' more than a buyer replacing their main home would pay.</p>';
    if (r.rows.length) h += bandTable(r);
    out.innerHTML = h;
    track(f, { nation: nation, buyer_type: buyer });
  }

  function renderCompare(f, out) {
    var price = money(val(f, 'price'));
    var buyer = val(f, 'buyer') || 'moving';
    if (!price) { out.innerHTML = '<p class="muted">Enter the purchase price to compare.</p>'; return; }
    var cards = [['england', 'England and Northern Ireland', '/tools/stamp-duty-calculator-england/'], ['scotland', 'Scotland', '/tools/stamp-duty-calculator-scotland/'], ['wales', 'Wales', '/tools/stamp-duty-calculator-wales/']].map(function (n) {
      var r = tax(R, n[0], price, { buyer: buyer });
      return '<div class="calc-card"><p class="eyebrow">' + n[1] + '</p><p class="calc-big">' + fmt(r.tax) + '</p><p class="calc-sub">' + TAXNAME[n[0]] + '</p><a href="' + n[2] + '">See the working</a></div>';
    }).join('');
    out.innerHTML = '<div class="calc-cards">' + cards + '</div>' + (buyer === 'ftb' ? '<p class="calc-note">Wales has no first-time buyer relief. England and Northern Ireland give no relief above ' + fmt(R.sdlt.ftb_max) + '.</p>' : '');
    track(f, { nation: 'uk', buyer_type: buyer });
  }

  function renderLand(f, out) {
    var nation = val(f, 'nation') || 'england';
    var type = val(f, 'type') || 'buy';
    var method = val(f, 'method') || 'portal';
    var value = money(val(f, 'price'));
    f.querySelectorAll('[data-show]').forEach(function (el) {
      el.hidden = el.getAttribute('data-show').split(' ').indexOf(nation) < 0;
    });
    var gift = f.querySelector('option[value="gift"]');
    if (gift) { gift.disabled = nation !== 'england'; if (gift.disabled && type === 'gift') { f.elements.type.value = type = 'buy'; } }
    if (!value && !(type === 'mortgage' && nation !== 'england')) { out.innerHTML = '<p class="muted">Enter the ' + (type === 'mortgage' ? 'mortgage amount' : 'price or value') + '.</p>'; return; }
    var fee, label, src;
    if (nation === 'scotland') {
      fee = type === 'mortgage' ? R.ros.security : ros(R, value);
      label = type === 'mortgage' ? 'Registers of Scotland fee to register a standard security (per title sheet)' : 'Registers of Scotland fee to register the disposition (Table 1, on the price or value, whichever is greater)';
      src = R.ros.sources[0];
    } else if (nation === 'ni') {
      var m = method === 'post' ? 'paper' : 'electronic';
      fee = type === 'mortgage' ? R.lrni.charge[m === 'paper' ? 0 : 1] : lrni(R, value, { method: m });
      label = (type === 'mortgage' ? 'Land Registry NI fee to register a charge' : 'Land Registry NI fee to register a transfer') + (m === 'paper' ? ' (paper)' : ' (electronic lodgement)');
      src = R.lrni.sources[0];
    } else {
      var scale = type === 'buy' ? 1 : 2;
      fee = hmlr(R, value, { scale: scale, method: method });
      label = 'HM Land Registry Scale ' + scale + ' fee' + (method === 'post' ? ' (applying by post)' : ' (applying through the portal or Business Gateway)');
      src = R.hmlr.sources[0];
    }
    out.innerHTML = '<p class="calc-big">' + fmt(fee) + '</p><p class="calc-sub">' + esc(label) + '</p><p class="small">Source: <a href="' + src[1] + '" rel="noopener">' + esc(src[0]) + '</a></p>';
    track(f, { nation: nation, buyer_type: type });
  }

  function renderConvey(f, out) {
    var nation = val(f, 'nation') || 'england';
    var tx = val(f, 'transaction') || 'buy';
    var method = val(f, 'method') || 'portal';
    var buyer = val(f, 'buyer') || 'moving';
    f.querySelectorAll('[data-show]').forEach(function (el) {
      var parts = el.getAttribute('data-show').split(' ');
      var ok = parts.every(function (p) {
        if (p === 'buying') return tx !== 'sell';
        if (p === 'selling') return tx !== 'buy';
        if (p === 'mortgage') return !!val(f, 'mortgage');
        if (p === 'ew-mortgage') return !!val(f, 'mortgage') && (nation === 'england' || nation === 'wales');
        if (p.indexOf('n:') === 0) return p.slice(2).split(',').indexOf(nation) >= 0;
        return true;
      });
      el.hidden = !ok;
    });
    var price = money(val(f, 'price')), sale = money(val(f, 'sale'));
    var lines = [], official = 0;
    var add = function (label, amount, note) { lines.push([label, amount, note || '']); official += amount; };
    var regNation = nation === 'wales' ? 'england' : nation;
    if (tx !== 'sell') {
      if (!price) { out.innerHTML = '<p class="muted">Enter the price of the home you are buying.</p>'; return; }
      var t = tax(R, nation, price, { buyer: buyer, nonres: !!val(f, 'nonres') });
      add(TAXNAME[nation] + (t.ads ? ' (including ' + fmt(t.ads) + ' ADS)' : ''), t.tax, 'Same whichever firm you use');
      var reg = regFee(R, regNation, price, method);
      add(nation === 'scotland' ? 'Registers of Scotland registration fee' : nation === 'ni' ? 'Land Registry NI registration fee' : 'HM Land Registry fee (Scale 1)', reg,
        nation === 'scotland' ? '' : (method === 'post' ? 'Applying on paper or by post' : 'Applying online'));
      if (val(f, 'mortgage')) {
        var loan = money(val(f, 'loan'));
        if (regNation === 'england') {
          if (loan) add('HM Land Registry fee to register the mortgage (Scale 2)', chargeFee(R, 'england', loan, method), 'Ask your solicitor if this applies');
        } else add(nation === 'scotland' ? 'Registers of Scotland fee for the standard security' : 'Land Registry NI fee to register the charge', chargeFee(R, nation, 0, method), '');
      }
    }
    if (tx !== 'buy' && val(f, 'discharge')) {
      if (nation === 'scotland') add('Registers of Scotland fee to discharge your mortgage', val(f, 'digital') ? R.ros.discharge_digital : R.ros.discharge, val(f, 'digital') ? 'Digital discharge service' : '');
      else if (nation === 'ni') add('Land Registry NI fee to release your mortgage', R.lrni.release, '');
    }
    var legal = 0, quoted = 0, mine = [];
    [['legal_buy', 'Legal fee for the purchase', 'buying'], ['legal_sell', 'Legal fee for the sale', 'selling']].forEach(function (x) {
      var el = f.elements[x[0]];
      if (!el || el.closest('[hidden]')) return;
      var v = money(el.value);
      if (v) { legal += v; mine.push([x[1] + ' (from your quote)', v]); }
    });
    var vat = Math.round(legal * R.vat_pct) / 100;
    if (legal) mine.push(['VAT at ' + R.vat_pct + '% on the legal fee', vat]);
    var other = money(val(f, 'other'));
    if (other) { quoted = other; mine.push(['Searches and other items from your quote', other]); }
    var row = function (l) { return '<tr><td>' + esc(l[0]) + (l[2] ? '<br><span class="small muted">' + esc(l[2]) + '</span>' : '') + '</td><td>' + fmt(l[1]) + '</td></tr>'; };
    var h = '<h3>Official costs</h3><div class="tbl" tabindex="0"><table><tbody>' + (lines.length ? lines.map(row).join('') : '<tr><td>No official tax or registration fee to show for a sale in this nation.</td><td>£0</td></tr>') +
      '<tr><th>Official costs total</th><th>' + fmt(official) + '</th></tr></tbody></table></div>';
    if (mine.length) {
      var yours = legal + vat + quoted;
      h += '<h3>From your quote</h3><div class="tbl" tabindex="0"><table><tbody>' + mine.map(row).join('') + '<tr><th>Quote total</th><th>' + fmt(yours) + '</th></tr></tbody></table></div>' +
        '<p class="calc-big">' + fmt(official + yours) + '</p><p class="calc-sub">Estimated total: official costs plus the figures you entered from your quote</p>';
    } else {
      h += '<p class="calc-note">Add the legal fee from your quote to see your total. We do not fill in a typical legal fee: firms set their own, so compare real quotes.</p>';
    }
    out.innerHTML = h;
    track(f, { nation: nation, buyer_type: tx === 'sell' ? 'selling' : buyer });
  }

  var RENDER = { tax: renderTax, compare: renderCompare, land: renderLand, convey: renderConvey };
  function init() {
    if (!R) return;
    document.querySelectorAll('form[data-calc]').forEach(function (f) {
      var out = document.getElementById(f.getAttribute('data-out'));
      var fn = RENDER[f.getAttribute('data-kind')];
      if (!out || !fn) return;
      var run = function () { try { fn(f, out); } catch (err) { out.innerHTML = '<p class="calc-note">Sorry, something went wrong with this calculator.</p>'; } };
      f.addEventListener('submit', function (ev) { ev.preventDefault(); f.setAttribute('data-touched', '1'); run(); });
      f.addEventListener('input', function () { f.setAttribute('data-touched', '1'); run(); });
      f.addEventListener('change', function () { f.setAttribute('data-touched', '1'); run(); });
      f.classList.add('calc-live');
      run();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
