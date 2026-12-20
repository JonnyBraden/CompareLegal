"""Calculator pages under /tools/: stamp duty for each nation, a UK comparison, a conveyancing
total-cost estimate and a Land Registry fee calculator. The working is done in the browser by
site/calc.js; this module renders the static page around it (so search engines and visitors
without JavaScript still get the rates, worked examples and quick-reference tables)."""
import datetime as dt
import json

import calc

R = calc.R
CHECKED = R['checked']
# Sitemap lastmod for calculator pages. Bump when the page copy or links change.
TOOLS_DATE = '2026-12-20'


def gbp(n):
    if abs(n - round(n)) < 0.005:
        return f'£{round(n):,}'
    return f'£{n:,.2f}'


def nice(d):
    d = dt.date.fromisoformat(d)
    return f'{d.day} {d:%B %Y}'


def band_label(lo, hi):
    if hi is None:
        return f'Above {gbp(lo)}'
    return f'{gbp(lo + (1 if lo else 0))} to {gbp(hi)}' if lo else f'Up to {gbp(hi)}'


def rate_rows(bands):
    out, lo = [], 0
    for hi, rate in bands:
        out.append((band_label(lo, hi), f'{rate:g}%'))
        lo = hi
    return out


def table(head, rows, cls=''):
    th = ''.join(f'<th>{h}</th>' for h in head)
    tb = ''.join('<tr>' + ''.join(f'<td>{c}</td>' for c in r) + '</tr>' for r in rows)
    return f'<div class="tbl{(" " + cls) if cls else ""}" tabindex="0"><table><thead><tr>{th}</tr></thead><tbody>{tb}</tbody></table></div>'


PRICES = list(range(100000, 1000001, 50000))


def sources_html(keys, e):
    links = []
    for k in keys:
        for label, url in R[k]['sources']:
            links.append(f'<a href="{e(url)}" rel="noopener">{e(label)}</a>')
    return f'<p class="sources"><b>Rates checked {nice(CHECKED)}.</b> Source{"s" if len(links) > 1 else ""}: ' + '; '.join(links) + '.</p>'


# ------------------------------------------------------------------ form pieces
def price_input(label='Purchase price', name='price', value='300,000', show=''):
    sh = f' data-show="{show}"' if show else ''
    return f'<label class="field"{sh}><span>{label}</span><span class="money"><b>£</b><input name="{name}" inputmode="numeric" enterkeyhint="done" autocomplete="off" value="{value}"></span></label>'


def radios(name, opts, legend, show=''):
    sh = f' data-show="{show}"' if show else ''
    items = ''.join(f'<label class="opt"><input type="radio" name="{name}" value="{v}"{" checked" if i == 0 else ""}> <span>{t}</span></label>' for i, (v, t) in enumerate(opts))
    return f'<fieldset class="field"{sh}><legend>{legend}</legend>{items}</fieldset>'


def check(name, text, show=''):
    sh = f' data-show="{show}"' if show else ''
    return f'<label class="opt"{sh}><input type="checkbox" name="{name}"> <span>{text}</span></label>'


def select(name, opts, label):
    o = ''.join(f'<option value="{v}">{t}</option>' for v, t in opts)
    return f'<label class="field"><span>{label}</span><select name="{name}">{o}</select></label>'


BUYERS = [('moving', 'Moving home or buying my only home'), ('ftb', 'First-time buyer'), ('additional', 'Buying an additional property (second home or buy-to-let)')]


def calc_block(tid, kind, fields, initial, nation=None):
    na = f' data-nation="{nation}"' if nation else ''
    return f'''<section class="band"><div class="wrap calcgrid">
  <form class="calc" data-calc="{tid}" data-kind="{kind}" data-out="out-{tid}"{na} novalidate>
    {fields}
    <button class="btn" type="submit">Calculate</button>
    <p class="small muted">Works in your browser. Nothing you type is sent to us.</p>
  </form>
  <div class="calc-out" id="out-{tid}" aria-live="polite">{initial}<noscript><p class="calc-note">The calculator needs JavaScript. The rates and worked examples below show the same working.</p></noscript></div>
</div></section>'''


# ------------------------------------------------------------------ content per tool
def tax_ref_rows(fn, cols):
    return [[gbp(p)] + [gbp(fn(p, c)) for c in cols] for p in PRICES]


