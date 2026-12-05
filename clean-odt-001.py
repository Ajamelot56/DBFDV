#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Nettoyage ODT 001 — DBFV_2026_08_12.odt → flux à sentinelles.

Remplace (pour cette source) le nettoyage du HTML converti (clean_002.js) :
l'ODT est la source mère annotée, sans les défauts de la chaîne ODT→PDF→HTML
(pas de <h1> anormaux, pas de fragments de saut de page, pas d'OCR parasite).

Produit :
  - DBFV-cleaned-odt-001.html : flux continu de texte avec <b>/<i>, frontières
    de paragraphe matérialisées par la sentinelle \u0001 — même format que
    DBFV-cleaned-003.html, consommé tel quel par extract_003.js.
  - notes-odt-001.json : notes de bas de page (text:note) et paragraphes de
    notes de l'annotateur (styles P5, P6, P7, P8, P19–P23), avec contexte.

Classification des styles de paragraphe (inventaire du 2026-11-28) :
  P11 (5917) entrées ; P4 (506) entrées en liste numérotée (numéro littéral,
  retiré) ; P25 (497), P9, P14, P18, P12 continuations/entrées ;
  P5–P8, P19–P23 notes de l'annotateur ; P1–P3, P16, P17, P26, P27 couverture,
  titres, marques de pages [DBFV, p. N] ; P10, P13, P15, P24 en-têtes de lettres.
"""

import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

SRC = 'DBFV_2026_08_12.odt'
OUT = 'DBFV-cleaned-odt-001.html'
OUT_NOTES = 'notes-odt-001.json'

NS = {
    'office': 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
    'text': 'urn:oasis:names:tc:opendocument:xmlns:text:1.0',
    'style': 'urn:oasis:names:tc:opendocument:xmlns:style:1.0',
    'fo': 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0',
}

def q(prefix, tag):
    return '{%s}%s' % (NS[prefix], tag)

# --------------------------------------------------------------- styles
def char_style_map(styles_root, content_root):
    """Nom de style → (gras, italique), résolution de l'héritage."""
    raw = {}
    for root in (styles_root, content_root):
        for st in root.iter(q('style', 'style')):
            if st.get(q('style', 'family')) != 'text':
                continue
            name = st.get(q('style', 'name'))
            props = st.find(q('style', 'text-properties'))
            bold = italic = None  # None : hérité
            if props is not None:
                fw = props.get(q('fo', 'font-weight'))
                fs = props.get(q('fo', 'font-style'))
                if fw:
                    bold = fw in ('bold', '900', '700')
                if fs:
                    italic = fs == 'italic'
            raw[name] = {
                'parent': st.get(q('style', 'parent-style-name')),
                'bold': bold, 'italic': italic,
            }

    def resolve(name, seen=None):
        seen = set() if seen is None else seen
        if not name or name in seen or name not in raw:
            return (False, False)
        seen.add(name)
        e = raw[name]
        b, i = e['bold'], e['italic']
        if b is None or i is None:
            pb, pi = resolve(e['parent'], seen)
            b = pb if b is None else b
            i = pi if i is None else i
        return (bool(b), bool(i))

    return {name: resolve(name) for name in raw}

# --------------------------------------------------------------- rendu inline
def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')

def render_inline(el, smap, notes, note_ctx):
    """HTML (<b>/<i>) du contenu inline d'un élément ; les text:note vont aux notes."""
    out = []
    if el.text:
        out.append(esc(el.text))
    for ch in el:
        tail = ch.tail or ''
        tag = ch.tag
        if tag == q('text', 'span'):
            b, i = smap.get(ch.get(q('text', 'style-name')), (False, False))
            inner = render_inline(ch, smap, notes, note_ctx)
            if b:
                if note_ctx.get('fresh') and inner.strip():
                    # premier segment en gras du paragraphe = vedette
                    note_ctx['vedette'] = re.sub(r'<[^>]+>', '', inner).strip()
                    note_ctx['fresh'] = False
            if b and i:
                inner = '<b><i>' + inner + '</i></b>'
            elif b:
                inner = '<b>' + inner + '</b>'
            elif i:
                inner = '<i>' + inner + '</i>'
            out.append(inner)
        elif tag == q('text', 'note'):
            note_ctx['n'] += 1
            body = ch.find(q('text', 'note-body'))
            cit = ch.find(q('text', 'note-citation'))
            cittext = (cit is not None and cit.text or '').strip() or str(note_ctx['n'])
            html = render_inline(body, smap, notes, note_ctx) if body is not None else ''
            notes.append({
                'type': 'text:note',
                'no': note_ctx['n'],
                'cit': cittext,
                'contexte': note_ctx.get('vedette', ''),
                'html': html.strip(),
            })
            # ancre laissée dans le flux à la position exacte de la note ;
            # l'extracteur la rend transparente pour le parsing et la convertit
            # en appel de note dans l'application
            out.append('\u0002' + cittext + '\u0002')
            # le texte du corps de l'élément note (citation) est ignoré
        elif tag in (q('text', 'a'), q('text', 'ruby'), q('text', 'span')):
            out.append(render_inline(ch, smap, notes, note_ctx))
        elif tag == q('text', 's'):
            out.append(' ' * int(ch.get(q('text', 'c'), '1') or '1'))
        elif tag in (q('text', 'tab'), q('text', 'line-break')):
            out.append(' ')
        elif len(ch):
            out.append(render_inline(ch, smap, notes, note_ctx))
        elif ch.text:
            out.append(esc(ch.text))
        if tail:
            out.append(esc(tail))
    return ''.join(out)

# --------------------------------------------------------------- classification
SKIP_STYLES = {'P1', 'P2', 'P3', 'P16', 'P17', 'P26', 'P27'}   # couverture, titres, marques de pages
NOTE_STYLES = {'P5', 'P6', 'P7', 'P8', 'P19', 'P20', 'P21', 'P22', 'P23'}  # notes de l'annotateur
LIST_STYLE = 'P4'   # entrées en liste numérotée : retirer le numéro littéral
MARKER_RE = r'^\s*\[DBFV[^\]]*\]\s*'

def main():
    z = zipfile.ZipFile(SRC)
    styles_root = ET.fromstring(z.read('styles.xml'))
    content_root = ET.fromstring(z.read('content.xml'))
    smap = char_style_map(styles_root, content_root)

    body = content_root.find(q('office', 'body'))
    text = body.find(q('office', 'text'))

    notes = []
    parts = []
    note_ctx = {'n': 0, 'vedette': ''}
    counts = {}

    for el in text:
        if el.tag not in (q('text', 'p'), q('text', 'h')):
            continue
        style = el.get(q('text', 'style-name')) or '?'
        counts[style] = counts.get(style, 0) + 1
        if style in SKIP_STYLES:
            continue
        note_ctx['fresh'] = True
        html = render_inline(el, smap, notes, note_ctx)
        html = re.sub(r'\s+', ' ', html).strip()
        if not html:
            continue
        if style == LIST_STYLE:
            html = re.sub(r'^\d+[.]?\s*', '', html)
        if style in NOTE_STYLES:
            notes.append({
                'type': 'paragraphe-note-' + style,
                'no': len(notes) + 1,
                'contexte': note_ctx.get('vedette', ''),
                'html': html,
            })
            continue
        if html == 'xxx':
            continue
        html = re.sub(MARKER_RE, '', html)
        html = re.sub(r'\s*\[DBFV[^\]]*\]\s*', ' ', html)   # marques de pages en milieu de texte
        # numéros d'homonymes en tête d'entrée (« 2. <b>bah</b>… ») : la lignée
        # HTML les retirait avec les <li data-list-text> ; même traitement ici
        html = re.sub(r'^\d+[.]?\s+(?=<b>)', '', html)
        parts.append(html)

    flow = ' \u0001 '.join(parts)
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write('<!DOCTYPE html>\n<html lang="fr">\n<head><meta charset="UTF-8">'
                '<title>DBFV nettoyé ODT (001)</title></head>\n<body>\n<p>'
                + flow + '</p>\n</body>\n</html>')
    with open(OUT_NOTES, 'w', encoding='utf-8') as f:
        json.dump(notes, f, ensure_ascii=False, indent=1)

    print('Styles de paragraphes vus :', dict(sorted(counts.items())))
    print('Paragraphes de contenu :', len(parts))
    print('Notes mises de côté :', len(notes),
          '(text:note :', sum(1 for n in notes if n['type'] == 'text:note'), ')')
    print('Flux :', len(flow) // 1024, 'Ko')
    print('Écrit :', OUT)
    print('Écrit :', OUT_NOTES)

if __name__ == '__main__':
    sys.exit(main())
