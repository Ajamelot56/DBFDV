#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Nettoyage ODT — source ODT → flux à sentinelles.

Usage : python3 clean_odt.py [source.odt [sortie.html [notes.json]]]
Sans argument, la source courante DBFV.odt et les sorties DBFV-cleaned.html
et notes.json sont utilisées. Le profil de styles est choisi d'après leur signature.

Remplace (pour cette source) le nettoyage du HTML converti (clean_002.js) :
l'ODT est la source mère annotée, sans les défauts de la chaîne ODT→PDF→HTML
(pas de <h1> anormaux, pas de fragments de saut de page, pas d'OCR parasite).

Produit :
  - DBFV-cleaned.html : flux continu de texte avec <b>/<i>, frontières
    de paragraphe matérialisées par la sentinelle \u0001 — consommé tel quel par extract.js.
  - notes.json : notes de bas de page (text:note) et paragraphes de
    notes de l'annotateur (styles P5, P6, P7, P8, P19–P22), avec contexte.

Classification des styles de paragraphe (inventaire du 2026-11-28) :
  P11 (5917) entrées ; P4 (506) entrées en liste numérotée (numéro littéral,
  retiré) ; P25 (497), P9, P14, P18, P12 continuations/entrées ;
  P5–P8, P19–P22 notes de l'annotateur ; P23 (1) est une ENTRÉE (pratel) malgré
  son apparentement aux styles de notes ; P1–P3, P16, P17, P26, P27 couverture,
  titres, marques de pages [DBFV, p. N] ; P10, P13, P15, P24 en-têtes de lettres.

Annotations « skrid orin » : crochets de style masqué non italique (T11) autour
d'un texte masqué ITALIQUE (T29, « caractères masqués »), normalement suivis de
la mention « so ». La mention manque dans quelques groupes ([bara s.]…) : le
texte masqué italique étant la marque fiable de l'annotation, « so » est
rétabli ici ; les crochets sans texte masqué italique ([sic], [que cela]) ne
sont pas des annotations et restent du texte ordinaire.
"""

import json
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

DEFAULT_SRC = 'DBFV.odt'

# Les styles de paragraphes ont été renommés lors de la conversion du fichier
# de décembre 2026. Le profil est choisi d'après leur signature, pas d'après le
# nom du fichier, pour permettre de réutiliser le script sur une copie renommée.
OLD_PROFILE = {
    'skip': {'P1', 'P2', 'P3', 'P16', 'P17', 'P26', 'P27'},
    'notes': {'P5', 'P6', 'P7', 'P8', 'P19', 'P20', 'P21', 'P22'},
    'list': 'P4',
}
NEW_PROFILE = {
    'skip': {'P4', 'P5', 'P6', 'P7', 'P14', 'P15', 'P16', 'P17', 'P18', 'P19'},
    'notes': set(),
    'list': 'P8',
}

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
    """Nom de style → (gras, italique, masqué, exposant), héritage.
    « masqué » : text:display="none" ; « exposant » : text-position super."""
    raw = {}
    for root in (styles_root, content_root):
        for st in root.iter(q('style', 'style')):
            if st.get(q('style', 'family')) != 'text':
                continue
            name = st.get(q('style', 'name'))
            props = st.find(q('style', 'text-properties'))
            bold = italic = hidden = superscript = None  # None : hérité
            if props is not None:
                fw = props.get(q('fo', 'font-weight'))
                fs = props.get(q('fo', 'font-style'))
                position = props.get(q('style', 'text-position'))
                if fw:
                    bold = fw in ('bold', '900', '700')
                if fs:
                    italic = fs == 'italic'
                if props.get(q('text', 'display')) is not None:
                    hidden = props.get(q('text', 'display')) == 'none'
                if position is not None:
                    superscript = position.startswith('super')
            raw[name] = {
                'parent': st.get(q('style', 'parent-style-name')),
                'bold': bold, 'italic': italic, 'hidden': hidden,
                'superscript': superscript,
            }

    def resolve(name, seen=None):
        seen = set() if seen is None else seen
        if not name or name in seen or name not in raw:
            return (False, False, False, False)
        seen.add(name)
        e = raw[name]
        b, i, h, sup = e['bold'], e['italic'], e['hidden'], e['superscript']
        if b is None or i is None or h is None or sup is None:
            pb, pi, ph, ps = resolve(e['parent'], seen)
            b = pb if b is None else b
            i = pi if i is None else i
            h = ph if h is None else h
            sup = ps if sup is None else sup
        return (bool(b), bool(i), bool(h), bool(sup))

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
            b, i, h, sup = smap.get(ch.get(q('text', 'style-name')), (False, False, False, False))
            inner = render_inline(ch, smap, notes, note_ctx)
            if h and i and inner:
                # texte masqué italique = contenu corrigé d'une annotation
                # « skrid orin » ; le sentinelle \u0004 le marque, le
                # post-traitement de main() rétablit « so » et le retire
                inner = '\u0004' + inner + '\u0004'
            elif h and inner:
                # texte masqué non italique (crochets et « so » des
                # annotations, étiquettes « Littré », [sic]…) : sentinelle
                # \u0006, rendue en bulle-astérisque par l'application ;
                # le post-traitement retire celles des annotations
                inner = '\u0006' + inner + '\u0006'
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
            # Les notes ont déjà leur propre appel <sup class="fn"> :
            # ne pas surélever le span qui contient text:note. L'exposant
            # reste à l'extérieur du gras/italique pour l'analyseur.
            if sup and inner.strip() and ch.find('.//' + q('text', 'note')) is None:
                inner = '<sup>' + inner + '</sup>'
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
        elif tag in (q('text', 'p'), q('text', 'h')):
            # paragraphe imbriqué : corps de note à plusieurs paragraphes
            # (75 cas — note de l'annotateur insérée avant la note d'origine,
            # ex. note 663 « oxycrat ») — séparateur \u0005, rendu en retour
            # à la ligne dans l'application
            if out:
                out.append('\u0005')
            out.append(render_inline(ch, smap, notes, note_ctx))
        elif len(ch):
            out.append(render_inline(ch, smap, notes, note_ctx))
        elif ch.text:
            out.append(esc(ch.text))
        if tail:
            out.append(esc(tail))
    return ''.join(out)

# --------------------------------------------------------------- classification
# P23 de l'ancienne source est une entrée (pratel), pas une note.
MARKER_RE = r'^\s*\[DBFV[^\]]*\]\s*'


def profile_for(style_names):
    """Choisit la classification des styles de paragraphes de la source."""
    return NEW_PROFILE if {'P8', 'P9', 'P10'}.issubset(style_names) else OLD_PROFILE

def _pre_char(s, i):
    """Caractère significatif avant la position i (sentinelles \\u0006 et
    balises HTML sautées)."""
    j = i - 1
    while j >= 0:
        c = s[j]
        if c == '\u0006':
            j -= 1
        elif c == '>':
            k = s.rfind('<', 0, j)
            j = (k - 1) if k != -1 else -1
        else:
            return c
    return ' '

def _post_char(s, i):
    """Caractère significatif après la position i (sentinelles \\u0006 et
    balises HTML sautées)."""
    j, n = i, len(s)
    while j < n:
        c = s[j]
        if c == '\u0006':
            j += 1
        elif c == '<':
            k = s.find('>', j)
            j = (k + 1) if k != -1 else n
        else:
            return c
    return ' '

def strip_page_marker(m):
    """Marqueur de page [DBFV, p. N] : remplacé par une espace, sauf s'il est
    collé des deux côtés à un caractère de mot — il est alors inséré à
    l'intérieur d'un mot coupé par un saut de page (« spagno[DBFV, p. 213]
    ligiah ») et doit être retiré sans espace, pour rejoindre le mot."""
    pre = _pre_char(m.string, m.start())
    post = _post_char(m.string, m.end())
    glued = re.match(r'[\w’\u00a0-]', pre) and re.match(r'[\w\u00a0-]', post)
    return '' if glued else ' '


def section_heading(el):
    """Titre de section « CH », « S », « T »… avec marque de page éventuel.

    Le style du titre n'est pas significatif : les sections A à Z peuvent
    utiliser plusieurs styles selon la conversion DOC → ODT. La fonction n'est
    appelée que pour les paragraphes déjà classés comme titres ou notes.
    """
    text = ''.join(el.itertext()).strip()
    match = re.fullmatch(r'(?:\[(?:DBFV,\s*)?p\.\s*\d+\]\s*)?([A-Z]{1,2})', text)
    return match.group(1) if match else None


def starts_dictionary_entry(html):
    """Reconnaît un article, sans confondre une note commençant par « ‘t »."""
    match = re.match(r'^\s*<b>([^<]+)</b>(.*)$', html, re.S)
    if not match:
        return False
    label, rest = match.groups()
    if re.match(r'^\s*,', rest):
        return True
    # Une lettre seule, parfois entre guillemets, introduit une note de
    # prononciation ; un mot ou une forme plus longue est une vedette.
    if re.fullmatch(r"['‘’“”]*[A-Za-z]['‘’“”]*", label.strip()):
        return False
    return True


def fix_skrid_orin(html, stats):
    """Rétablit la mention « so » des annotations « skrid orin » qui en sont
    dépourvues, d'après la sentinelle \\u0004 (texte masqué italique), puis
    retire les sentinelles des groupes d'annotation (\\u0004 comme \\u0006 :
    crochets et « so » sont consommés par la bulle). Les crochets sans texte
    masqué italique ([sic], [que cela]…) ne sont pas des annotations et ne
    sont pas touchés — leurs sentinelles \\u0006 restent en place (bulles)."""
    def fix(m):
        g = m.group(0)
        if '\u0004' not in g:
            return g
        g = g.replace('\u0004', '').replace('\u0006', '')
        if not re.search(r'\bso\s*(?:</[^>]+>\s*)*$', g[:-1]):
            g = g[:-1] + ' so]'
            stats['so_ajoutes'] += 1
        return g
    out = re.sub(r'\u0006?\[[^\[\]]*\]\u0006?', fix, html)
    stats['sentinelles_restantes'] += out.count('\u0004')
    stats['masques'] += out.count('\u0006')
    return out

def fix_source_formatting(html, stats):
    """Répare les défauts de balisage repérés dans la source numérisée.

    Ces corrections sont reproductibles à partir d'un nouvel ODT : elles
    restaurent les notices grammaticales, le trait d'union et les graphies
    signalées. Les cas sont aussi consignés dans anomalies-source.md.
    """
    replacements = [
        # notices « v. a. et n. » avec n. en texte simple ou en gras
        ('v. a.</i> et n.', 'v. a.</i> et <i>n.</i>'),
        ('v. a.</i> et <b>n.</b>', 'v. a.</i> et <i>n.</i>'),
        # nouiein, santuhein et -ein après pahum : v. a, ou v. a sans point
        ('v. a, ', '<i>v. a.</i> '),
        ('v. a extrémiser', '<i>v. a.</i> extrémiser'),
        # armerhein/amerhein : point manquant après « a » dans « v. a. »
        ('<i>v.</i> <i>a </i>', '<i>v.</i> <i>a.</i> '),
        # OCR : « 1 » pris pour « l » dans klohad et klauet
        ('<b>k1ohad</b>', '<b>klohad</b>'),
        ('divougen k1auet', 'divougen klauet'),
        # merboriein : le trait d'union appartient à la variante mor-
        ('<b>mor</b>-', '<b>mor-</b>'),
        # notices « v. a. » coupées par le style dans terén, diarrumein et grouien
        ('<i>v</i>. <i>a.</i>', '<i>v.</i> <i>a.</i>'),
        ('v.<i>a.</i>', 'v. <i>a.</i>'),
        # reval : point double après l'étiquette grammaticale « m. »
        ('<i>m.</i>. pl.', '<i>m.</i> pl.'),
        # hual : point isolé après la virgule, avant la notice « v. n. »
        ('<b>hual</b>, .<i>v. n.</i> huer.', '<b>hual</b>, <i>v. n.</i> huer.'),
        # ant et and : une seule entrée, avec les deux formes et leurs notices
        ('<b>ant</b>, <i>m.</i> pl.<b> eu</b> ; <b>and</b>, pl. <b>andeu</b>,',
         '<b>ant</b>, <b>and</b>, <i>m.</i> pl.<b> eu</b>, pl. <b>andeu</b>,'),
        ('<b>ant</b>, <i>m.</i> pl.<b> eu</b>\u00a0; <b>and</b>, pl. <b>andeu</b>,',
         '<b>ant</b>, <b>and</b>, <i>m.</i> pl.<b> eu</b>, pl. <b>andeu</b>,'),
        # bauzér et bauzet : une seule entrée dans leur paragraphe commun
        ('<b>bauzér</b>, <i>m.</i> pl. <b>ieu</b> ; <b>bauzet</b>, <i>m.</i> pl. <b>eu</b>,',
         '<b>bauzér</b>, <b>bauzet</b>, <i>m.</i> pl. <b>ieu</b>, <i>m.</i> pl. <b>eu</b>,'),
        ('<b>bauzér</b>, <i>m.</i> pl. <b>ieu</b>\u00a0; <b>bauzet</b>, <i>m.</i> pl. <b>eu</b>,',
         '<b>bauzér</b>, <b>bauzet</b>, <i>m.</i> pl. <b>ieu</b>, <i>m.</i> pl. <b>eu</b>,'),
        # libr : graphies du comparatif et du superlatif signalées par A. Jamelot
        ('comp. <b>liproh</b>, sup. <b>lipran</b>',
         'comp. <b>libroh</b>, sup. <b>libran</b>'),
        # défauts typographiques et de balisage de la source
        ('<b>dihuañnein</b>, <i>v. a.</i> . épousseter.',
         '<b>dihuañnein</b>, <i>v. a.</i> épousseter.'),
        ('<b>huinoen</b>.<i>f.</i>', '<b>huinoen</b>, <i>f.</i>'),
        ('<b>lankreg</b>, <i>s.</i> . pl.', '<b>lankreg</b>, <i>s.</i> pl.'),
        ('<b>chifrour</b>, m . pl.', '<b>chifrour</b>, <i>m.</i> pl.'),
        ('<b>diglosadur</b>, m . action', '<b>diglosadur</b>, <i>m.</i> action'),
        ('<b>tafetas</b>, m, taffetas.', '<b>tafetas</b>, <i>m.</i> taffetas.'),
        ('<b>hoah</b>, conj. encore.', '<b>hoah</b>, <i>conj.</i> encore.'),
        ('<b>pétremant</b> <i>conj.</i>', '<b>pétremant</b>, <i>conj.</i>'),
        ('<b>al</b>,<i> adj</i>.', '<b>al</b>, <i>adj.</i>'),
        ('<b>bousellek</b>, <i>adj.</i> et <b>-lleg</b> <i>s.</i>',
         '<b>bousellek</b>, <i>adj.</i> et <b>-lleg</b>, <i>s.</i>'),
        ('<b>gloèuen</b>, f, pl.', '<b>gloèuen</b>, <i>f.</i> pl.'),
        ('<b>farsi, farseu</b>', '<b>farsi</b>, <b>farseu</b>'),
        # ponctuation de source non ambiguë
        ('<b>morhevrennein</b>, <i>v. n.</i> rêvasser (l’A.). -',
         '<b>morhevrennein</b>, <i>v. n.</i> rêvasser (l’A.).'),
        ('<i>oulm-Spagn</i>, du tilleul <b>oulmen</b>',
         '<i>oulm-Spagn</i>, du tilleul. <b>oulmen</b>'),
        ('<b>unañnenneu</b>, pl. quelques-uns (<i>F. V.</i> 17) <b>unañnik</b>',
         '<b>unañnenneu</b>, pl. quelques-uns (<i>F. V.</i> 17). <b>unañnik</b>'),
        ('<b>égilé</b>, <i>pron.</i> l’autre (<i>m.</i> et <i>f.</i>) ; les autres (<i>Hist. sant. 46</i>)',
         '<b>égilé</b>, <i>pron.</i> l’autre (<i>m.</i> et <i>f.</i>) ; les autres (<i>Hist. sant. 46</i>).'),
        ('<b>gleuig</b>, <i>m.</i> alouette (<i>Est</i>, 21)',
         '<b>gleuig</b>, <i>m.</i> alouette (<i>Est</i>, 21).'),
        ('<b>kroanùereh</b>, <b>-reah</b>, <i>m.</i> gueuserie',
         '<b>kroanùereh</b>, <b>-reah</b>, <i>m.</i> gueuserie.'),
        ('<b>né</b> en vers, pour la rime ; ordinairement',
         '<b>né</b> en vers, pour la rime ; ordinairement.'),
        # séparer la mention italique du point-virgule pour permettre son
        # rattachement à la vedette suivante
        ('<i> ; en </i><b>ankoéhenek</b>', '; <i>en </i><b>ankoéhenek</b>'),
        # kapoten : virgule structurelle et point hors des guillemets
        ('<b>-nned</b> femme qui porte le', '<b>-nned</b>, femme qui porte le'),
        ('« capot. »', '« capot ».'),
    ]
    for old, new in replacements:
        count = html.count(old)
        if count:
            stats['balisage_corrige'] += count
            html = html.replace(old, new)
    # Dans la conversion ODT, le point de certaines notices grammaticales
    # reste hors de la balise italique (« <i>m</i>. » au lieu de
    # « <i>m.</i> »). Rétablir le point dans l'étiquette permet à l'extraction
    # de distinguer la notice de la définition qui suit.
    html, count = re.subn(
        r'<i>(m|f|adv|pron|interj|adj|part|conj|int|suff|inf|loc|art|prép|prep|subst|réfl|superl|interrog|impers)</i>\.',
        r'<i>\1.</i>', html)
    if count:
        stats['balisage_corrige'] += count
    # La ponctuation de liste est hors du suffixe, même si la conversion ODT
    # l'a incluse dans sa balise en gras (« <b>-ein,</b> »).
    html, count = re.subn(r'<b>([-–—][\w’\'-]+)([,;])(</b>)',
                          r'<b>\1</b>\2', html)
    if count:
        stats['balisage_corrige'] += count
    # Espaces parasites avant le point abréviatif dans les notices.
    html, count = re.subn(r'\b(pl|m|f|n) \.', r'\1.', html)
    if count:
        stats['balisage_corrige'] += count
    return html


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SRC
    z = zipfile.ZipFile(src)
    styles_root = ET.fromstring(z.read('styles.xml'))
    content_root = ET.fromstring(z.read('content.xml'))
    smap = char_style_map(styles_root, content_root)

    body = content_root.find(q('office', 'body'))
    text = body.find(q('office', 'text'))
    style_names = {el.get(q('text', 'style-name')) for el in text
                   if el.tag in (q('text', 'p'), q('text', 'h'))}
    profile = profile_for(style_names)
    skip_styles = profile['skip']
    note_styles = profile['notes']
    list_style = profile['list']
    default_out = 'DBFV-cleaned.html'
    out = sys.argv[2] if len(sys.argv) > 2 else default_out
    out_notes = sys.argv[3] if len(sys.argv) > 3 else out.replace('DBFV-cleaned', 'notes').replace('.html', '.json')

    notes = []
    parts = []
    note_ctx = {'n': 0, 'vedette': ''}
    counts = {}
    stats = {'so_ajoutes': 0, 'sentinelles_restantes': 0, 'masques': 0,
             'balisage_corrige': 0}
    pending_section = None
    section_notes = []

    for el in text:
        if el.tag not in (q('text', 'p'), q('text', 'h')):
            continue
        style = el.get(q('text', 'style-name')) or '?'
        counts[style] = counts.get(style, 0) + 1
        if style in skip_styles:
            heading = section_heading(el)
            if heading:
                pending_section = '<b>' + heading + '</b>'
                section_notes = []
            continue
        note_ctx['fresh'] = True
        html = render_inline(el, smap, notes, note_ctx)
        html = re.sub(r'[^\S\u00a0]+', ' ', html).strip()
        if not html:
            continue
        html = fix_skrid_orin(html, stats)
        if style == list_style:
            html = re.sub(r'^\d+[.]?\s*', '', html)
        if style in note_styles and pending_section is None:
            notes.append({
                'type': 'paragraphe-note-' + style,
                'no': len(notes) + 1,
                'contexte': note_ctx.get('vedette', ''),
                'html': html,
            })
            continue
        if html == 'xxx':
            continue
        # marques de pages masquées : « [\u0006DBFV, \u0006p. 412]\u0006 » —
        # les sentinelles à l'intérieur des crochets cassent les regex simples
        # ci-dessous ; retrait d'abord, sentinelles comprises (à supprimer
        # comme les marques de pages non masquées). Le marqueur peut être
        # inséré à l'intérieur d'un mot (saut de page) : strip_page_marker
        # décide entre retrait pur et remplacement par une espace.
        html = re.sub(r'\u0006?\[\u0006?DBFV[^\]]*\]\u0006?', strip_page_marker, html)
        html = re.sub(MARKER_RE, '', html)
        html = re.sub(r'\s*\[DBFV[^\]]*\]\s*', strip_page_marker, html)   # marques de pages en milieu de texte
        # la conversion DOC→ODT produit des marqueurs « [p. N] » (parfois avec
        # « (pajenn …) ») au lieu de « [DBFV, p. N] » ; même traitement
        html = re.sub(r'\[p\.\s*\d+(?:\s+\([^\]]*\))?\]', strip_page_marker, html)
        # Numéros d'homonymes en tête d'entrée (« 2. <b>bah</b>… »). Le
        # marqueur de page peut laisser des espaces avant le numéro ; le `l.`
        # est l'OCR du `1.` dans la série mélein/mélen. La lignée HTML retirait
        # ces numéros avec les <li data-list-text> : faire le même traitement
        # pour tous les styles de paragraphes.
        html = re.sub(r'^\s*(?:\d+[.,;]?|[lI]\.)\s+(?=<b>)', '', html)
        html = re.sub(r'[^\S\u00a0]+', ' ', html.replace('\u0005', ' ')).strip()   # par sécurité : pas de \u0005 dans le flux
        # Vedettes restées en texte simple dans l'ODT, suivies immédiatement
        # d'une notice grammaticale (« pilér, <i>m.</i>… »). Rétablir le gras
        # structurel permet à l'extracteur de les reconnaître comme articles.
        html = re.sub(r"^([\w’'-]+), (?=<i>(?:m|f|n|v|adj|adv|pron|conj|interj|int|suff|prép|prep|part|pl|sg|fém|réfl)\.)",
                      r'<b>\1</b>, ', html)
        html = fix_source_formatting(html, stats)
        if pending_section is not None:
            if starts_dictionary_entry(html):
                if section_notes:
                    parts.append(pending_section + ' ' + ' '.join(section_notes))
                pending_section = None
                section_notes = []
            else:
                # Dans une note de section, une initiale en gras (« <b>z</b>
                # initial… ») n'est pas une vedette : la laisser en texte simple
                # pour que l'extracteur conserve le titre de section seul.
                if not section_notes:
                    html = re.sub(r'^<b>([A-Za-z])</b>(?=\s)', r'\1', html)
                section_notes.append(html)
                continue
        parts.append(html)

    if pending_section is not None and section_notes:
        parts.append(pending_section + ' ' + ' '.join(section_notes))

    # Les notes extraites dans render_inline n'ont pas passé par le
    # post-traitement du corps principal : leurs sentinelles \u0004 doivent
    # aussi être consumées pour former une seule bulle de correction.
    for note in notes:
        note['html'] = fix_skrid_orin(note['html'], stats)

    flow = ' \u0001 '.join(parts)
    title = 'DBFV nettoyé ODT — ' + os.path.basename(src)
    with open(out, 'w', encoding='utf-8') as f:
        f.write('<!DOCTYPE html>\n<html lang="fr">\n<head><meta charset="UTF-8">'
                '<title>' + title + '</title></head>\n<body>\n<p>'
                + flow + '</p>\n</body>\n</html>')
    with open(out_notes, 'w', encoding='utf-8') as f:
        json.dump(notes, f, ensure_ascii=False, indent=1)

    print('Styles de paragraphes vus :', dict(sorted(counts.items())))
    print('Paragraphes de contenu :', len(parts))
    print('Annotations « so » rétablies :', stats['so_ajoutes'],
          '— sentinelles \\u0004 résiduelles :', stats['sentinelles_restantes'],
          '— passages masqués \\u0006 (bulles) :', stats['masques'])
    print('Balisages de source corrigés :', stats['balisage_corrige'])
    print('Notes mises de côté :', len(notes),
          '(text:note :', sum(1 for n in notes if n['type'] == 'text:note'), ')')
    print('Flux :', len(flow) // 1024, 'Ko')
    print('Écrit :', out)
    print('Écrit :', out_notes)

if __name__ == '__main__':
    sys.exit(main())
