"""Genera la parte «tabelle» di _doc/db-schema.md dallo script di installazione.

Fonte: install/01_ReseArch_CreateDB.sql (CREATE TABLE, commenti di riga "-- …" e COMMENT '…', chiavi e FK
anche dagli ALTER TABLE in fondo, come nei dump di phpMyAdmin).
La parte di _doc/db-schema.md PRIMA del segnaposto <!-- GENERATO: non modificare sotto questa riga --> è scritta a mano
e resta com'è; tutto quello che sta sotto viene riscritto.
Uso: python tools/gen_db_schema.py
"""
import os, re, datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SQL = os.path.join(ROOT, 'install', '01_ReseArch_CreateDB.sql')
OUT = os.path.join(ROOT, '_doc', 'db-schema.md')
MARK = '<!-- GENERATO: non modificare sotto questa riga -->'

# gruppo per tabella (prefisso o nome esatto); l'ordine è quello dei gruppi nel documento
GROUPS = [
    ('Modello core', ['researches', 'workpackages', 'objects', 'models', 'object_models_connections', 'folders']),
    ('Utenti e permessi', ['users', 'users_res_permissions', 'users_wp_permissions', 'res_res_permissions',
                           'email_verification_tokens', 'password_reset_tokens', 'users_identities', 'guest_access_log']),
    ('Autori', ['authors_']),
    ('Abilitazioni', ['app', 'mod_spec_templates', 'cap_', 'users_cap_profiles']),
    ('Flow', ['flows', 'object_flows_connections', 'flow_validations', 'fle_library_nodes', 'fle_node_catalog']),
    ('Dashboard', ['wp_dashboard_configs']),
    ('App', ['drawings_', 'pdf_', 'json_template']),
    ('AI', ['ai_']),
    ('MCP e OAuth', ['mcp_', 'oauth_']),
    ('Telecomando', ['remote_']),
    ('Sistema e registri', ['users_sessions', 'activity_log', 'events', 'csp_reports', 'a11y_feedback']),
]


def group_of(t):
    for name, keys in GROUPS:
        for k in keys:
            if t == k or (k.endswith('_') and t.startswith(k)):
                return name
    return 'Altre'


def clean_type(rest):
    rest = re.sub(r'\s+COLLATE\s+\S+', '', rest)
    rest = re.sub(r'\s+CHARACTER SET\s+\S+', '', rest)
    return rest.strip().rstrip(',').strip()


def parse(sql):
    tables, order = {}, []
    lines = sql.splitlines()
    pending_notes, i = [], 0
    while i < len(lines):
        line = lines[i]
        m = re.match(r'\s*CREATE TABLE (?:IF NOT EXISTS )?`([^`]+)`', line)
        if m:
            t = m.group(1)
            cols, keys = [], []
            i += 1
            while i < len(lines) and not re.match(r'\s*\)\s*(ENGINE|;)', lines[i]):
                ln = lines[i]
                cm = re.match(r'\s*`([^`]+)`\s+(.*)', ln)
                if cm:
                    body, _, comment = cm.group(2).partition('--')
                    c2 = re.search(r"COMMENT\s+'((?:[^']|'')*)'", body)
                    if c2:
                        comment = (c2.group(1).replace("''", "'") + ' ' + comment).strip()
                        body = body[:c2.start()]
                    cols.append((cm.group(1), clean_type(body), comment.strip()))
                elif re.match(r'\s*(PRIMARY KEY|UNIQUE KEY|KEY|CONSTRAINT|FOREIGN KEY)', ln):
                    keys.append(ln.strip().rstrip(','))
                i += 1
            tm = re.search(r"COMMENT='((?:[^']|'')*)'", lines[i] if i < len(lines) else '')
            notes = [n for n in pending_notes if n]
            if tm:
                notes.append(tm.group(1).replace("''", "'"))
            tables[t] = {'cols': cols, 'keys': keys, 'notes': notes}
            order.append(t)
            pending_notes = []
        else:
            s = line.strip()
            if s.startswith('-- Struttura della tabella'):
                pending_notes = []
            elif s.startswith('--') and not set(s) <= set('- '):
                pending_notes.append(s[2:].strip())
            elif s and not s.startswith('--'):
                pending_notes = []
        i += 1
    # chiavi dagli ALTER TABLE
    for m in re.finditer(r'ALTER TABLE `([^`]+)`(.*?);', sql, re.S):
        t = m.group(1)
        if t not in tables:
            continue
        for part in re.split(r',\s*\n', m.group(2)):
            p = ' '.join(part.split())
            p = re.sub(r'^ADD\s+', '', p)
            if re.match(r'(PRIMARY KEY|UNIQUE KEY|KEY|CONSTRAINT|FOREIGN KEY)', p):
                tables[t]['keys'].append(p)
    return tables, order


def render(tables, order):
    out = [MARK, '', f'## Tabelle (generato da `install/01_ReseArch_CreateDB.sql` il {datetime.date.today()}, '
           f'{len(order)} tabelle)', '']
    by = {}
    for t in order:
        by.setdefault(group_of(t), []).append(t)
    names = [g for g, _ in GROUPS] + ['Altre']
    out.append('| Gruppo | Tabelle |')
    out.append('|---|---|')
    for g in names:
        if g in by:
            out.append(f'| {g} | ' + ', '.join(f'`{t}`' for t in sorted(by[g])) + ' |')
    out.append('')
    for g in names:
        if g not in by:
            continue
        out += [f'### {g}', '']
        for t in sorted(by[g]):
            d = tables[t]
            out += [f'#### `{t}`', '']
            for n in d['notes']:
                out.append(f'> {n}')
            if d['notes']:
                out.append('')
            out += ['| Colonna | Tipo | Nota |', '|---|---|---|']
            for c, ty, cm in d['cols']:
                out.append(f'| `{c}` | {ty.replace("|", "/")} | {cm.replace("|", "/")} |')
            if d['keys']:
                out.append('')
                out.append('Chiavi: ' + ' · '.join(k.replace('`', '') for k in d['keys']))
            out.append('')
    return '\n'.join(out) + '\n'


def main():
    sql = open(SQL, encoding='utf-8', errors='replace').read()
    tables, order = parse(sql)
    head = ''
    if os.path.exists(OUT):
        cur = open(OUT, encoding='utf-8').read()
        head = cur.split(MARK)[0] if MARK in cur else cur
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(head.rstrip() + '\n\n' + render(tables, order))
    print(f'{len(order)} tabelle scritte in _doc/db-schema.md')


if __name__ == '__main__':
    main()