def pages():
    S, L, W = R['sdlt'], R['lbtt'], R['ltt']
    sd = lambda p, b='moving': calc.sdlt(p, b)['tax']
    lb = lambda p, b='moving': calc.lbtt(p, b)['tax']
    lt = lambda p, b='moving': calc.ltt(p, b)['tax']
    eng_rates = table(['Part of the price', 'Standard rate', 'Additional property', 'Non-UK resident'],
                      [(a, b, f'{x + S["additional_pp"]:g}%', f'{x + S["nonres_pp"]:g}%') for (a, b), (_, x) in zip(rate_rows(S['standard']), S['standard'])])
    ftb_rates = table(['Part of the price (first-time buyers, price up to £500,000)', 'Rate'], rate_rows(S['ftb']))
    eng_ref = table(['Price', 'Moving home', 'First-time buyer', 'Additional property'], tax_ref_rows(sd, ['moving', 'ftb', 'additional']))
    eng_answer = f'Stamp Duty Land Tax on a £300,000 home is {gbp(sd(300000))} if you are moving home, {gbp(sd(300000, "ftb"))} for a first-time buyer and {gbp(sd(300000, "additional"))} if it is an additional property such as a second home or buy-to-let.'
    eng_faqs = [
        ('Do first-time buyers pay stamp duty in England?', 'First-time buyers pay no Stamp Duty Land Tax on the first £300,000 and 5% on the part from £300,001 to £500,000. If the price is over £500,000, first-time buyer relief does not apply and the standard rates are charged on the whole price.'),
        ('How much stamp duty is there on a second home?', f'If you will own more than one residential property worth £40,000 or more at the end of the day of purchase, and you are not replacing your main home, the higher rates apply: 5 percentage points on top of each band. On a £300,000 purchase that is {gbp(sd(300000, "additional"))}, compared with {gbp(sd(300000))} at the standard rates.'),
        ('Can I get the extra second-home stamp duty back?', 'If you sell or give away your previous main home within 3 years of buying your new one, you can ask HMRC for a refund of the extra tax paid at the higher rates.'),
        ('Is stamp duty charged on the whole price?', 'No. Each rate applies only to the part of the price within that band, so on a £295,000 home you pay nothing on the first £125,000, 2% on the next £125,000 and 5% on the last £45,000: £4,750 in total.'),
        ('What do non-UK residents pay?', 'Buyers who are not resident in the UK pay an extra 2 percentage points on each band. This applies in England and Northern Ireland and is added on top of the higher rates for additional properties where both apply.'),
        ('When is stamp duty paid?', 'The Stamp Duty Land Tax return must be sent to HMRC within 14 days of the effective date of the purchase, usually completion, and the tax paid then. Most buyers have their solicitor or conveyancer file the return for them.'),
    ]
    sco_rates = table(['Part of the price', 'Standard rate', 'First-time buyer'],
                      [(a, b, f'{f:g}%') for (a, b), (_, f) in zip(rate_rows(L['standard']), L['ftb'])])
    sco_rates_note = '<p>For first-time buyers the nil-rate band runs to £175,000 instead of £145,000, so the 2% band covers £175,001 to £250,000. The other bands are the same.</p>'
    sco_ref = table(['Price', 'Moving home', 'First-time buyer', 'Additional property (with ADS)'], tax_ref_rows(lb, ['moving', 'ftb', 'additional']))
    sco_answer = f'LBTT on a £300,000 home in Scotland is {gbp(lb(300000))} if you are moving home, {gbp(lb(300000, "ftb"))} for a first-time buyer and {gbp(lb(300000, "additional"))} with the 8% Additional Dwelling Supplement on a second home or buy-to-let.'
    sco_faqs = [
        ('Is there stamp duty in Scotland?', 'No. Scotland has Land and Buildings Transaction Tax (LBTT), collected by Revenue Scotland, instead of Stamp Duty Land Tax. It works the same way, with a rate for each slice of the price, but the bands are different.'),
        ('Do first-time buyers pay LBTT?', 'First-time buyers get a higher nil-rate band: £175,000 instead of £145,000. That saves up to £600. There is no price cap, so the relief applies at any price.'),
        ('What is the Additional Dwelling Supplement?', 'The Additional Dwelling Supplement (ADS) is 8% of the whole price on an additional home of £40,000 or more, such as a second home or buy-to-let, for contracts entered into on or after 5 December 2024. It is paid on top of LBTT.'),
        ('Can I avoid ADS if I am replacing my home?', 'ADS does not apply if you are replacing your main residence. If you buy the new home before selling the old one, you pay ADS and can claim it back if you sell the previous main residence within 36 months.'),
        ('When is the LBTT return due?', 'The return must be made within 30 days of the day after the effective date of the transaction, usually the date of entry, and the tax paid by then. A return is needed where the price is £40,000 or more, even if no tax is due.'),
    ]
    wal_rates = table(['Part of the price', 'Main residential rate'], rate_rows(W['main']))
    wal_hi = table(['Part of the price', 'Higher residential rate'], rate_rows(W['higher']))
    wal_ref = table(['Price', 'Main residential rates', 'Higher rates (additional property)'], tax_ref_rows(lt, ['moving', 'additional']))
    wal_answer = f'Land Transaction Tax on a £300,000 home in Wales is {gbp(lt(300000))} at the main residential rates and {gbp(lt(300000, "additional"))} at the higher rates for a second home or buy-to-let. Wales has no first-time buyer relief.'
    wal_faqs = [
        ('Is there stamp duty in Wales?', 'No. Since April 2018 Wales has had Land Transaction Tax (LTT), collected by the Welsh Revenue Authority, instead of Stamp Duty Land Tax.'),
        ('Do first-time buyers pay less LTT?', 'No. Wales has no first-time buyer relief. Everyone buying their only or main home pays the main residential rates, with nothing to pay on the first £225,000.'),
        ('What are the higher rates of LTT?', 'The higher residential rates usually apply to second homes and buy-to-let purchases. Since 11 December 2024 they start at 5% on the first £180,000 and rise to 17% above £1.5 million.'),
        ('How much LTT is there on a £280,000 home?', f'At the main residential rates: nothing on the first £225,000 and 6% on the remaining £55,000, which is {gbp(lt(280000))}.'),
    ]
    ni_ref = table(['Price', 'Moving home', 'First-time buyer', 'Additional property', 'Land Registry NI fee (electronic)'],
                   [[gbp(p), gbp(sd(p)), gbp(sd(p, 'ftb')), gbp(sd(p, 'additional')), gbp(calc.lrni(p))] for p in PRICES])
    ni_answer = f'Northern Ireland uses Stamp Duty Land Tax at the same rates as England. On a £250,000 home it is {gbp(sd(250000))} if you are moving home and {gbp(sd(250000, "ftb"))} for a first-time buyer, and the Land Registry NI fee to register the transfer is {gbp(calc.lrni(250000))} lodged electronically.'
    ni_faqs = [
        ('Does Northern Ireland have its own stamp duty?', 'No. Northern Ireland uses Stamp Duty Land Tax, collected by HMRC, at the same rates and with the same first-time buyer relief as England.'),
        ('Do first-time buyers pay stamp duty in Northern Ireland?', 'First-time buyers pay nothing on the first £300,000 and 5% on the part up to £500,000. Above £500,000 the relief does not apply.'),
        ('What is the Land Registry fee in Northern Ireland?', f'Land & Property Services charges by the value of the property under the Land Registry (Fees) Order (Northern Ireland) 2014. Over £250,000 the fee to register a transfer is £535, or £445 lodged electronically. Registering a mortgage charge is £110, or £90 electronically.'),
        ('Are Land Registry NI fees changing?', 'The Department of Finance has proposed a new Land Registry fees order. Until it takes effect, the 2014 scale shown here applies. We will update this page when the new fees start.'),
        ('When is stamp duty paid in Northern Ireland?', 'The same as in England: the return goes to HMRC within 14 days of the effective date of the purchase, usually completion, and the tax is paid then.'),
    ]
    uk_ref = table(['Price', 'England and NI (SDLT)', 'Scotland (LBTT)', 'Wales (LTT)'], [[gbp(p), gbp(sd(p)), gbp(lb(p)), gbp(lt(p))] for p in PRICES])
    uk_answer = f'On a £300,000 home bought by someone moving house, the tax is {gbp(sd(300000))} in England and Northern Ireland, {gbp(lb(300000))} in Scotland and {gbp(lt(300000))} in Wales.'
    uk_faqs = [
        ('Why is stamp duty different in Scotland and Wales?', 'Property tax on home purchases is devolved. England and Northern Ireland use Stamp Duty Land Tax, Scotland uses Land and Buildings Transaction Tax and Wales uses Land Transaction Tax, each with its own bands and reliefs.'),
        ('Which nation is cheapest for first-time buyers?', 'It depends on the price. England and Northern Ireland charge nothing up to £300,000 for first-time buyers but give no relief above £500,000. Scotland gives relief at any price but charges from £175,000. Wales has no first-time buyer relief, but nothing is due on the first £225,000.'),
        ('Which tax applies to my purchase?', 'The tax depends on where the property is, not where you live. A home in Scotland is charged LBTT and a home in Wales LTT, whoever buys it.'),
        ('Does this calculator cover Northern Ireland?', 'Yes. Northern Ireland uses Stamp Duty Land Tax at the same rates as England, including first-time buyer relief. The England and Northern Ireland column is the figure for a home in either nation.'),
    ]
    reg_note = lambda p: f'{gbp(calc.hmlr(p))} (England and Wales, online), {gbp(calc.ros(p))} (Scotland) and {gbp(calc.lrni(p))} (Northern Ireland, electronic)'
    conv_ref = table(['Price', 'England', 'Wales', 'Scotland', 'Northern Ireland'],
                     [[gbp(p), gbp(sd(p) + calc.hmlr(p)), gbp(lt(p) + calc.hmlr(p)), gbp(lb(p) + calc.ros(p)), gbp(sd(p) + calc.lrni(p))] for p in PRICES])
    conv_answer = f'The official costs of buying a £300,000 home, before any solicitor\'s fee, are {gbp(sd(300000) + calc.hmlr(300000))} in England, {gbp(lt(300000) + calc.hmlr(300000))} in Wales, {gbp(lb(300000) + calc.ros(300000))} in Scotland and {gbp(sd(300000) + calc.lrni(300000))} in Northern Ireland for someone moving home: the property tax plus the Land Registry fee. Add your solicitor\'s quote to see the full cost.'
    conv_faqs = [
        ('Which conveyancing costs are the same whichever firm I use?', 'Stamp duty (or LBTT or LTT) and the Land Registry fee are set by law, so they are the same whichever solicitor or conveyancer you instruct. The legal fee, and some extras such as searches and bank transfer fees, vary between firms.'),
        ('Is VAT charged on conveyancing fees?', 'VAT at 20% is added to the legal fee. Stamp duty and Land Registry fees have no VAT added. Some searches and other items include VAT, so use the figures as your quote shows them.'),
        ('Why does this calculator not show an average legal fee?', 'Firms set their own fees and they vary a lot by price, area and the work involved. A made-up average would be misleading, so we only use the figures you enter from a real quote. You can compare firms\' quoted totals on Compare Legal.'),
        ('Do sellers pay stamp duty?', 'No. Stamp duty, LBTT and LTT are paid by the buyer. A seller pays their own legal fee and, if they have a mortgage, the cost of paying it off; in Scotland and Northern Ireland there is a small official fee to remove the lender\'s security.'),
    ]
    lr_rows = []
    for p in PRICES[::2] + [1500000]:
        lr_rows.append([gbp(p), gbp(calc.hmlr(p)), gbp(calc.hmlr(p, method='post')), gbp(calc.ros(p)), gbp(calc.lrni(p)), gbp(calc.lrni(p, 'paper'))])
    lr_ref = table(['Price', 'England and Wales (portal)', 'England and Wales (post)', 'Scotland', 'NI (electronic)', 'NI (paper)'], lr_rows)
    hm1 = table(['Price or value', 'By post', 'Portal or Business Gateway'], [(band_label(lo, hi), gbp(a), gbp(b)) for (lo, (hi, a, b)) in zip([0] + [r[0] for r in R['hmlr']['scale1'][:-1]], R['hmlr']['scale1'])])
    hm2 = table(['Value or amount', 'By post', 'Portal (whole title)'], [(band_label(lo, hi), gbp(a), gbp(b)) for (lo, (hi, a, b)) in zip([0] + [r[0] for r in R['hmlr']['scale2'][:-1]], R['hmlr']['scale2'])])
    rost = table(['Price or value', 'Fee'], [(band_label(lo, hi), gbp(a)) for (lo, (hi, a)) in zip([0] + [r[0] for r in R['ros']['table1'][:-1]], R['ros']['table1'])])
    nit = table(['Value', 'Paper', 'Electronic lodgement'], [(band_label(lo, hi), gbp(a), gbp(b)) for (lo, (hi, a, b)) in zip([0] + [r[0] for r in R['lrni']['scale'][:-1]], R['lrni']['scale'])])
    lr_answer = f'The Land Registry fee on a £300,000 purchase is {reg_note(300000)}. Fees are set by each registry and are the same whichever solicitor you use.'
    lr_faqs = [
        ('What is the HM Land Registry fee on a £300,000 house?', f'In England and Wales, Scale 1 gives {gbp(calc.hmlr(300000))} when your solicitor applies through the portal or Business Gateway, or {gbp(calc.hmlr(300000, method="post"))} by post. The fee is based on the price including any VAT.'),
        ('Who pays the Land Registry fee?', 'The buyer. Your solicitor or conveyancer normally pays it when they register the purchase and includes it in their bill as a disbursement.'),
        ('What is HM Land Registry Scale 2?', 'Scale 2 covers applications that are not a sale for money, such as a transfer by gift and registering a mortgage. The fee is based on the value of the property or the amount of the mortgage.'),
        ('How much is the Registers of Scotland fee?', f'It is based on the price or value, whichever is greater: {gbp(calc.ros(300000))} up to £300,000 and {gbp(calc.ros(300001))} from £300,001 to £500,000. Registering a standard security (the mortgage) is £80 per title sheet.'),
        ('Are Land Registry NI fees changing?', 'The Department of Finance has proposed a new fees order. The 2014 scale shown here still applies until the new order takes effect.'),
    ]
    G = lambda *s: list(s)
    return [
        dict(id='sdlt-england', path='/tools/stamp-duty-calculator-england/', title='Stamp Duty Calculator England (SDLT, 2026)',
             h1='Stamp Duty calculator for England', short='Stamp Duty calculator: England',
             desc='Calculate Stamp Duty Land Tax on a home in England, with first-time buyer relief, second home and non-UK resident rates. Official bands, checked December 2026.',
             lede='Work out Stamp Duty Land Tax (SDLT) on a home in England, including first-time buyer relief, the higher rates for second homes and buy-to-let, and the surcharge for non-UK residents.',
             kind='tax', nation='england', area=['England'],
             fields=price_input() + radios('buyer', BUYERS, 'Who is buying?') + check('nonres', 'I am not resident in the UK (adds 2%)'),
             answer=eng_answer,
             explain=f'<h2>Stamp Duty rates in England</h2><p>Each rate applies only to the part of the price inside its band.</p>{eng_rates}<h3>First-time buyer rates</h3>{ftb_rates}<p>First-time buyer relief is lost entirely if the price is over £500,000. You count as a first-time buyer only if you, and anyone buying with you, have never owned a home anywhere in the world.</p><h2>Stamp Duty on common prices</h2>{eng_ref}',
             faqs=eng_faqs, sources=['sdlt'], guides=G('stamp-duty-sdlt-ltt-lbtt-compared', 'conveyancing-costs-england', 'first-time-buyer-conveyancing-costs'),
             tools=['lbtt-scotland', 'ltt-wales', 'conveyancing-cost', 'land-registry-fee']),
        dict(id='lbtt-scotland', path='/tools/stamp-duty-calculator-scotland/', title='Stamp Duty Calculator Scotland (LBTT, 2026)',
             h1='LBTT calculator for Scotland (Scottish stamp duty)', short='LBTT calculator: Scotland',
             desc='Calculate LBTT on a home in Scotland, with first-time buyer relief and the 8% Additional Dwelling Supplement for second homes. Official bands checked Dec 2026.',
             lede='Work out Land and Buildings Transaction Tax (LBTT), Scotland\'s version of stamp duty, including first-time buyer relief and the 8% Additional Dwelling Supplement on second homes and buy-to-let.',
             kind='tax', nation='scotland', area=['Scotland'],
             fields=price_input() + radios('buyer', [BUYERS[0], BUYERS[1], ('additional', 'Buying an additional property (ADS applies)')], 'Who is buying?'),
             answer=sco_answer,
             explain=f'<h2>LBTT rates in Scotland</h2><p>Each rate applies only to the part of the price inside its band.</p>{sco_rates}{sco_rates_note}<h3>Additional Dwelling Supplement</h3><p>ADS is {L["ads_pct"]}% of the whole price on an additional home of £40,000 or more, for contracts entered into on or after 5 December 2024, and is paid on top of LBTT.</p><h2>LBTT on common prices</h2>{sco_ref}',
             faqs=sco_faqs, sources=['lbtt'], guides=G('stamp-duty-sdlt-ltt-lbtt-compared', 'conveyancing-costs-scotland', 'buying-a-house-in-scotland-conveyancing'),
             tools=['sdlt-england', 'ltt-wales', 'conveyancing-cost', 'land-registry-fee']),
        dict(id='ltt-wales', path='/tools/stamp-duty-calculator-wales/', title='Stamp Duty Calculator Wales (LTT, 2026)',
             h1='Land Transaction Tax calculator for Wales (Welsh stamp duty)', short='LTT calculator: Wales',
             desc='Calculate Land Transaction Tax on a home in Wales, with the higher rates for second homes. Welsh stamp duty bands, checked on official sources in December 2026.',
             lede='Work out Land Transaction Tax (LTT), the Welsh version of stamp duty, at the main residential rates or the higher rates for second homes and buy-to-let.',
             kind='tax', nation='wales', area=['Wales'],
             fields=price_input() + radios('buyer', [('moving', 'Buying my only or main home (main rates)'), ('additional', 'Buying an additional property (higher rates)')], 'Which rates apply?'),
             answer=wal_answer,
             explain=f'<h2>LTT rates in Wales</h2><p>Each rate applies only to the part of the price inside its band. There is no first-time buyer relief in Wales.</p>{wal_rates}<h3>Higher residential rates (from 11 December 2024)</h3>{wal_hi}<h2>LTT on common prices</h2>{wal_ref}',
             faqs=wal_faqs, sources=['ltt'], guides=G('stamp-duty-sdlt-ltt-lbtt-compared', 'conveyancing-costs-wales', 'conveyancing-quote-explained-england-wales'),
             tools=['sdlt-england', 'lbtt-scotland', 'conveyancing-cost', 'land-registry-fee']),
        dict(id='sdlt-ni', path='/tools/stamp-duty-calculator-northern-ireland/', title='Stamp Duty Calculator Northern Ireland (2026)',
             h1='Stamp Duty calculator for Northern Ireland', short='Stamp Duty calculator: Northern Ireland',
             desc="Northern Ireland pays Stamp Duty Land Tax at England's rates. Work out yours with first-time buyer and second home rates, plus the Land Registry NI fee.",
             lede='Work out Stamp Duty Land Tax on a home in Northern Ireland, with first-time buyer relief and the higher rates for second homes, and see the Land Registry NI fee to register your purchase.',
             kind='tax', nation='ni', area=['Northern Ireland'],
             fields=price_input('Purchase price', value='250,000') + radios('buyer', BUYERS, 'Who is buying?') + check('nonres', 'I am not resident in the UK (adds 2%)'),
             answer=ni_answer,
             explain=f'<h2>Stamp Duty rates in Northern Ireland</h2><p>Northern Ireland uses the same Stamp Duty Land Tax bands as England.</p>{eng_rates}<h3>First-time buyer rates</h3>{ftb_rates}<h2>Land Registry NI fees</h2><p>Land &amp; Property Services charges a fee to register the transfer, set by the value of the property under the Land Registry (Fees) Order (Northern Ireland) 2014.</p>{nit}<h2>Stamp Duty and Land Registry fees on common prices</h2>{ni_ref}',
             faqs=ni_faqs, sources=['sdlt', 'lrni'], guides=G('conveyancing-costs-northern-ireland', 'conveyancing-solicitors-belfast', 'stamp-duty-sdlt-ltt-lbtt-compared'),
             tools=['sdlt-england', 'conveyancing-cost', 'land-registry-fee', 'stamp-duty-uk']),
        dict(id='stamp-duty-uk', path='/tools/stamp-duty-calculator/', title='Stamp Duty Calculator UK: England, Scotland, Wales, NI',
             h1='Stamp duty calculator: compare England, Scotland, Wales and Northern Ireland', short='Stamp duty calculator: UK',
             desc='Compare stamp duty on a home in England, Scotland, Wales or Northern Ireland: SDLT, LBTT or LTT, with first-time buyer and second home rates. Checked Dec 2026.',
             lede='See the tax on the same price in every UK nation: Stamp Duty Land Tax in England and Northern Ireland, LBTT in Scotland and Land Transaction Tax in Wales.',
             kind='compare', nation=None, area=['England', 'Scotland', 'Wales', 'Northern Ireland'],
             fields=price_input() + radios('buyer', BUYERS, 'Who is buying?'),
             answer=uk_answer,
             explain=f'<h2>Which tax applies where the home is</h2><p>The tax follows the property, not where you live. England and Northern Ireland charge Stamp Duty Land Tax to HMRC. Scotland charges Land and Buildings Transaction Tax to Revenue Scotland. Wales charges Land Transaction Tax to the Welsh Revenue Authority. Each tax uses its own bands, so the same price is not the same bill.</p><p>This page compares the three taxes at one price. For first-time buyer relief, second-home rates and the non-UK resident surcharge, use the calculator for that nation: <a href="/tools/stamp-duty-calculator-england/">England</a>, <a href="/tools/stamp-duty-calculator-scotland/">Scotland</a>, <a href="/tools/stamp-duty-calculator-wales/">Wales</a> or <a href="/tools/stamp-duty-calculator-northern-ireland/">Northern Ireland</a>.</p><h2>Stamp duty in each nation on common prices</h2><p>For someone moving home (standard rates). Use the nation calculators for first-time buyer and second home rates.</p>{uk_ref}',
             faqs=uk_faqs, sources=['sdlt', 'lbtt', 'ltt'], guides=G('stamp-duty-sdlt-ltt-lbtt-compared', 'first-time-buyer-conveyancing-costs', 'conveyancing-costs-england', 'conveyancing-costs-wales', 'conveyancing-costs-scotland', 'conveyancing-costs-northern-ireland'),
             tools=['sdlt-england', 'lbtt-scotland', 'ltt-wales', 'sdlt-ni']),
        dict(id='conveyancing-cost', path='/tools/conveyancing-cost-calculator/', title='Conveyancing Cost Calculator: Your Total Cost',
             h1='Conveyancing cost calculator: what you will pay in total', short='Conveyancing cost calculator',
             desc="Add your solicitor's quote to the official costs of buying a home: stamp duty, Land Registry fees and VAT. Covers England, Wales, Scotland and Northern Ireland.",
             lede='Add up the full cost of buying or selling a home: the property tax and Land Registry fee worked out from official rates, plus the legal fee and other items from your solicitor\'s quote, with VAT.',
             kind='convey', nation=None, area=['England', 'Wales', 'Scotland', 'Northern Ireland'],
             fields=select('nation', [('england', 'England'), ('wales', 'Wales'), ('scotland', 'Scotland'), ('ni', 'Northern Ireland')], 'Where is the property?')
             + select('transaction', [('buy', 'Buying'), ('sell', 'Selling'), ('both', 'Buying and selling')], 'Are you buying or selling?')
             + price_input('Price of the home you are buying', show='buying')
             + radios('buyer', BUYERS, 'Who is buying?', show='buying')
             + check('nonres', 'I am not resident in the UK (adds 2%)', show='buying n:england,ni')
             + check('mortgage', 'I am buying with a mortgage', show='buying')
             + price_input('Mortgage amount', name='loan', value='', show='buying ew-mortgage')
             + radios('method', [('portal', 'Online (portal or electronic lodgement)'), ('post', 'By post or on paper')], 'How your solicitor applies to the Land Registry', show='buying n:england,wales,ni')
             + check('discharge', 'I have a mortgage to pay off on the home I am selling', show='selling n:scotland,ni')
             + check('digital', 'My solicitor uses the digital discharge service', show='selling n:scotland')
             + price_input('Legal fee for the purchase, from your quote (before VAT)', name='legal_buy', value='', show='buying')
             + price_input('Legal fee for the sale, from your quote (before VAT)', name='legal_sell', value='', show='selling')
             + price_input('Searches and other items from your quote (as quoted)', name='other', value=''),
             answer=conv_answer,
             explain=f'<h2>What goes into the total</h2><ul><li><b>Property tax</b>: Stamp Duty Land Tax in England and Northern Ireland, LBTT in Scotland and Land Transaction Tax in Wales, from the official rates.</li><li><b>Land Registry fee</b>: HM Land Registry Scale 1 in England and Wales, the Registers of Scotland fee, or the Land Registry NI fee, from the official tables.</li><li><b>Your quote</b>: the legal fee you enter, VAT at 20% on it, and any searches or other items you enter. We never fill these in for you.</li></ul><h2>Official costs of buying, before legal fees</h2><p>Property tax plus the Land Registry fee for someone moving home (online or electronic Land Registry application).</p>{conv_ref}',
             faqs=conv_faqs, sources=['sdlt', 'lbtt', 'ltt', 'hmlr', 'ros', 'lrni'],
             guides=G('conveyancing-disbursements-explained', 'conveyancing-quote-explained-england-wales', 'conveyancing-costs-england', 'conveyancing-costs-scotland', 'conveyancing-costs-wales', 'conveyancing-costs-northern-ireland'),
             tools=['stamp-duty-uk', 'land-registry-fee', 'sdlt-england', 'lbtt-scotland']),
        dict(id='land-registry-fee', path='/tools/land-registry-fee-calculator/', title='Land Registry Fee Calculator: England, Wales, Scotland, NI',
             h1='Land Registry fee calculator for England, Wales, Scotland and Northern Ireland', short='Land Registry fee calculator',
             desc='Find the Land Registry fee on a purchase: HM Land Registry Scale 1 (England and Wales), Registers of Scotland fees and Land Registry NI fees. Checked Dec 2026.',
             lede='Find the fee to register a purchase, a gift or a mortgage with HM Land Registry in England and Wales, Registers of Scotland, or Land Registry NI.',
             kind='land', nation=None, area=['England', 'Wales', 'Scotland', 'Northern Ireland'],
             fields=select('nation', [('england', 'England and Wales'), ('scotland', 'Scotland'), ('ni', 'Northern Ireland')], 'Where is the property?')
             + select('type', [('buy', 'Buying (a sale for money)'), ('mortgage', 'Registering a mortgage'), ('gift', 'Transfer not for money, such as a gift (England and Wales)')], 'What is being registered?')
             + price_input('Price, value or mortgage amount')
             + radios('method', [('portal', 'Online (portal or electronic lodgement)'), ('post', 'By post or on paper')], 'How is the application made?', show='england ni'),
             answer=lr_answer,
             explain=f'<h2>HM Land Registry fees (England and Wales)</h2><h3>Scale 1: sales for money</h3>{hm1}<p>The fee is based on the price including any VAT.</p><h3>Scale 2: gifts, mortgages and other applications</h3>{hm2}<h2>Registers of Scotland fees</h2>{rost}<p>An extra £80 is charged for each additional title sheet. A standard security (mortgage) is £80 per title sheet, and discharging one is £80, or £60 through the digital discharge service.</p><h2>Land Registry NI fees</h2>{nit}<p>Registering a mortgage charge is £110, or £90 lodged electronically, and releasing a charge is £20.</p><h2>Land Registry fees on common prices</h2>{lr_ref}',
             faqs=lr_faqs, sources=['hmlr', 'ros', 'lrni'], guides=G('conveyancing-disbursements-explained', 'transfer-of-equity-solicitor-fees', 'conveyancing-costs-england', 'conveyancing-costs-wales', 'conveyancing-costs-scotland', 'conveyancing-costs-northern-ireland', 'remortgage-legal-fees'),
             tools=['conveyancing-cost', 'stamp-duty-uk', 'sdlt-england', 'lbtt-scotland']),
    ]


