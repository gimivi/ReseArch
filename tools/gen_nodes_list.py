#!/usr/bin/env python3
"""
Genera _doc/fle-nodi-elenco.md: l'elenco di tutti i nodi dei flow letti dal codice (tools/fle_nodes_lib.py),
raggruppati per famiglia, con una riga di descrizione e il file. Non si modifica a mano: si rigenera.

Uso (dalla cartella del repository):   python tools/gen_nodes_list.py
Da lanciare dopo ogni modifica dei nodi, insieme a tools/check_help.py e prima del Rebuild.
"""
import datetime as dt
import os
import re
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fle_nodes_lib as L  # noqa: E402

OUT = os.path.join(L.ROOT, '_doc', 'fle-nodi-elenco.md')


def short(desc, limit=170):
    if not desc:
        return '*(descrizione nella scheda dell\'editor)*'
    d = desc.replace('|', '\\|')
    m = re.match(r'(.+?[.!?])(\s|$)', d)
    d = m.group(1) if m and len(m.group(1)) >= 40 else d
    return d if len(d) <= limit else d[:limit].rsplit(' ', 1)[0] + ' …'


def main():
    nodes = L.collect()
    fam = defaultdict(list)
    for t, n in nodes.items():
        p = t.split('/')
        key = '/'.join(p[:2]) if len(p) > 2 else p[0]
        fam[key].append(n)
    tops = defaultdict(list)
    for key in fam:
        tops[key.split('/')[0]].append(key)
    out = [
        '# Nodi dei flow — elenco generato',
        '',
        f'> **Generato da `tools/gen_nodes_list.py` il {dt.date.today().isoformat()}: non modificare a mano.**',
        f'> {len(nodes)} nodi, letti dal codice (`app/`); «°» = nodo originale di LiteGraph. Porte, formati e proprietà:',
        '> pannello «Help nodo selezionato» dell\'editor, o `node_get` via MCP. Regole comuni dei nodi:',
        '> [module-fle-architettura.md](module-fle-architettura.md). Guide per gli utenti: `install/help/help-nodes-*.html`.',
        '',
        '| Famiglia | Nodi |',
        '|---|---|',
    ]
    for top in sorted(tops):
        out.append(f'| [{top}](#{top.lower().replace(" ", "-")}) | {sum(len(fam[k]) for k in tops[top])} |')
    for top in sorted(tops):
        out += ['', f'## {top}']
        for key in sorted(tops[top]):
            files = sorted({n['file'] for n in fam[key]})
            out += ['', f'### {key}' if key != top else f'### {top} (radice)', '',
                    'File: ' + ', '.join(f'`{f}`' for f in files), '',
                    '| Nodo | Cosa fa |', '|---|---|']
            for n in sorted(fam[key], key=lambda x: x['type']):
                mark = ' °' if n['native'] else ''
                out.append(f"| `{n['type']}`{mark} | {short(n['desc'])} |")
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(out) + '\n')
    print(f'scritto {os.path.relpath(OUT, L.ROOT)}: {len(nodes)} nodi in {len(fam)} gruppi')


if __name__ == '__main__':
    main()
