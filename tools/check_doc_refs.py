"""Controlla i rimandi dal codice ai documenti di progetto (_doc/*.md).

Cerca nei file del codice i riferimenti "nome-doc.md §N" (anche senza .md) e segnala:
  - documenti che non esistono più in _doc (spostati in _doc/archivio o rinominati);
  - sezioni che nel documento attuale non ci sono (titoli "## N." / "### N.M" / "## 4bis.").
Uso: python tools/check_doc_refs.py [--list]   (--list: una riga per rimando, con file e riga)
Obiettivo a fine snellimento dei documenti (2027-01): 0 problemi.
"""
import os, re, sys
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOC = os.path.join(ROOT, '_doc')
CODE_DIRS = ['app', 'api', 'ui', 'cfg', 'install', 'js', 'tools', 'css', 'partials']
CODE_EXT = ('.mjs', '.js', '.php', '.py', '.html', '.css', '.sql', '.json')
SKIP_DIRS = {'node_modules', '__pycache__', '.git', 'lib'}

REF = re.compile(r'([a-z][a-z0-9-]+)(?:\.md)?\)?\s?§\s?([0-9]+(?:bis|ter|quater|quinquies)?(?:\.[0-9]+)*)')
HEAD = re.compile(r'^#{2,4}\s+([0-9]+(?:bis|ter|quater|quinquies)?(?:\.[0-9]+)*)[.\s]', re.M)


def doc_sections():
    out = {}
    for name in os.listdir(DOC):
        if name.endswith('.md'):
            with open(os.path.join(DOC, name), encoding='utf-8', errors='replace') as f:
                out[name[:-3]] = set(HEAD.findall(f.read()))
    return out


def archived():
    arch = os.path.join(DOC, 'archivio')
    return {n[:-3] for n in os.listdir(arch) if n.endswith('.md')} if os.path.isdir(arch) else set()


def code_files():
    for d in CODE_DIRS:
        base = os.path.join(ROOT, d)
        for dirpath, dirnames, files in os.walk(base):
            dirnames[:] = [x for x in dirnames if x not in SKIP_DIRS]
            for fn in files:
                if fn.endswith(CODE_EXT):
                    yield os.path.join(dirpath, fn)
    for fn in os.listdir(ROOT):
        if fn.endswith('.php'):
            yield os.path.join(ROOT, fn)


def main():
    listing = '--list' in sys.argv
    secs, arch = doc_sections(), archived()
    problems = defaultdict(list)
    for path in code_files():
        try:
            lines = open(path, encoding='utf-8', errors='replace').read().splitlines()
        except OSError:
            continue
        for i, line in enumerate(lines, 1):
            for doc, sec in REF.findall(line):
                if doc not in secs and doc not in arch:
                    continue  # non è il nome di un documento
                rel = os.path.relpath(path, ROOT).replace('\\', '/')
                if doc not in secs:
                    problems[(doc, sec, 'archiviato')].append(f'{rel}:{i}')
                elif sec not in secs[doc]:
                    problems[(doc, sec, 'sezione assente')].append(f'{rel}:{i}')
    total = sum(len(v) for v in problems.values())
    for (doc, sec, why), where in sorted(problems.items()):
        print(f'{doc} §{sec} ({why}): {len(where)}')
        if listing:
            for w in where:
                print('    ' + w)
    print(f'\nRimandi da correggere: {total} in {len({w.split(":")[0] for v in problems.values() for w in v})} file')


if __name__ == '__main__':
    main()
