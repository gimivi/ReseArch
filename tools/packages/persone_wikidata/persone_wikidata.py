#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SCAENAE — riconoscimento delle persone nominate dalle letture, con Wikidata (2026-12-29).

Per ogni nome (con il suo contesto: ruoli, anni, teatri, opere, citazione):
  1) il modello locale (Ollama) pulisce e interpreta il nome: persona, gruppo, non persona, illeggibile;
     forma normalizzata, varianti da cercare, periodo e mestiere probabili;
  2) Wikidata dà i candidati (wbsearchentities + wbgetentities: nascita, morte, mestieri, descrizione, alias);
  3) il modello sceglie il candidato giusto (o nessuno) e dice quanto è sicuro, con criteri fissi.

Ingresso: il CSV esportato da phpMyAdmin con la query persone_contesto.sql (o il JSON della prova).
Uscita: un CSV da rivedere, scritto riga per riga: se il programma si ferma, rilanciato con lo stesso
file di uscita riparte dal nome dopo l'ultimo fatto.

Più macchine insieme (ognuna con il suo indirizzo Internet verso Wikidata): ogni macchina fa una parte,
  macchina A:  python3 persone_wikidata.py persone.csv ris_1.csv --parte 1/2 --ollama http://192.168.178.188:11434
  macchina B:  python3 persone_wikidata.py persone.csv ris_2.csv --parte 2/2 --ollama http://192.168.178.188:11434
