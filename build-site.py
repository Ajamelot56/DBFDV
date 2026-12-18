#!/usr/bin/env python3
"""Construction du site publique (docs/) à partir du dictionnaire généré.

Copie dictionnaire-vannetais.html en docs/dictionnaire.html en y ajoutant un
pied de page (accueil, remerciements). Les autres pages de docs/ sont
statiques. Usage : python3 build-site.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / 'dictionnaire-vannetais.html'
DST = ROOT / 'docs' / 'dictionnaire.html'

FOOTER = ('<footer style="margin-top:40px;padding-top:10px;border-top:1px solid #b98a5d;'
          'text-align:center;font-size:.9em;color:#666">'
          '<a href="index.html" style="color:#8B4513">Accueil</a> · '
          '<a href="remerciements.html" style="color:#8B4513">Remerciements</a></footer>')

html = SRC.read_text(encoding='utf8')
if '</body>' not in html:
    raise SystemExit('balise </body> introuvable dans la source')
DST.write_text(html.replace('</body>', FOOTER + '\n</body>'), encoding='utf8')
print(f'Écrit : {DST}')