# Which tools each guide links to (shown in the guide's sidebar).
GUIDE_TOOLS = {
    'stamp-duty-sdlt-ltt-lbtt-compared': ['stamp-duty-uk', 'sdlt-england', 'lbtt-scotland', 'ltt-wales', 'sdlt-ni'],
    'conveyancing-costs-england': ['sdlt-england', 'conveyancing-cost', 'land-registry-fee'],
    'conveyancing-costs-wales': ['ltt-wales', 'conveyancing-cost', 'land-registry-fee'],
    'conveyancing-costs-scotland': ['lbtt-scotland', 'conveyancing-cost', 'land-registry-fee'],
    'conveyancing-costs-northern-ireland': ['sdlt-ni', 'conveyancing-cost', 'land-registry-fee'],
    'first-time-buyer-conveyancing-costs': ['sdlt-england', 'sdlt-ni', 'lbtt-scotland', 'ltt-wales', 'conveyancing-cost'],
    'conveyancing-disbursements-explained': ['conveyancing-cost', 'land-registry-fee'],
    'conveyancing-quote-explained-england-wales': ['conveyancing-cost', 'sdlt-england', 'ltt-wales', 'land-registry-fee'],
    'conveyancing-solicitors-belfast': ['sdlt-ni', 'conveyancing-cost', 'land-registry-fee'],
    'transfer-of-equity-solicitor-fees': ['land-registry-fee'],
    'buying-a-house-in-scotland-conveyancing': ['lbtt-scotland', 'conveyancing-cost', 'land-registry-fee'],
    'shared-ownership-and-new-build-conveyancing-costs': ['stamp-duty-uk', 'conveyancing-cost', 'land-registry-fee'],
    'remortgage-legal-fees': ['land-registry-fee'],
    'selling-a-house-solicitor-fees': ['conveyancing-cost'],
    'lease-extension-solicitor-fees': ['land-registry-fee'],
    'do-i-need-a-solicitor-to-sell-my-house-in-scotland': ['land-registry-fee', 'conveyancing-cost'],
    'online-conveyancing-vs-local-solicitor': ['conveyancing-cost', 'stamp-duty-uk'],
    'best-conveyancing-solicitors-england': ['sdlt-england', 'conveyancing-cost', 'land-registry-fee'],
    'best-conveyancing-solicitors-wales': ['ltt-wales', 'conveyancing-cost', 'land-registry-fee'],
    'best-conveyancing-solicitors-scotland': ['lbtt-scotland', 'conveyancing-cost', 'land-registry-fee'],
    'best-conveyancing-solicitors-northern-ireland': ['sdlt-ni', 'conveyancing-cost', 'land-registry-fee'],
    'how-long-does-conveyancing-take': ['conveyancing-cost', 'stamp-duty-uk'],
    'how-long-does-conveyancing-take-scotland': ['lbtt-scotland', 'conveyancing-cost'],
}

