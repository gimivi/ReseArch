#!/usr/bin/env python3
"""
Controllo delle guide HTML (install/help) prima del Rebuild dell'indice dell'Assistente.
Principio: _doc/audit-guide-help.md §6 — ogni modifica visibile aggiorna la sua guida nello stesso giro.

Uso (dalla cartella del repository):   python tools/check_help.py
Esce con 1 se trova problemi, 0 altrimenti. Non modifica nulla.

Controlli:
  1. nodi registrati nel codice (registerNodeType) che nessuna guida cita (nome intero, ultime parti del nome,
     o una famiglia scritta con l'asterisco, es. Maths/Operators/*);
  2. guide senza «Copre:» o «Aggiornata:» nel commento in testa;
  3. guide più vecchie dei file che coprono (data «Aggiornata:» contro la data di modifica dei file, anche non
     ancora nel commit);
  4. voci del menu ☰ (chiavi header.menu.* di lang/it.json) che nessuna guida nomina;
  5. guide senza la sezione «Guide rapide» (escluse le pagine di servizio);
  6. HTML non bilanciato (tag aperti e chiusi);
  7. guide non elencate in install/05_ReseArch_Help_Pages.sql (una nuova installazione non le avrebbe).
"""
import datetime as dt
import glob
import html
import json
import os
import re
import sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HELP = os.path.join(ROOT, 'install', 'help')
SERVICE = {'help-logo.html', 'help-tml-css.html', 'help-benvenuto-guest.html', 'help-app-elenco.html'}


def rel(p):
    return os.path.relpath(p, ROOT).replace('\\', '/')


def read(p):
    with open(p, encoding='utf-8', errors='ignore') as f:
        return f.read()


guides = sorted(glob.glob(os.path.join(HELP, 'help-*.html')))
texts = {os.path.basename(g): read(g) for g in guides}
alltxt = '\n'.join(texts.values())
plain = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', alltxt))).lower()
problems = 0


def section(title, items):
    global problems
    print(f'\n== {title}: {len(items)}')
    for it in items:
        print('   ' + it)
    problems += len(items)


# 1. nodi non citati (tutti i modi di registrazione: tools/fle_nodes_lib.py)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fle_nodes_lib  # noqa: E402
types = set(fle_nodes_lib.collect())


def cited(t):
    p = t.split('/')
    if any(c in alltxt for c in {t, '/'.join(p[1:]), '/'.join(p[-2:])}):
        return True
    return any('/'.join(p[:i]) + '/*' in alltxt or '/'.join(p[1:i]) + '/*' in alltxt for i in range(2, len(p)))


section('Nodi non citati in nessuna guida', sorted(t for t in types if not cited(t)))

# 2-3. intestazione e date
no_head, stale = [], []
for name, s in texts.items():
    head = s[:s.find('-->')] if '-->' in s else ''
    m_cov = re.search(r'Copre:\s*(.+?)(?:\n\s*(?:Aggiornata|Fonti|Nessuno|Modello)|\Z)', head, re.S)
    m_upd = re.search(r'Aggiornata:\s*(\d{4}-\d{2}-\d{2})', head)
    if not m_cov or not m_upd:
        no_head.append(name)
        continue
    upd = dt.date.fromisoformat(m_upd.group(1))
    newer = []
    for tok in re.split(r'[,\s]+', m_cov.group(1)):
        tok = tok.strip('(),;')
        if '/' not in tok or '.' not in tok.split('/')[-1] and not tok.endswith('*'):
            continue
        for f in glob.glob(os.path.join(ROOT, tok), recursive=True):
            if os.path.isfile(f) and dt.date.fromtimestamp(os.path.getmtime(f)) > upd:
                newer.append(rel(f))
    if newer:
        stale.append(f'{name} (aggiornata {upd}): più recenti {", ".join(sorted(set(newer))[:6])}'
                     + (' …' if len(set(newer)) > 6 else ''))
section('Guide senza «Copre:» o «Aggiornata:»', sorted(no_head))
section('Guide più vecchie dei file che coprono', stale)

# 4. voci del menu
it = json.load(open(os.path.join(ROOT, 'lang', 'it.json'), encoding='utf-8'))
menu = []
for k, v in it.items():
    if k.startswith('header.menu.') and k not in ('header.menu.logout',):
        if v.strip().lower() not in plain:
            menu.append(f'{k} = {v}')
section('Voci del menu ☰ non nominate nelle guide', menu)

# 5. guide rapide
section('Guide senza «Guide rapide»', [n for n, s in texts.items() if 'rh-sec-guides' not in s and n not in SERVICE])

# 6. HTML bilanciato
VOID = {'meta', 'br', 'hr', 'img', 'input', 'link', 'col', 'area', 'base', 'source', 'wbr'}


class Bal(HTMLParser):
    def __init__(self):
        super().__init__()
        self.st, self.err = [], []

    def handle_starttag(self, t, a):
        if t not in VOID:
            self.st.append(t)

    def handle_endtag(self, t):
        if t in VOID:
            return
        if self.st and self.st[-1] == t:
            self.st.pop()
        else:
            self.err.append(f'</{t}> riga {self.getpos()[0]}')


bad = []
for name, s in texts.items():
    b = Bal()
    b.feed(s)
    if b.err or b.st:
        bad.append(f'{name}: {", ".join(b.err[:3])} aperti {b.st[-3:]}')
section('HTML non bilanciato', bad)

# 7. elenco dello script d'installazione
sql = read(os.path.join(ROOT, 'install', '05_ReseArch_Help_Pages.sql'))
listed = set(re.findall(r"\('(help-[^']+\.html)'", sql))
section('Guide non elencate in install/05_ReseArch_Help_Pages.sql', sorted(n for n in texts if n not in listed))

print(f'\nGuide: {len(guides)} · nodi registrati: {len(types)} · problemi: {problems}')
sys.exit(1 if problems else 0)
