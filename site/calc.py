"""Python twin of site/calc.js, used at build time for the static tables and answers on the
calculator pages. Both read site/rates.json and are checked against tests/calc_vectors.json."""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
R = json.loads((ROOT / 'site' / 'rates.json').read_text())


def banded(price, bands, add_pp=0):
    lo, total, rows = 0, 0, []
    for hi, rate in bands:
        hi = float('inf') if hi is None else hi
        rate = rate + add_pp
        if price > lo:
            slice_ = min(price, hi) - lo
            milli = round(slice_ * round(rate * 10))
            rows.append((lo, min(price, hi), rate, milli / 1000))
            total += milli
        lo = hi
    return {'tax': int(total / 10 + 0.5) / 100, 'rows': rows}


def lookup(value, table, col):
    for row in table:
        if row[0] is None or value <= row[0]:
            return row[col]


def sdlt(price, buyer='moving', nonres=False):
    S = R['sdlt']
    add = S['nonres_pp'] if nonres else 0
    if buyer == 'additional' and price >= S['additional_min']:
        add += S['additional_pp']
    ftb_ok = buyer == 'ftb' and price <= S['ftb_max']
    return banded(price, S['ftb'] if ftb_ok else S['standard'], add)


def lbtt(price, buyer='moving'):
    L = R['lbtt']
    r = banded(price, L['ftb'] if buyer == 'ftb' else L['standard'])
    r['ads'] = round(price * L['ads_pct']) / 100 if buyer == 'additional' and price >= L['ads_min'] else 0
    r['tax'] = round(r['tax'] + r['ads'], 2)
    return r


def ltt(price, buyer='moving'):
    return banded(price, R['ltt']['higher'] if buyer == 'additional' else R['ltt']['main'])


def hmlr(value, scale=1, method='portal'):
    return lookup(value, R['hmlr']['scale2' if scale == 2 else 'scale1'], 1 if method == 'post' else 2)


def ros(value):
    return lookup(value, R['ros']['table1'], 1)


def lrni(value, method='electronic'):
    return lookup(value, R['lrni']['scale'], 1 if method == 'paper' else 2)


def check_vectors():
    vectors = json.loads((ROOT / 'tests' / 'calc_vectors.json').read_text())
    bad = []
    for v in vectors:
        o = v['opts']
        p = v['price']
        got = {'sdlt': lambda: sdlt(p, o.get('buyer', 'moving'), o.get('nonres', False))['tax'],
               'lbtt': lambda: lbtt(p, o.get('buyer', 'moving'))['tax'],
               'ltt': lambda: ltt(p, o.get('buyer', 'moving'))['tax'],
               'hmlr': lambda: hmlr(p, o.get('scale', 1), o.get('method', 'portal')),
               'ros': lambda: ros(p),
               'lrni': lambda: lrni(p, o.get('method', 'electronic'))}[v['fn']]()
        if abs(got - v['expect']) > 0.001:
            bad.append(f"{v['case']}: got {got}, expected {v['expect']}")
    return len(vectors), bad


if __name__ == '__main__':
    n, bad = check_vectors()
    print(n, 'vectors', 'FAIL' if bad else 'ok', *bad, sep='\n')
