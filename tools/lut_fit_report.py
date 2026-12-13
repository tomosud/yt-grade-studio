"""tools/lut_fit_eval.js の結果 (.jsonl) を集計する。
  python tools/lut_fit_report.py <結果.jsonl> [<比べる結果.jsonl>]
ΔE (平均) の分布: 全体と、フォルダ (パック) ごとに 平均 / 中央 / 上位 5% / 最大。使った段と値の数。ずれの大きい 10 個。
2 つ目を渡すと、同じファイルについて前後を比べる"""
import json, sys, statistics as st


def load(p):
    return {r['file']: r for r in (json.loads(l) for l in open(p, encoding='utf-8') if l.strip())}


def dist(v):
    v = sorted(v)
    if not v:
        return '-'
    return f"n={len(v):4d} mean {st.mean(v):5.2f}  median {st.median(v):5.2f}  p95 {v[int(len(v) * 0.95) - 1 if len(v) > 1 else 0]:5.2f}  max {v[-1]:5.2f}"


def report(rows, title):
    print(f'== {title}')
    print('dE mean (per LUT):', dist([r['dE']['mean'] for r in rows.values()]))
    print('dE p95  (per LUT):', dist([r['dE']['p95'] for r in rows.values()]))
    print('dE max  (per LUT):', dist([r['dE']['max'] for r in rows.values()]))
    if all(r['dE'].get('nat') is not None for r in rows.values()):
        print('dE near-gray (per LUT):', dist([r['dE']['nat'] for r in rows.values()]))
    if all(r.get('C') for r in rows.values()):
        print('with curves, dE mean:', dist([r['C']['mean'] for r in rows.values()]), '| near-gray:', dist([r['C']['nat'] for r in rows.values()]))
    if all(r.get('grade') for r in rows.values()):
        g = {}
        for r in rows.values(): g[r['grade']] = g.get(r['grade'], 0) + 1
        print('grades:', g)
    stages = {}
    for r in rows.values():
        stages[r['stage']] = stages.get(r['stage'], 0) + 1
    print('stages:', stages, ' used values: mean', round(st.mean(r['used'] for r in rows.values()), 1), ' sec each', round(st.mean(r['sec'] for r in rows.values()), 2))
    packs = {}
    for f, r in rows.items():
        packs.setdefault(f.replace('/', '\\').split('\\')[0], []).append(r['dE']['mean'])
    for k in sorted(packs, key=lambda k: -st.mean(packs[k])):
        print(f'  {k[:34]:34s} {dist(packs[k])}')
    print('worst 10:')
    for f, r in sorted(rows.items(), key=lambda kv: -kv[1]['dE']['mean'])[:10]:
        print(f"  {r['dE']['mean']:5.1f} p95 {r['dE']['p95']:5.1f} max {r['dE']['max']:5.1f} {r['stage']} used {r['used']:2d}  {f}")


a = load(sys.argv[1])
report(a, sys.argv[1])
if len(sys.argv) > 2:
    b = load(sys.argv[2])
    report(b, sys.argv[2])
    both = [f for f in a if f in b]
    d = [b[f]['dE']['mean'] - a[f]['dE']['mean'] for f in both]
    print('first, same LUTs:  mean', dist([a[f]['dE']['mean'] for f in both]), '| near-gray', dist([a[f]['dE'].get('nat') or 0 for f in both]))
    print('second, same LUTs: mean', dist([b[f]['dE']['mean'] for f in both]), '| near-gray', dist([b[f]['dE'].get('nat') or 0 for f in both]))
    print(f'== change over {len(both)} LUTs (second - first): mean {st.mean(d):+.2f}, better {sum(x < -0.1 for x in d)}, worse {sum(x > 0.1 for x in d)}')