# Calculators that belong on a conveyancing service or nation hub.
HUB_TOOLS = {
    None: ['stamp-duty-uk', 'conveyancing-cost', 'land-registry-fee', 'sdlt-england', 'lbtt-scotland', 'ltt-wales', 'sdlt-ni'],
    'England': ['sdlt-england', 'conveyancing-cost', 'land-registry-fee'],
    'Wales': ['ltt-wales', 'conveyancing-cost', 'land-registry-fee'],
    'Scotland': ['lbtt-scotland', 'conveyancing-cost', 'land-registry-fee'],
    'Northern Ireland': ['sdlt-ni', 'conveyancing-cost', 'land-registry-fee'],
}


def tool_links_html(slug, e):
    by = {t['id']: t for t in pages()}
    ids = GUIDE_TOOLS.get(slug)
    if not ids:
        return ''
    items = ''.join(f'<li><a href="{by[i]["path"]}">{e(by[i]["short"])}</a></li>' for i in ids)
    return f'<div class="sidetools"><p class="eyebrow">Calculate it</p><ul>{items}</ul></div>'


def hub_calc_html(area, nation, e):
    """In-content calculator links for a conveyancing service or nation hub."""
    if area != 'conveyancing':
        return ''
    by = {t['id']: t for t in pages()}
    ids = HUB_TOOLS.get(nation)
    if not ids:
        return ''
    items = ''.join(f'<li><a href="{by[i]["path"]}">{e(by[i]["h1"])}</a></li>' for i in ids)
    if nation:
        heading = f'Work out the official costs in {nation}'
        intro = f'The legal fee differs between firms. Stamp duty or its equivalent, and the Land Registry fee, do not. Use the calculators for a home in {nation} before you compare quotes.'
    else:
        heading = 'Work out stamp duty, Land Registry fees and the total cost'
        intro = 'The tax and the Land Registry fee are set by law, so they are the same whichever firm you use. Work those figures out first, then compare the legal fee.'
    return f'''<section class="band"><div class="wrap narrow prose">
  <h2>{e(heading)}</h2>
  <p>{e(intro)}</p>
  <ul>{items}</ul>
</div></section>'''


