#!/usr/bin/env python3
"""Construction du site publique (docs/) à partir du dictionnaire généré.

Copie dictionnaire-vannetais.html en docs/index.html en y ajoutant un pied de
page (à propos, aide, code source). Les pages secondaires sont statiques.
Usage : python3 build-site.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / 'dictionnaire-vannetais.html'
DST = ROOT / 'docs' / 'index.html'

FOOTER = ('<footer style="margin-top:40px;padding-top:10px;border-top:1px solid #b98a5d;'
          'text-align:center;font-size:.9em;color:#666">'
          '<a href="a-propos.html" style="color:#8B4513">À propos</a> · '
          '<a href="aide.html" style="color:#8B4513">Aide</a> · '
          '<a href="https://github.com/Ajamelot56/DBFDV" style="color:#8B4513">'
          "Github</a></footer>")

html = SRC.read_text(encoding='utf8')
if '</body>' not in html:
    raise SystemExit('balise </body> introuvable dans la source')
DST.write_text(html.replace('</body>', FOOTER + '\n</body>'), encoding='utf8')
print(f'Écrit : {DST}')
