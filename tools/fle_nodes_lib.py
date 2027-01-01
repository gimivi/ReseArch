"""
Elenco dei nodi dei flow letto dal codice (app/), senza eseguirlo. Usato da tools/gen_nodes_list.py e tools/check_help.py.

Tre modi di registrazione riconosciuti:
  1. diretto:   registerNodeType('Tipo', Ctor)  o  reg('Tipo', Ctor)   →  Ctor.title / Ctor.desc nello stesso file;
  2. fabbrica:  makeEventNode({ type: 'Tipo', title: '…', desc: '…', … })  (IFC, OLY, PSG…)  →  type/title/desc
                dello stesso oggetto;
  3. nativo:    nodi originali di LiteGraph rinominati in FLE-nodes.mjs (tabella ['vecchio', 'Nuovo/Nome']) con la
                descrizione riscritta (xCls = _builtIn['vecchio']; xCls.desc = '…').
La fonte vera resta il codice: nell'editor le schede complete (porte, proprietà) sono nel pannello «Help nodo selezionato».
"""
import glob
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STR = r"""('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)"""


def _unq(s):
    if not s:
        return ''
    body = s[1:-1]
    body = re.sub(r'\\(.)', r'\1', body)
    return re.sub(r'\s+', ' ', body).strip()


def _read(p):
    with open(p, encoding='utf-8', errors='ignore') as f:
        return f.read()


def collect():
    """Ritorna {tipo: {'type', 'title', 'desc', 'file', 'native'}}."""
    nodes = {}
    files = sorted(glob.glob(os.path.join(ROOT, 'app', '**', '*.mjs'), recursive=True)
                   + glob.glob(os.path.join(ROOT, 'app', '*.js')))
    for path in files:
        src = _read(path)
        rel = os.path.relpath(path, ROOT).replace('\\', '/')
        # 1. diretto
        for m in re.finditer(r"(?:registerNodeType|\breg)\(\s*" + STR + r"\s*,\s*([A-Za-z_$][\w$]*)", src):
            t = _unq(m.group(1))
            if '/' not in t or '─' in t or '${' in t:
                continue
            ctor = m.group(2)
            d = re.search(re.escape(ctor) + r"\.desc\s*=\s*" + STR, src)
            ti = re.search(re.escape(ctor) + r"\.title\s*=\s*" + STR, src)
            nodes.setdefault(t, {'type': t, 'title': _unq(ti.group(1)) if ti else '', 'desc': _unq(d.group(1)) if d else '',
                                 'file': rel, 'native': False})
        # 1b. nome costruito in un ciclo: registerNodeType(`Pref/${kind}Suf`, …) con for (… of Object.entries(TABELLA))
        for m in re.finditer(r"registerNodeType\(\s*`([^`]*)\$\{(\w+)\}([^`]*)`", src):
            pre, var, suf = m.groups()
            loop = re.search(r"for\s*\(\s*const\s*\[\s*" + var + r"\s*,[^\]]*\]\s*of\s*Object\.entries\(\s*(\w+)\s*\)", src)
            if not loop:
                continue
            tab = re.search(r"const\s+" + loop.group(1) + r"\s*=\s*\{", src)
            if not tab:
                continue
            body = src[tab.end(): tab.end() + 20000]
            for km in re.finditer(r"^\s{4,12}([A-Z]\w*)\s*:\s*\{", body, re.M):
                part = body[km.end(): km.end() + 1500]
                d = re.search(r"\bdesc\s*:\s*" + STR, part)
                t = pre + km.group(1) + suf
                nodes.setdefault(t, {'type': t, 'title': '', 'desc': _unq(d.group(1)) if d else '', 'file': rel, 'native': False})
        # 2. fabbrica: oggetti con type: '…/…'
        for m in re.finditer(r"\btype\s*:\s*" + STR, src):
            t = _unq(m.group(1))
            if t.count('/') < 1 or not re.match(r'^[A-Z][\w ]*(/[\w .+\-]+)+$', t) or t in nodes:
                continue
            chunk = src[m.end(): m.end() + 2500]
            nxt = re.search(r"\btype\s*:\s*" + STR, chunk)
            if nxt:
                chunk = chunk[:nxt.start()]
            d = re.search(r"\bdesc\s*:\s*" + STR, chunk)
            if not d:
                continue                                    # non è la definizione di un nodo
            ti = re.search(r"\btitle\s*:\s*" + STR, chunk)
            nodes[t] = {'type': t, 'title': _unq(ti.group(1)) if ti else '', 'desc': _unq(d.group(1)), 'file': rel,
                        'native': False}
    # 3. nativi rinominati
    fle = os.path.join(ROOT, 'app', 'FLE_sub_modules', 'FLE-nodes.mjs')
    if os.path.exists(fle):
        src = _read(fle)
        remap = dict(re.findall(r"\[\s*'([a-z][\w]*/[^']+)'\s*,\s*'([A-Z][^']+)'\s*\]", src))
        var_of = {v: old for v, old in re.findall(r"const\s+(\w+)\s*=\s*_builtIn\[\s*'([^']+)'\s*\]", src)}
        descs = {}
        for v, old in var_of.items():
            d = re.search(re.escape(v) + r"\.desc\s*=\s*" + STR, src)
            if d:
                descs[old] = _unq(d.group(1))
        for old, new in remap.items():
            while new in remap:                              # rinomine a catena
                new = remap[new]
            if new not in nodes:
                nodes[new] = {'type': new, 'title': '', 'desc': descs.get(old, ''), 'file': 'lib/litegraph (nativo, ' + old + ')',
                              'native': True}
    return nodes