def category_calc_html(e):
    by = {t['id']: t for t in pages()}
    ids = HUB_TOOLS[None]
    items = ''.join(f'<li><a href="{by[i]["path"]}">{e(by[i]["h1"])}</a></li>' for i in ids)
    return f'''<section class="band alt"><div class="wrap narrow prose">
  <h2>Calculators for the official costs</h2>
  <p>Stamp duty, LBTT, Land Transaction Tax and Land Registry fees do not change with the firm. Use a calculator for the nation where the home is, then compare conveyancing quotes on the legal total.</p>
  <ul>{items}</ul>
</div></section>'''


def build(sg):
    e = sg.e
    posts = {p['slug']: p for p in sg.load_posts()}
    all_tools = pages()
    by = {t['id']: t for t in all_tools}
    rates_js = '<script>window.CL_RATES=' + json.dumps(R, separators=(',', ':')).replace('</', '<\\/') + ';</script>'
    script = f'{rates_js}<script src="/assets/calc.js?v={sg.TODAY:%Y%m%d}" defer></script>'
    out = []
    for t in all_tools:
        crumbs = [('Home', '/'), ('Calculators', '/tools/'), (t['short'], t['path'])]
        guides = [posts[s] for s in t['guides'] if s in posts]
        missing = [s for s in t['guides'] if s not in posts]
        if missing:
            raise SystemExit(f'tools: {t["id"]} links to missing guides {missing}')
        guide_cards = ''.join(sg.post_card(p) for p in guides)
        guide_links = ', '.join(f'<a href="{p["url"]}">{e(p["short"])}</a>' for p in guides)
        related_prose = f'<p>For the legal fee and the rest of the bill, read {guide_links}.</p>' if guides else ''
        tool_cards = ''.join(f'<a class="card" href="{by[i]["path"]}"><p class="eyebrow">Calculator</p><h3>{e(by[i]["h1"])}</h3><p class="muted">{e(by[i]["lede"])}</p></a>' for i in t['tools'])
        initial = f'<p class="calc-sub">{e(t["answer"])}</p>'
        body = f'''<section class="pagehead"><div class="wrap narrow">
  {sg.crumbs_html(crumbs)}
  <h1>{e(t['h1'])}</h1>
  <p class="lede">{e(t['lede'])}</p>
  <p class="meta">Rates checked <time datetime="{CHECKED}">{nice(CHECKED)}</time> against official sources · Free, no sign-up</p>
</div></section>
{calc_block(t['id'], t['kind'], t['fields'], initial, t['nation'])}
<section class="band alt"><div class="wrap narrow prose">
  <div class="answer"><p class="eyebrow">Short answer</p><p>{e(t['answer'])}</p></div>
  {t['explain']}
  {related_prose}
  {sources_html(t['sources'], e)}
  <p class="disclaimer">This calculator gives an estimate from the official rates on the date shown. It is not tax or legal advice: reliefs and surcharges depend on your circumstances, so check with your solicitor or the official source before you rely on a figure.</p>
</div></section>
{sg.faq_band(t['faqs'])}
<section class="band"><div class="wrap">
  <div class="ctabox wide"><p class="eyebrow">Compare solicitors' fees</p><p><b>The tax and Land Registry fee are the same whichever firm you use. The legal fee is not.</b> Compare quoted totals, including VAT and disbursements, from firms across the UK.</p><a class="btn" href="/#results">Compare conveyancing fees</a></div>
  <h2 class="mt">Other calculators</h2><div class="grid">{tool_cards}</div>
  <h2 class="mt">Related guides</h2><div class="grid">{guide_cards}</div>
</div></section>
{script}'''
        ld = [sg.crumbs_ld(crumbs), {
            '@context': 'https://schema.org', '@type': 'WebApplication', 'name': t['h1'], 'url': sg.BASE + t['path'],
            'description': t['desc'], 'applicationCategory': 'FinanceApplication', 'operatingSystem': 'Any',
            'browserRequirements': 'Requires JavaScript', 'inLanguage': 'en-GB', 'isAccessibleForFree': True,
            'offers': {'@type': 'Offer', 'price': '0', 'priceCurrency': 'GBP'},
            'areaServed': [{'@type': 'Place', 'name': n} for n in t['area']],
            'publisher': {'@id': sg.ORG_ID}, 'dateModified': CHECKED}, sg.faq_ld(t['faqs'])]
        sg.write(t['path'], sg.shell(title=t['title'], desc=t['desc'], path=t['path'], body=body, ld=ld, active='tools'))
        out.append((t['path'], True, TOOLS_DATE))
    # index
    cards = ''.join(f'<a class="card" href="{t["path"]}"><p class="eyebrow">Calculator</p><h2>{e(t["h1"])}</h2><p class="muted">{e(t["lede"])}</p></a>' for t in all_tools)
    crumbs = [('Home', '/'), ('Calculators', '/tools/')]
    body = f'''<section class="pagehead"><div class="wrap narrow">
  {sg.crumbs_html(crumbs)}
  <h1>Stamp duty and conveyancing cost calculators</h1>
  <p class="lede">Free calculators for the official costs of buying a home in England, Wales, Scotland and Northern Ireland: stamp duty, LBTT and LTT, Land Registry fees, and your total conveyancing cost.</p>
  <p class="meta">Rates checked <time datetime="{CHECKED}">{nice(CHECKED)}</time> against GOV.UK, Revenue Scotland, the Welsh Government, HM Land Registry, Registers of Scotland and legislation.gov.uk.</p>
</div></section>
<section class="band"><div class="wrap"><div class="grid">{cards}</div></div></section>'''
    ld = [sg.crumbs_ld(crumbs), {'@context': 'https://schema.org', '@type': 'CollectionPage', 'name': 'Stamp duty and conveyancing cost calculators',
                                 'url': sg.BASE + '/tools/', 'inLanguage': 'en-GB', 'publisher': {'@id': sg.ORG_ID},
                                 'hasPart': [{'@type': 'WebApplication', 'name': t['h1'], 'url': sg.BASE + t['path']} for t in all_tools]}]
    sg.write('/tools/', sg.shell(title='Stamp Duty and Conveyancing Cost Calculators', path='/tools/', body=body, ld=ld, active='tools',
                                 desc='Free UK property calculators: stamp duty for England, Scotland, Wales and Northern Ireland, total conveyancing cost and Land Registry fees, from official rates.'))
    out.append(('/tools/', True, TOOLS_DATE))
    return out


def llms_lines(base):
    return ['', '## Calculators'] + [f'- [{t["h1"]}]({base}{t["path"]}): {t["desc"]}' for t in pages()]
