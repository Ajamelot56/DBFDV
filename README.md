# DBFDV — Dictionnaire breton-français (vannetais) en ligne

Publication en ligne, consultable et searchable, du *Dictionnaire breton-français*
vannetais d'Émile Ernault (1904), numérisé à partir du fichier source fourni par
François Louis. Le gras et l'italique d'origine sont conservés (gras = haut-vannetais,
italique = bas-vannetais) ; les notes de bas de page et les annotations de correction
 (« … so ») sont affichées dans les articles.

## Publication

Le site est servi par **GitHub Pages** depuis le dossier `docs/` de la branche `master` :

- `docs/index.html` — l'application de consultation (générée, voir ci-dessous) ;
- `docs/a-propos.html` — page « À propos » (source, numérisation, crédits) ;
- `docs/aide.html` — page « Aide » (mode d'emploi de la recherche).

Après chaque modification du dictionnaire, régénérer puis pousser :

```bash
python3 build-site.py          # docs/index.html à partir de dictionnaire-vannetais.html
git add -A && git commit -m "…" && git push
```

L'URL du site est `https://ajamelot56.github.io/DBFDV/` (activation de Pages dans les
réglages du dépôt si ce n'est pas déjà fait : *Settings → Pages → Deploy from a branch →
master /docs*).

## Régénération du dictionnaire

Pipeline en deux étapes :

```bash
python3 clean-odt-001.py DBFV_2026_12_21.odt \
  DBFV-cleaned-odt-002.html notes-odt-002.json             # ODT → HTML nettoyé + notes
~/.nvm/versions/node/v22.19.0/bin/node extract_003.js DBFV-cleaned-odt-002.html
node tests/test-regression.js                             # suite de régression
```

Sorties : `dictionnaire-vannetais.html` (application autonome) et
`dictionnaire-vannetais.json` (données). Le test vérifie notamment une empreinte
sha256 du corpus : si un correctif modifie légitimement le texte, recalculer l'empreinte
dans `tests/test-regression.js`.

## Fichiers

| Fichier | Rôle |
|---|---|
| `DBFV_2026_08_12.odt`, `DBFV_2026_12_21.odt`, `DBFV.pdf` | sources (numérisation F. Louis ; la version du 21 décembre 2026 est la source courante) |
| `GOV_P_DBFVSup.odt` | supplément, pas encore traité |
| `clean-odt-001.py` | nettoyage ODT → HTML + extraction des notes (profils de styles anciens et nouveaux) |
| `DBFV-cleaned-odt-002.html`, `notes-odt-002.json` | source nettoyée et notes de la génération courante |
| `extract_003.js` | extraction des articles + génération de l'application |
| `dictionnaire-vannetais.{html,json}` | application et données générées |
| `build-site.py` | construction de `docs/index.html` |
| `tests/test-regression.js` | suite de régression |
| `anomalies-source.md` | rapport d'erreurs pour le numériseur (non suivi par Git) |

## Signalement d'erreurs

Ouvrir une issue sur le [dépôt GitHub](https://github.com/Ajamelot56/DBFDV).