Il modello può stare su una sola macchina (Ollama serve le richieste in coda, o insieme con OLLAMA_NUM_PARALLEL)
o su ciascuna (--ollama http://localhost:11434 e il modello installato lì).

  python3 persone_wikidata.py persone.csv risultati.csv --modello qwen3.8:27b
  python3 persone_wikidata.py campione_100.json prova.csv --senza-modello      # solo regole: prova di Wikidata

Solo libreria standard di Python. Wikidata riceve solo i nomi delle persone storiche cercate.
"""
import argparse, csv, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from collections import Counter

WD = 'https://www.wikidata.org/w/api.php'
UA = 'SCAENAE-persone/0.2 (research prototype; theatre history)'
LINGUE = 'it|en|mul|fr|de|es'          # «mul» = etichetta valida in tutte le lingue (molti nomi di persona)
OCC_CACHE = {}
ERRORI_WD = [0]
PAUSA_WD = [1.0]


def http_json(url, data=None, timeout=60):
    req = urllib.request.Request(url, data=data, headers={'User-Agent': UA, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def wd(params):
    """Una domanda a Wikidata, con calma (Wikidata rallenta chi chiede troppo: 429 Too Many Requests).
    Rispetta Retry-After e riprova con attese crescenti; dopo 6 tentativi conta l'errore e restituisce {}."""
    params = dict(params, format='json', maxlag=5)
    attesa = 5
    for _ in range(6):
        try:
            res = http_json(WD + '?' + urllib.parse.urlencode(params))
            if res.get('error', {}).get('code') == 'maxlag':
                raise RuntimeError('maxlag')
            time.sleep(PAUSA_WD[0])
            return res
        except urllib.error.HTTPError as e:
            ra = e.headers.get('Retry-After') if e.headers else None
            time.sleep(int(ra) if ra and ra.isdigit() else attesa)
        except Exception:
            time.sleep(attesa)
        attesa = min(attesa * 2, 120)
    ERRORI_WD[0] += 1
    return {}


def prima(d, lingue=('it', 'en', 'mul', 'fr', 'de', 'es')):
    for l in lingue:
        if d.get(l):
            return d[l]['value'] if isinstance(d[l], dict) else d[l]
    return ''


# ── passo 1: nome ────────────────────────────────────────────────────────────────

ABBR = {'gio': 'Giovanni', 'gio.': 'Giovanni', 'gio:': 'Giovanni', 'ant.': 'Antonio', 'franc.': 'Francesco',
        'and.': 'Andrea', 'bapt.': 'Battista', 'gius.': 'Giuseppe', 'giac.': 'Giacomo'}
TITOLI = r'^(sig\.?|signor|s\.?r|mes\.?\s*r|messer|ab\.?|abate|don|dott\.?|prof\.?|p\.|padre|fra|cav\.?|conte|marchese|duca|papa|cardinal|cardinale|prince|principe|maestro)\s+'


def nome_regole(n):
    """Pulizia senza modello: s lunga, abbreviazioni dei nomi di battesimo, titoli."""
    s = re.sub(r'\s+', ' ', n.replace('ſ', 's').replace('’', "'")).strip()
    s = ' '.join(ABBR.get(w.lower(), w) for w in s.split(' '))
    s2 = re.sub(TITOLI, '', s, flags=re.I).strip()
    return {'tipo': 'persona', 'nome_normalizzato': s2 or s, 'varianti_ricerca': list(dict.fromkeys([s2 or s, s])),
            'periodo': '', 'mestiere': '', 'note': 'regole'}


PROMPT_NOME = """Sei un esperto di storia del teatro italiano ed europeo (XV-XX secolo). Ti do un nome di persona come
compare in una fonte (spesso letto con l'OCR: la s lunga «ſ» letta come f, lettere sbagliate, abbreviazioni come
«Gio:» = Giovanni, «Ant.» = Antonio, titoli come Sig., Ab. = abate, Mes. r = messer, S. = santo) e il contesto in cui compare.

Rispondi SOLO con un oggetto JSON con queste chiavi:
- "tipo": "persona" | "gruppo" (famiglia, compagnia) | "non_persona" (luogo, chiesa, opera, formula di cortesia come
  «V. A.» = Vostra Altezza…) | "illeggibile"
- "nome_normalizzato": il nome completo nella forma moderna più comune (es. «Giovanni Faustini», «Francesco Cavalli»,
  «Tommaso d'Aquino»); se è solo un cognome, solo un nome di battesimo o un titolo («duca Vincenzo», «Lodovico»),
  usa luogo, anni e ruolo del contesto per identificarlo (es. a Mantova nel Quattrocento un marchese Lodovico è
  Ludovico III Gonzaga); se il contesto non basta lascialo com'è
- "varianti_ricerca": da 1 a 3 forme da cercare in Wikidata (la più probabile per prima; senza titoli)
- "periodo": anni di attività probabili, es. «1640-1670» (dal contesto), o ""
- "mestiere": es. «compositore», «librettista», «cantante», «architetto», «scenografo», «impresario», o ""
- "note": breve, in italiano

Nome: {nome}
Contesto: ruoli: {ruoli}; anni: {quando}; teatri e luoghi: {teatri}; opere o oggetti: {oggetti}; fonti: {fonti}
Citazione: {citazione}"""

PROMPT_SCELTA = """Sei un esperto di storia del teatro. Devo collegare una persona nominata in una fonte a un elemento di
Wikidata. Rispondi SOLO con un oggetto JSON:
{{"qid": "Q…" oppure null, "confidenza": "alta" | "media" | "bassa", "motivo": "breve, in italiano"}}

Come scegliere:
- Le DATE contano più di tutto: il candidato deve essere vivo (e adulto) negli anni del contesto. Se le date sono
  incompatibili, scartalo.
- Il MESTIERE scritto in Wikidata è spesso incompleto: non scartare un candidato perché il mestiere è diverso ma
  vicino. Nel teatro di antico regime la stessa persona era spesso librettista e impresario, poeta e accademico,
  architetto e scenografo e ingegnere, cantante e attore, nobile o prelato e committente o mecenate, letterato e
  fondatore di accademie. Scarta per il mestiere solo se è chiaramente estraneo (es. calciatore, medico moderno).
- Il nome può essere scritto in un'altra lingua o forma (Ludovico/Lodovico, Acciaioli/Acciaiuoli, Pieter/Peter):
  guarda anche gli alias.
- Se ci sono più candidati compatibili e non sai distinguerli, scegli il più probabile con confidenza "bassa".

Confidenza:
- "alta": date compatibili E mestiere o contesto coerenti E nessun altro candidato plausibile;
- "media": compatibile, ma mancano le date in Wikidata o nel contesto, oppure il mestiere è solo affine;
- "bassa": scelta incerta fra più candidati, o con qualche dato in contrasto.

Persona: {nome} (normalizzato: {norm}); periodo probabile: {periodo}; mestiere probabile: {mestiere}
Contesto: ruoli: {ruoli}; anni: {quando}; teatri e luoghi: {teatri}; opere o oggetti: {oggetti}
Citazione: {citazione}

Candidati:
{candidati}"""


def ollama(args, prompt):
    body = json.dumps({'model': args.modello, 'messages': [{'role': 'user', 'content': prompt}], 'stream': False,
                       'format': 'json', 'think': False, 'options': {'temperature': 0, 'num_ctx': 8192}}).encode('utf-8')
    for tentativo in range(3):
        try:
            res = http_json(args.ollama.rstrip('/') + '/api/chat', data=body, timeout=900)
            break
        except Exception as e:
            # Ollama scrive il motivo nel corpo della risposta (es. memoria, CUDA): senza, resta solo «HTTP Error 500»
            motivo = str(e)
            if isinstance(e, urllib.error.HTTPError):
                try:
                    testo = e.read().decode('utf-8', 'replace').strip()
                    motivo = f'HTTP {e.code}: ' + str(json.loads(testo).get('error') or testo)[:600]
                except Exception:
                    pass
            if tentativo == 2:
                sys.exit(f'Ollama ({args.modello}) non risponde dopo 3 tentativi: {motivo}')
            print(f'   Ollama non risponde ({motivo}): riprovo fra 30 s', flush=True)
            time.sleep(30)
    txt = res.get('message', {}).get('content', '')
    try:
        return json.loads(txt)
    except Exception:
        m = re.search(r'\{.*\}', txt, re.S)
        try:
            return json.loads(m.group(0)) if m else {}
        except Exception:
            return {}


# ── passo 2: candidati da Wikidata ─────────────────────────────────────────────

def anno(claims, prop):
    for c in claims.get(prop, []):
        t = c.get('mainsnak', {}).get('datavalue', {}).get('value', {}).get('time', '')
        m = re.match(r'([+-]\d+)-', t)
        if m:
            return int(m.group(1))
    return None


def etichette(qids):
    manca = [q for q in qids if q not in OCC_CACHE]
    for i in range(0, len(manca), 50):
        r = wd({'action': 'wbgetentities', 'ids': '|'.join(manca[i:i + 50]), 'props': 'labels', 'languages': LINGUE})
        for q, e in (r.get('entities') or {}).items():
            OCC_CACHE[q] = prima(e.get('labels', {})) or q


def candidati(varianti, tipo, limite=8):
    ids = []
    for v in varianti[:3]:
        for lang in ('it', 'en'):
            r = wd({'action': 'wbsearchentities', 'search': v, 'language': lang, 'uselang': 'it', 'type': 'item', 'limit': 7})
            for s in r.get('search', []):
                if s['id'] not in ids:
                    ids.append(s['id'])
    if not ids:
        return []
    r = wd({'action': 'wbgetentities', 'ids': '|'.join(ids[:40]), 'props': 'labels|descriptions|aliases|claims',
            'languages': LINGUE})
    out = []
    for q in ids[:40]:
        e = (r.get('entities') or {}).get(q)
        if not e:
            continue
        cl = e.get('claims', {})
        p31 = [c.get('mainsnak', {}).get('datavalue', {}).get('value', {}).get('id') for c in cl.get('P31', [])]
        if tipo in ('persona', 'illeggibile') and 'Q5' not in p31:
            continue
        occ = [c.get('mainsnak', {}).get('datavalue', {}).get('value', {}).get('id') for c in cl.get('P106', [])][:5]
        alias = []
        for l in ('it', 'en', 'mul'):
            alias += [a['value'] for a in e.get('aliases', {}).get(l, [])]
        out.append({'qid': q, 'nome': prima(e.get('labels', {})), 'descrizione': prima(e.get('descriptions', {})),
                    'alias': ', '.join(list(dict.fromkeys(alias))[:5]),
                    'nascita': anno(cl, 'P569'), 'morte': anno(cl, 'P570'), 'mestieri_qid': [o for o in occ if o]})
        if len(out) >= limite:
            break
    etichette(sorted({o for c in out for o in c['mestieri_qid']}))
    for c in out:
        c['mestieri'] = ', '.join(OCC_CACHE.get(o, o) for o in c.pop('mestieri_qid'))
    return out


def anni_contesto(r):
    ys = [int(y) for y in re.findall(r'\b(1[0-9]{3})\b', (r.get('quando') or '') + ' ' + (r.get('citazione') or ''))]
    return (min(ys), max(ys)) if ys else None


def scelta_regole(r, cand):
    """Senza modello: il candidato vivo negli anni del contesto (margine 10 anni); se ce n'è uno solo."""
    span = anni_contesto(r)
    if not cand:
        return {'qid': None, 'confidenza': 'bassa', 'motivo': 'nessun candidato'}
    if span:
        ok = [c for c in cand if c['nascita'] and c['nascita'] <= span[1] and (c['morte'] or c['nascita'] + 90) >= span[0] - 10]
        if len(ok) == 1:
            return {'qid': ok[0]['qid'], 'confidenza': 'media', 'motivo': 'unico candidato vivo negli anni del contesto'}
        if len(ok) > 1:
            return {'qid': ok[0]['qid'], 'confidenza': 'bassa', 'motivo': f'{len(ok)} candidati compatibili con gli anni'}
        return {'qid': None, 'confidenza': 'bassa', 'motivo': 'nessun candidato negli anni del contesto'}
    return {'qid': cand[0]['qid'] if len(cand) == 1 else None, 'confidenza': 'bassa', 'motivo': 'nessun anno nel contesto'}


# ── ingresso e uscita ─────────────────────────────────────────────────────────

def fascia(m):
    m = int(m or 0)
    return '10+' if m >= 10 else '5-9' if m >= 5 else '2-4' if m >= 2 else '1'


def leggi_ingresso(path):
    if path.lower().endswith('.json'):
        righe = json.load(open(path, encoding='utf-8'))
    else:
        testo = open(path, encoding='utf-8-sig', newline='').read()
        prima_riga = testo.split('\n', 1)[0]
        sep = max((';', ',', '\t'), key=prima_riga.count)
        righe = list(csv.DictReader(testo.splitlines(True), delimiter=sep))
        righe = [{k.strip().strip('"'): (v or '').strip() for k, v in r.items() if k} for r in righe]
        if righe and 'nome' not in righe[0]:
            sys.exit(f'Nel CSV manca la colonna «nome» (colonne: {list(righe[0])}): esportare con i nomi delle colonne.')
    for r in righe:
        r['fascia'] = fascia(r.get('menzioni'))
    return righe


CAMPI = ['nome', 'menzioni', 'fascia', 'tipo', 'nome_normalizzato', 'periodo', 'mestiere', 'qid', 'wikidata',
         'descrizione', 'anni', 'confidenza', 'motivo', 'link', 'candidati', 'altri_candidati', 'note_nome',
         'errori_wikidata', 'secondi']


def riepilogo(path):
    out = list(csv.DictReader(open(path, encoding='utf-8-sig'), delimiter=';'))
    print(f'\n{len(out)} nomi in {path}')
    print('tipo:', dict(Counter(x['tipo'] for x in out)))
    print('con QID:', sum(1 for x in out if x['qid']), '· per fascia:',
          {f: f"{sum(1 for x in out if x['fascia'] == f and x['qid'])}/{sum(1 for x in out if x['fascia'] == f)}"
           for f in ('10+', '5-9', '2-4', '1') if any(x['fascia'] == f for x in out)})
    print('confidenza:', dict(Counter(x['confidenza'] for x in out if x['qid'])))
    s = [float(x['secondi'] or 0) for x in out]
    if s:
        print(f'secondi per nome: {sum(s) / len(s):.1f}')
    print('nomi con domande a Wikidata fallite (da rifare):', sum(1 for x in out if x['errori_wikidata'] not in ('', '0')))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('ingresso', nargs='?', help='CSV esportato con persone_contesto.sql, o JSON')
    ap.add_argument('uscita', nargs='?', help='CSV dei risultati (se esiste, si riprende da dove si era fermato)')
    ap.add_argument('--ollama', default='http://localhost:11434')
    ap.add_argument('--modello', default='qwen3.8:27b')
    ap.add_argument('--senza-modello', action='store_true', help='solo regole (per provare Wikidata)')
    ap.add_argument('--parte', default='1/1', help='K/N: questa macchina fa un nome ogni N, a partire dal K-esimo')
    ap.add_argument('--quanti', type=int, default=0, help='fermarsi dopo tanti nomi (per una prova)')
    ap.add_argument('--pausa-wikidata', type=float, default=1.0, help='secondi fra due domande a Wikidata')
    # procedura certificata di ReseArch (lanciata dal worker, _doc/arch-server-ai-spark.md §6):
    # ingresso, uscita e valori da --params; avanzamento con righe «PROGRESS n testo»
    ap.add_argument('--input', help=argparse.SUPPRESS)
    ap.add_argument('--output', help=argparse.SUPPRESS)
    ap.add_argument('--params', help=argparse.SUPPRESS)
    a = ap.parse_args()
    procedura = bool(a.params)
    if procedura:
        par = json.load(open(a.params, encoding='utf-8'))
        v = par.get('values') or {}
        a.ingresso = (par.get('files') or {}).get('nomi')
        a.uscita = os.path.join(a.output, 'risultati.csv')
        a.modello = v.get('modello') or a.modello
        a.pausa_wikidata = float(v.get('pausa_wikidata') or a.pausa_wikidata)
        a.quanti = int(v.get('quanti') or 0)
        a.ollama = a.ollama or 'http://localhost:11434'
    if not a.ingresso or not a.uscita:
        ap.error('servono ingresso e uscita')
    PAUSA_WD[0] = a.pausa_wikidata
    k, n_parti = (int(x) for x in a.parte.split('/'))
    righe = leggi_ingresso(a.ingresso)[k - 1::n_parti]

    fatti = set()
    if os.path.exists(a.uscita):
        fatti = {x['nome'] for x in csv.DictReader(open(a.uscita, encoding='utf-8-sig'), delimiter=';')}
    da_fare = [r for r in righe if r['nome'] not in fatti]
    if a.quanti:
        da_fare = da_fare[:a.quanti]
    print(f'parte {a.parte}: {len(righe)} nomi, già fatti {len(righe) - len([r for r in righe if r["nome"] not in fatti])}, '
          f'da fare {len(da_fare)}', flush=True)

    nuovo = not os.path.exists(a.uscita)
    fh = open(a.uscita, 'a', encoding='utf-8-sig' if nuovo else 'utf-8', newline='')
    w = csv.DictWriter(fh, fieldnames=CAMPI, delimiter=';', quoting=csv.QUOTE_ALL)
    if nuovo:
        w.writeheader()
    t0 = time.time()
    for i, r in enumerate(da_fare, 1):
        ctx = {c: (r.get(c) or '') for c in ('nome', 'ruoli', 'quando', 'teatri', 'oggetti', 'fonti', 'citazione')}
        t1, err0 = time.time(), ERRORI_WD[0]
        n = nome_regole(r['nome']) if a.senza_modello else ollama(a, PROMPT_NOME.format(**ctx))
        tipo = n.get('tipo') or 'persona'
        var = [v for v in (n.get('varianti_ricerca') or [n.get('nome_normalizzato') or r['nome']]) if isinstance(v, str) and v]
        cand = candidati(var, tipo) if tipo in ('persona', 'gruppo', 'illeggibile') else []
        if a.senza_modello:
            sc = scelta_regole(r, cand)
        elif cand:
            elenco = '\n'.join(f"- {c['qid']}: {c['nome']} — {c['descrizione']} ({c['nascita'] or '?'}–{c['morte'] or '?'}; "
                               f"mestieri: {c['mestieri'] or '?'}; alias: {c['alias'] or '-'})" for c in cand)
            sc = ollama(a, PROMPT_SCELTA.format(norm=n.get('nome_normalizzato', ''), periodo=n.get('periodo', ''),
                                                mestiere=n.get('mestiere', ''), candidati=elenco, **ctx))
        else:
            sc = {'qid': None, 'confidenza': 'bassa',
                  'motivo': 'non è una persona' if tipo == 'non_persona' else 'nessun candidato in Wikidata'}
        q = sc.get('qid') or ''
        scelto = next((c for c in cand if c['qid'] == q), {})
        if q and not scelto:                           # QID inventato dal modello: non lo teniamo
            sc = {'qid': None, 'confidenza': 'bassa', 'motivo': f'il modello ha indicato {q}, che non è fra i candidati'}
            q = ''
        altri = ' | '.join(f"{c['qid']}: {c['nome']} ({c['nascita'] or '?'}–{c['morte'] or '?'})" for c in cand if c['qid'] != q)
        w.writerow({'nome': r['nome'], 'menzioni': r.get('menzioni', ''), 'fascia': r['fascia'], 'tipo': tipo,
                    'nome_normalizzato': n.get('nome_normalizzato', ''), 'periodo': n.get('periodo', ''),
                    'mestiere': n.get('mestiere', ''), 'qid': q, 'wikidata': scelto.get('nome', ''),
                    'descrizione': scelto.get('descrizione', ''),
                    'anni': f"{scelto.get('nascita') or ''}–{scelto.get('morte') or ''}" if scelto else '',
                    'confidenza': sc.get('confidenza', ''), 'motivo': sc.get('motivo', ''),
                    'link': f'https://www.wikidata.org/wiki/{q}' if q else '', 'candidati': len(cand),
                    'altri_candidati': altri[:600], 'note_nome': n.get('note', ''),
                    'errori_wikidata': ERRORI_WD[0] - err0, 'secondi': round(time.time() - t1, 1)})
        fh.flush()
        resta = (time.time() - t0) / i * (len(da_fare) - i) / 3600
        print(f"[{i}/{len(da_fare)}] {r['nome']} → {n.get('nome_normalizzato', '')} | {q or '-'} {scelto.get('nome', '')} "
              f"({sc.get('confidenza', '')}) {round(time.time() - t1, 1)} s · mancano ~{resta:.1f} h", flush=True)
        if procedura:
            print(f"PROGRESS {int(i * 100 / len(da_fare))} {i}/{len(da_fare)} nomi · mancano ~{resta:.1f} h", flush=True)
    fh.close()
    riepilogo(a.uscita)


if __name__ == '__main__':
    main()
