"""Genera il catalogo dei nodi per il kit dei modelli AI esterni (_doc/kit-ai/catalogo-nodi.md).

Fonte: esportazione JSON della tabella fle_node_catalog (database della piattaforma), fatta da phpMyAdmin
(Esporta → formato JSON) e salvata in _doc/kit-ai/fle_node_catalog.json. La tabella la riempie il Rebuild
(AI tools → Amministrazione): esportare dopo un Rebuild fatto da una pagina ricaricata.

Uso:
  python tools/gen_ai_kit.py                       tutte le famiglie, senza i nodi critici
  python tools/gen_ai_kit.py --families Flow,ReseArch,Params,HTM,ECH
  python tools/gen_ai_kit.py --with-critical       anche i nodi critici (codice, librerie, servizi, dispositivi)
"""
import os, json, sys, datetime
from collections import OrderedDict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KIT = os.path.join(ROOT, '_doc', 'kit-ai')
SRC = os.path.join(KIT, 'fle_node_catalog.json')
OUT = os.path.join(KIT, 'catalogo-nodi.md')

# come FV_CRITICAL_TYPES in api/flow_validation.php
CRITICAL = {'Script/Flexi', 'ReseArch/Expression/Formula', 'JSX/Script', 'HTM/Script',
            'ReseArch/Context/Library', 'ReseArch/Context/Service', 'ReseArch/Context/Device'}


def load_rows(path):
    data = json.load(open(path, encoding='utf-8'))
    if isinstance(data, dict):
        data = [data]
    rows = []
    for item in data:
        if isinstance(item, dict) and item.get('type') == 'table' and 'data' in item:
            rows += item['data']                     # formato phpMyAdmin
        elif isinstance(item, dict) and 'node_type' in item:
            rows.append(item)                        # elenco semplice di righe
    return rows


def port(p):
    name = p.get('name') or '·'
    t = p.get('type') or 'any'
    return f'{name}:{t}'


def render(rows, families, with_critical):
    byfam = OrderedDict()
    for r in sorted(rows, key=lambda r: r['node_type']):
        t = r['node_type']
        if not with_critical and t in CRITICAL:
            continue
        fam = t.split('/')[0]
        if families and fam not in families:
            continue
        try:
            card = json.loads(r['card']) if isinstance(r.get('card'), str) else (r.get('card') or {})
        except ValueError:
            card = {}
        byfam.setdefault(fam, []).append((t, r, card))
    n = sum(len(v) for v in byfam.values())
    out = [
        '# Catalogo dei nodi dei flow (per modelli AI esterni)',
        '',
        f'> Generato il {datetime.date.today()} da `tools/gen_ai_kit.py` (esportazione di `fle_node_catalog`). {n} nodi'
        + ('' if with_critical else ', senza i nodi critici') + '. Non modificare a mano.',
        '> Riga «in» = ingressi nell\'ordine, «out» = uscite nell\'ordine, `nome:tipo`; `·` = porta senza nome (usare `#n`, da 0).',
        '> «prop» = proprietà con il valore predefinito (si impostano in `properties`). Regole di collegamento in `kit-flow.md` §3.',
        '',
    ]
    for fam, items in byfam.items():
        out += [f'## {fam}', '']
        for t, r, card in items:
            desc = (card.get('description') or r.get('descr') or '').strip().replace('\n', ' ')
            out.append(f'**`{t}`** — {desc}')
            ins = card.get('inputs') or []
            outs = card.get('outputs') or []
            defaults = card.get('defaults') or {}
            if ins:
                out.append('- in: ' + ', '.join(port(p) for p in ins))
            if outs:
                out.append('- out: ' + ', '.join(port(p) for p in outs))
            if isinstance(defaults, dict) and defaults:
                out.append('- prop: ' + ', '.join(f'{k}={json.dumps(v, ensure_ascii=False)}' for k, v in defaults.items()))
            out.append('')
    return '\n'.join(out) + '\n', n


def main():
    if not os.path.exists(SRC):
        sys.exit(f'Manca {SRC}: esportare la tabella fle_node_catalog in JSON da phpMyAdmin e salvarla lì.')
    fams = None
    if '--families' in sys.argv:
        fams = set(sys.argv[sys.argv.index('--families') + 1].split(','))
    text, n = render(load_rows(SRC), fams, '--with-critical' in sys.argv)
    open(OUT, 'w', encoding='utf-8', newline='\n').write(text)
    print(f'{n} nodi scritti in _doc/kit-ai/catalogo-nodi.md')


if __name__ == '__main__':
    main()
