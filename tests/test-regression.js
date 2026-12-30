// Tests régressifs du dictionnaire vannetais — cible : dictionnaire-vannetais.html
// Usage : node test-regression-009.js
const fs = require('fs');
const path = '/home/antoine/Bureau/Projets/DBFDV/dictionnaire-vannetais.html';
const html = fs.readFileSync(path, 'utf8');
const js = html.match(/<script>([\s\S]*)<\/script>/)[1];

// stub DOM minimal
const elements = {};
function el(id) {
  if (!elements[id]) elements[id] = {
    innerHTML: '', value: '',
    listeners: {},
    addEventListener(ev, fn) { this.listeners[ev] = fn; },
    querySelectorAll() { return []; }
  };
  return elements[id];
}
const document = { getElementById: el, addEventListener() {}, querySelectorAll() { return []; } };

const location = { search: '', pathname: '/DBFDV/' };
const history = { pushes: [], pushState(state, title, url) { this.pushes.push(url); } };
const window = { addEventListener(ev, fn) { (this.listeners = this.listeners || {})[ev] = fn; } };
const run = new Function('document', 'window', 'location', 'history', js + '\n;return { search, entries, getResults: () => lastResults, PAGE };')(document, window, location, history);

function q(term) {
  el('inputTextArea').value = term;
  run.search();
  return { n: run.getResults().length, html: el('results').innerHTML, results: run.getResults() };
}

let fails = 0;
function check(name, cond, info) {
  console.log((cond ? 'OK   ' : 'ÉCHEC') + '  ' + name + (cond ? '' : '  — ' + info));
  if (!cond) fails++;
}

// 1. rennes → Roan/Roehon en tête (l'ordre relatif est départagé par la densité)
const r1 = q('rennes');
const titles1 = r1.results.slice(0, 6).map(s => s.e.vedette);
check('rennes : 6 résultats', r1.n === 6, 'n=' + r1.n);
check('rennes : Roan ou Roehon en tête', titles1[0] === 'Roan' || titles1[0] === 'Roehon', titles1.join(' | '));
check('rennes : Roehon et Roan dans les 2 premiers', ['Roan', 'Roehon'].every(t => titles1.slice(0, 2).includes(t)), titles1.join(' | '));

// 2. cheleu : article mot complet en tête (100), cheleueréz en préfixe de vedette (65)
const r2 = q('cheleu');
check('cheleu : 2 résultats (cheleu puis cheleueréz)', r2.n === 2 && r2.results[0].e.vedette === 'cheleu' && r2.results[1].e.vedette === 'cheleueréz',
  'n=' + r2.n + ' ' + r2.results.map(s => s.sc + ':' + s.e.vedette).join(','));
check('cheleu : <mark> dans la vedette', r2.html.includes('<mark>cheleu</mark>'), r2.html.slice(0, 200));

// 2 bis. bara → vedette exacte au-dessus des vedettes composées, même plus denses
const rb2 = q('bara');
const vt2 = rb2.results.map(s => s.e.vedette.replace(/<[^>]+>/g, ''));
check('bara : « bara » en 1er', vt2[0] === 'bara', rb2.results.slice(0, 3).map(s => s.sc + ':' + s.e.vedette).join(', '));
check('bara : digourhennadurig bara et digreùen er bara après', vt2.indexOf('digourhennadurig bara') > 0 && vt2.indexOf('digreùen er bara') > 0, vt2.slice(0, 4).join(' | '));

// 3. articles clés
const r3 = q('tennaj');
check('tennaj : trouvé', r3.n > 0 && r3.results.some(s => /tennaj/.test(s.e.vedette + JSON.stringify(s.e.heads))), 'aucun');
const r4 = q('biùandér');
check('biùandér : 1er = biùandér', r4.results[0] && r4.results[0].e.vedette === 'biùandér', r4.results.slice(0, 3).map(s => s.e.vedette).join(','));
const r5 = q('abiet ged er guin');
check('« abiet ged er guin » : trouvé', r5.n > 0 && r5.results.some(s => s.e.vedette === 'abiet ged er guin'), 'aucun');
const r6 = q('kahaden');
check('kahaden → kahadel en tête', r6.results[0] && r6.results[0].e.vedette === 'kahadel', r6.results.slice(0, 3).map(s => s.e.vedette).join(','));
const r7 = q('kanneréz');
check('kanneréz : présent', r7.n > 0, 'aucun');

// 4. « a » paginé (bouton)
const r8 = q('a');
check('« a » : paginé (bouton plus)', r8.html.includes('moreBtn'), 'pas de bouton');
check('« a » : 50 affichés', (r8.html.match(/class="entry/g) || []).length === 50, String((r8.html.match(/class="entry/g) || []).length));

// 5. intégrité du corpus
check('0 article sans corps ni annotation', run.entries.every(e => (e.body && e.body.length > 0) || e.annotationsPlain),
  run.entries.filter(e => !e.body && !e.annotationsPlain).length + ' vides');
check('pas de sentinelle \\u0001', run.entries.every(e => !/\u0001/.test(e.body + e.vedette)), '');
check('toutes vedettes non vides', run.entries.every(e => e.vedette && e.vedette.trim()), '');
const bodyWithoutMarkup = s => (s || '')
  .replace(/<sup class="fn"[^>]*>[\s\S]*?<\/sup>/g, '')
  .replace(/<[^>]+>/g, '')
  .replace(/\s+$/, '');
check('ponctuation finale : aucun ; , : en fin de corps', run.entries.every(e =>
  !/[;:,]$/.test(bodyWithoutMarkup(e.body))),
  run.entries.filter(e => /[;:,]$/.test(bodyWithoutMarkup(e.body))).slice(0, 5).map(e => e.vedette).join(','));

// 6. zones
const z1 = q('roan');
check('roan : zones head+head+body', JSON.stringify(z1.results.slice(0, 3).map(s => s.zone)) === JSON.stringify(['head', 'head', 'body']), z1.results.slice(0, 3).map(s => s.zone + ':' + s.e.vedette).join(', '));
const z2 = q('amoèdel');
check('amoèdel : zone bold', z2.results[0] && z2.results[0].zone === 'bold', z2.results.slice(0, 2).map(s => s.zone + ':' + s.e.vedette).join(', '));
const z3 = q('behiér');
check('behiér : forme fléchie de bah déplacée en annotation (zone anno)', z3.results[0] && z3.results[0].zone === 'anno'
  && z3.results[0].e.vedette === 'bah', z3.results.slice(0, 2).map(s => s.zone + ':' + s.e.vedette).join(', '));

// 7. articles du chantier d'extraction
for (const w of ['-a', 'greilh', 'meurbet', 'rehadein', 'askornet', 'ankoéhenek', 'unañnik']) {
  const r = q(w);
  check('recherche « ' + w + ' » : 1er = ' + w, r.results[0] && r.results[0].e.vedette === w, r.results.slice(0, 2).map(s => s.zone + ':' + s.e.vedette).join(', '));
}
const rDih = q('dihaud');
check('dihaud : contient désentraver', rDih.results[0] && /désentraver/.test(rDih.results[0].e.body), rDih.results[0] ? rDih.results[0].e.body.slice(-80) : 'aucun');
const rSans = q('sans');
check('sans : au moins 1 résultat', rSans.n > 0, '0');

// 9. notes de bas de page : appel ancré + bloc de notes visible en fin d'article
const rfn = q('abafein');
check('abafein : appel de note 1 ancré après « s’abattre »', /s’abattre<sup class="fn"[^>]* data-n="1">1<\/sup>/.test(rfn.html), 'pas d\'appel');
check('abafein : bloc de notes visible avec le contenu', /class="notes"><div class="note" data-n="1"><span class="n-n">1<\/span><b>abattre<\/b>[^]*S’apaiser/.test(rfn.html), 'bloc absent');
check('abafein : la note est cherchable (zone notes)', rfn.results.some(s => s.zone === 'notes') || /class="notes"/.test(rfn.html), 'zone notes absente');
// recherche dans les notes : un mot présent seulement dans une note doit renvoyer
// l'article, en zone « notes » (20), sous tout résultat du corps
const rnLittré = q('ressentiment');   // présent dans la note d'abafein, pas dans son corps
check('ressentiment : trouvé via les notes', rnLittré.results.length > 0 && rnLittré.results.some(s => s.e.vedette === 'abafein' && s.zone === 'notes'), rnLittré.results.slice(0, 3).map(s => s.zone + ':' + s.e.vedette).join(', '));
const rnCorps = q('abattre');   // dans le corps ET la note : le corps prime
const rankAbafein = rnCorps.results.find(s => s.e.vedette === 'abafein');
check('abattre : l\'article au corps (30) prime sur la note (20)', rankAbafein && rankAbafein.sc >= 30, rankAbafein ? String(rankAbafein.sc) : 'absent');
check('aucun marqueur \\u0002 résiduel', run.entries.every(e => !/\u0002/.test(e.body + e.plain)), '');
// renumérotation par article : les numéros des appels d'un article multi-notes
// redémarrent à 1 et suivent l'ordre des appels
const multiEntry = run.entries.find(e => (e.notesHtml.match(/class="note"/g) || []).length >= 2);
check('renumérotation : numéros 1..n dans l\'ordre', (() => {
  if (!multiEntry) return false;
  const nums = [...multiEntry.notesHtml.matchAll(/data-n="(\d+)"/g)].map(m => +m[1]);
  const calls = [...multiEntry.body.matchAll(/data-n="(\d+)"/g)].map(m => +m[1]);
  return nums.join(',') === nums.map((_, i) => i + 1).join(',') && calls.join(',') === nums.join(',');
})(), multiEntry ? multiEntry.vedette : 'aucun article multi-notes');

// 8. surlignage : mot complet vs partie de mot
// « cheleu » : préfixe de vedette (65) → mode partie de mot : préfixe surligné
// dans la vedette de cheleueréz ; l'article cheleu (mot complet, 100) sans marque interne
const rc = q('cheleu');
check('cheleu : partie de mot surlignée (<mark>cheleu</mark>eréz)', /<mark>cheleu<\/mark>eréz/.test(rc.html), 'pas de marque de préfixe');
// « cheleuer » : préfixe de vedette (65) → partie de mot surlignée
const rcs = q('cheleuer');
check('cheleuer : 1 résultat, score 65', rcs.n === 1 && rcs.results[0].sc === 65, rcs.results.slice(0, 3).map(s => s.sc + ':' + s.e.vedette).join(', '));
check('cheleuer : partie de mot surlignée (<mark>cheleuer</mark>éz)', /<mark>cheleuer<\/mark>éz/.test(rcs.html), rcs.html.slice(0, 200));
// « ren » : rankad (préfixe 65) → préfixe surligné dans la vedette (variante renkad)
const rr = q('ren');
const rk = rr.results.find(s => s.e.vedette === 'rankad');
check('ren : rankad score 65', !!rk && rk.sc === 65, rr.results.slice(0, 3).map(s => s.sc + ':' + s.e.vedette).join(', '));
const rkHtml = rr.html.split('class="entry').filter(x => x.includes('rankad'))[0] || '';
check('ren : préfixe surligné dans la vedette de rankad', /<mark>ren<\/mark>/.test(rkHtml), rkHtml.slice(0, 150));
// « rennes » → Roan/Roehon (75, whole) : marque en mot entier seulement ;
// dereu/kuign (30, partial) : marque interne dans « étrennes »
const r1b = q('rennes');
const roan = r1b.html.split('<div class="entry zone-').filter(x => x.startsWith('head'));
check('rennes : Roan/Roehon sans marque interne', roan.every(x => !/[\p{L}]<mark>|<mark>[^<]*<\/mark>[\p{L}]/u.test(x)), 'marque interne dans une entrée whole');
const dereu = r1b.html.split('<div class="entry zone-').filter(x => x.startsWith('body') && x.includes('dereu'))[0] || '';
check('rennes : dereu marque ét<mark>rennes</mark> en interne', /ét<mark>rennes<\/mark>/.test(dereu), dereu.slice(0, 150));

// 10. variantes à segments multiples : « hum hoal-gonportein » est UNE variante
// (deux gras séparés par une espace), jamais « hum, hoal-gonportein »
const humEntry = run.entries.find(e => e.vedette === 'hum hoal-gonduiein');
check('hum hoal-gonduiein : variante unique « hum hoal-gonportein »', !!humEntry
  && JSON.stringify(humEntry.variants.map(v => v.text)) === JSON.stringify(['hum hoal-gonportein']),
  humEntry ? JSON.stringify(humEntry.variants.map(v => v.text)) : 'article absent');
check('hum hoal-gonduiein : rendu sans virgule parasite', (() => {
  if (!humEntry) return false;
  el('inputTextArea').value = 'hum hoal';
  run.search();
  const out = el('results').innerHTML;
  return out.indexOf('hum, hoal-gonportein') === -1
    && /<b>hum<\/b> <b>hoal-gonportein<\/b>/.test(out);
})(), 'rendu inattendu');

// 11. participe en gras après abréviation (« v. a. p. lausket ») : pas d'article
// parasite ; lauskein garde ses variantes, les annotations en tête de vedette
// et son corps complet
const rLau = q('lauskein');
check('lauskein : 1er article, annotations en tête et corps complet', rLau.n >= 1 && rLau.results[0].e.vedette === 'lauskein'
  && /lausket<\/b><\/span>, <span class="form"><i>lesket<\/i><\/span>/.test(rLau.results[0].e.headHtml)
  && /^lâcher, relâcher/.test(rLau.results[0].e.body.replace(/<[^>]+>/g, '')),
  rLau.results.map(s => s.e.vedette).join(','));
check('lausket : jamais vedette', !run.entries.some(e => e.vedette === 'lausket'), 'vedette parasite');
// 12. conjonction entre variantes conservée (champ sep), rendue à la place de la virgule
const diloj = run.entries.find(e => e.vedette === 'diloj');
check('diloj : deux variantes avec sep « ou »', !!diloj
  && JSON.stringify(diloj.variants.map(v => v.text)) === JSON.stringify(['groeit en des Jak diloj', 'Jil diloj'])
  && diloj.variants[1].sep === 'ou', diloj ? JSON.stringify(diloj.variants) : 'article absent');
check('diloj : rendu « … ou … » sans virgule', (() => {
  el('inputTextArea').value = 'diloj';
  run.search();
  const out = el('results').innerHTML;
  return /groeit en des Jak <mark>diloj<\/mark><\/i> <span class="sep">ou<\/span> <i>Jil <mark>diloj<\/mark>/.test(out)
    && out.indexOf('diloj</i>, Jil') === -1;
})(), 'rendu inattendu');
// recherche exacte sur une variante coordonnée
const rJil = q('Jil diloj');
check('« Jil diloj » : diloj en tête (vedette exacte de variante)', rJil.results[0] && rJil.results[0].e.vedette === 'diloj', rJil.results.slice(0, 2).map(s => s.e.vedette).join(','));
// 13. pluriels coordonnés : « botellen » est une forme de botel, pas un article
check('botellen : pas de vedette propre', !run.entries.some(e => e.vedette === 'botellen'), 'vedette parasite');
const rBot = q('botellen');
check('botellen : retrouvé via botel', rBot.results.length > 0 && rBot.results[0].e.vedette === 'botel', rBot.results.slice(0, 2).map(s => s.e.vedette).join(','));

// 14. empreinte du corpus : toute modification du texte (vedettes,
// variantes, corps) ou du nombre d'articles doit être intentionnelle
const crypto = require('crypto');
let corpus = '';
for (const e of run.entries) {
  corpus += e.vedette + '|' + (e.variants || []).map(v => (v.sep || '') + ':' + v.text).join(',')
    + '|' + (e.headHtml || '') + '|' + e.body + '\n';
}
check('corpus : 11428 articles', run.entries.length === 11428, String(run.entries.length));
check('corpus : empreinte sha256', crypto.createHash('sha256').update(corpus).digest('hex')
  === 'ecc43db403bf70efd2786006d132d1f3b6cc59c934c5760c8c19863d24ee569c',
  crypto.createHash('sha256').update(corpus).digest('hex'));

// 15. graisse de la ligne de vedette : normale par défaut, <b> gras,
// segments italiques et conjonctions maigres (comme dans la source)
check('CSS : .vedette en graisse normale + .vedette b en gras',
  /\.vedette \{ font-weight: normal;/.test(html) && /\.vedette b \{ font-weight: bold; \}/.test(html), 'règles absentes');
const rLau2 = q('lauskein');
check('lauskein : variante italique non enveloppée en gras',
  /<b><mark>lauskein<\/mark><\/b><span class="sep">, <\/span><i>laukein<\/i><span class="sep">, <\/span><b>leskel<\/b>/.test(rLau2.html), rLau2.html.slice(0, 250));
const rIno = q('inojen');
check('inojen : mention dialectale en span.mention (maigre)',
  /<span class="mention">\(Lorient, Hennebont\)<\/span>/.test(rIno.html), rIno.html.slice(0, 300));

// 16. participes et formes coordonnées absorbés : jamais de vedette propre,
// contenu retrouvé dans l'article de base
const parasites = ['lausket', 'gañnet', 'goal-hroeit', 'gouiet', 'grateit', 'ledet', 'skoeit', 'taulet', 'tosta', 'botellen'];
check('participes/formes coordonnées : pas de vedette parasite',
  parasites.every(p => !run.entries.some(e => e.vedette === p)),
  parasites.filter(p => run.entries.some(e => e.vedette === p)).join(','));
const parents = { gañnet: 'genel', tosta: 'tostat', botellen: 'botel', grateit: 'gratat' };
check('contenu retrouvé dans la ligne de vedette ou le corps de l\'article de base', Object.entries(parents).every(([p, b]) => {
  const a = run.entries.find(e => e.vedette === b);
  const txt = ((a.annotationsPlain || '') + ' ' + a.body.replace(/<[^>]+>/g, ' ')).toLowerCase();
  return a && txt.includes(p);
}), JSON.stringify(parents));

// 17. coordination dans une définition : « humbl mat, et humblemant » reste
// dans l'article humbl (pas de vedette humblemant parasite)
const humbl = run.entries.find(e => e.vedette === 'humbl');
check('humbl : corps complet avec humblemant', !!humbl
  && /humbl mat<\/i>, et <b>humblemant<\/b>, <i>adv.<\/i> humblement\./.test(humbl.body),
  humbl ? humbl.body : 'article absent');
check('humblemant : pas de vedette propre', !run.entries.some(e => e.vedette === 'humblemant'), 'vedette parasite');
// 18. article de suffixe à tiret hors du gras : « -<b>ig</b> » après ieùek
const igArt = run.entries.find(e => e.vedette === '-ig');
check('-ig : article propre avec tiret maigre', !!igArt && igArt.vedetteHtml === '-<b>ig</b>'
  && /diminutifs de noms/.test(igArt.body), igArt ? igArt.vedetteHtml : 'article absent');
const ieuek = run.entries.find(e => e.vedette === 'ieùek');
check('ieùek : corps épuré', !!ieuek && /casanier\.$/.test(ieuek.body.replace(/<[^>]+>/g, '')), ieuek ? ieuek.body : 'absent');
const rIg = q('-ig');
check('-ig : retrouvé par la recherche', rIg.results.some(s => s.e.vedette === '-ig'), rIg.results.slice(0, 3).map(s => s.e.vedette).join(','));
// 19. participe après abréviation avec ponctuation et tiret (« , p. -seit ») :
// harmonisé avec les autres formes fléchies, déplacé en annotation de tête
check('kasat : participe -seit harmonisé en annotation', (() => {
  const k = run.entries.find(e => e.vedette === 'kasat');
  return k && /p\. -<span class="form"><b>seit<\/b><\/span>/.test(k.headHtml)
    && /haïr\./.test(k.body.replace(/<[^>]+>/g, '')) && !k.aliases;
})(), 'kasat modifié');

// 20. vedette en début de paragraphe sans notice et article long : « un »
// ne doit plus être absorbé dans uloh ; fenêtre de rattrapage élargie
check('un : notice allomorphe en titre, définition seule au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'un');
  const head = a ? a.headHtml.replace(/<[^>]+>/g, '') : '';
  const plain = a ? a.body.replace(/<[^>]+>/g, '') : '';
  return a && /dev\. voyelles/.test(head) && /Article indéf\./.test(head)
    && /^un, une\s*;/.test(plain) && !/dev\. voyelles/.test(plain);
})(), 'article un absent ou incomplet');
const uloh = run.entries.find(e => e.vedette === 'uloh');
check('uloh : corps épuré', !!uloh && /épineuse\.$/.test(uloh.body.replace(/<[^>]+>/g, '')), uloh ? uloh.body : 'absent');
// 21. articles restaurés par la même correction
check('groeit : article alphabétique restauré', (() => {
  const a = run.entries.find(e => e.vedette === 'groeit');
  return a && /accoutumé/.test(a.body);
})(), 'groeit absent');
check('ken : article restauré', run.entries.some(e => e.vedette === 'ken'), 'ken absent');

// 22. participe suivi de son verbe de référence : la notice « part. » et la
// forme accompagnent la vedette (ligne de vedette), le verbe de référence et
// la définition restent dans le corps (« derhel, part. dalhet, v. a. … »)
check('derhel : annotations en tête, définition complète', (() => {
  const a = run.entries.find(e => e.vedette === 'derhel');
  const txt = a ? ((a.annotationsPlain || '') + ' ' + a.body.replace(/<[^>]+>/g, '')) : '';
  return a && /part\. dalhet, v\. a\./.test(a.annotationsPlain || '')
    && /tenir, retenir/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'derhel incomplet');
check('disturel : annotations en tête, définition complète', (() => {
  const a = run.entries.find(e => e.vedette === 'disturel');
  return a && /part\. distaulet, v\. a\./.test(a.annotationsPlain || '')
    && /rejeter\./.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'disturel incomplet');
// aucun article réduit à la seule notice « part. »
check('aucun corps réduit à « part. »', !run.entries.some(e =>
  e.body.replace(/<[^>]+>/g, '').trim() === 'part.'), 'article résiduel');

// 23. adjectifs nus fusionnés avec leur nom, SANS hiérarchie : l'ordre de la
// source est conservé (adjectif en vedette, nom en variante), les deux
// cherchables
for (const [adj, nom] of [['bronnek', 'bronneg'], ['jalous', 'jalouz'], ['mañnous', 'mañnouz']]) {
  check(adj + ' : vedette avec variante « ' + nom + ' »', (() => {
    const a = run.entries.find(e => e.vedette === adj);
    return a && a.variants.some(v => v.text === nom);
  })(), adj + ' absent ou sans variante');
  check(nom + ' : pas de vedette propre', !run.entries.some(e => e.vedette === nom), 'vedette résiduelle');
  const rNom = q(nom);
  check(nom + ' : retrouvé via ' + adj, rNom.results[0] && rNom.results[0].e.vedette === adj,
    rNom.results.slice(0, 2).map(s => s.e.vedette).join(','));
}

// 24. recherche dans l'URL : soumission → ?q=…, chargement avec ?q=… →
// recherche rejouée
const rUrl = q('cheleu');
el('inputTextArea').value = 'cheleu';
el('searchForm').listeners.submit({ preventDefault() {} });
check('soumission : URL ?q=cheleu', history.pushes.some(u => u.includes('?q=cheleu')),
  JSON.stringify(history.pushes));
const location2 = { search: '?q=cheleu', pathname: '/DBFDV/' };
const history2 = { pushState() {} };
const window2 = { addEventListener() {} };
new Function('document', 'window', 'location', 'history', js)(document, window2, location2, history2);
check('chargement ?q=cheleu : champ prérempli et résultats affichés',
  el('inputTextArea').value === 'cheleu' && /cheleueréz/.test(el('results').innerHTML.replace(/<[^>]+>/g, '')),
  el('results').innerHTML.slice(0, 120));

// 25. annotations de la ligne de vedette : les formes bretonnes explicites
// rejoignent la zone titre (95), les notices et pluriels restent en zone anno
// (25), au-dessus des notes (20) et sous le corps (30) ; presentation plus
// discrète (CSS)
check('CSS : annotations plus petites et liseré zone-anno',
  /\.vedette \.anno \{ font-size: \.82em;/.test(html) && /\.zone-anno \{ border-left-color:/.test(html),
  'règles absentes');
const rDal = q('dalhet');
check('« dalhet » : forme de titre de derhel (zone head)', (() => {
  const s = rDal.results.find(x => x.e.vedette === 'derhel');
  return !!s && s.zone === 'head' && s.sc === 95 && s.e.headForms.includes('dalhet');
})(), rDal.results.slice(0, 3).map(s => s.e.vedette + ':' + s.zone).join(','));
const rAnno = q('behiér');
check('annotations : liseré zone-anno dans le rendu', /entry zone-anno/.test(rAnno.html), rAnno.html.slice(0, 200));
check('aucun article vide (corps ou annotations)', run.entries.every(e =>
  (e.body && e.body.trim()) || e.annotationsPlain), 'article vide');
check('chaque article a une ligne de vedette', run.entries.every(e => !!e.headHtml), 'headHtml absent');

// 26. citations entre parenthèses : elles rejoignent la ligne de vedette
// (elles s'attachent au champ qui les précède). Une forme en gras suivie d'
// une citation refermée par un point (« <b>ed</b> (Gr.). ciron ») appartient
// à l'entrée en cours ; les glosses sans point restent au corps
check('groeh : formes « ant » et « ed (Gr.) » en tête, « ciron » au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'groeh');
  return a && /\(Ch\. ms\.\)/.test(a.headHtml) && /\(Gr\.\)/.test(a.headHtml)
    && /ciron/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'groeh mal traité');
check('ed : un seul article, le vrai « ed, m. pl. eu, blé »', (() => {
  const eds = run.entries.filter(e => e.vedette === 'ed');
  return eds.length === 1 && /blé\.$/.test(eds[0].body.replace(/<[^>]+>/g, '').trim());
})(), 'articles ed incorrects');
check('fortifier : pas de vedette parasite, absorbé par goarantein', (() => {
  if (run.entries.some(e => e.vedette === 'fortifier')) return false;
  const a = run.entries.find(e => e.vedette === 'goarantein');
  return a && /fortifier \(une ville\)\./.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'fortifier mal traité');
check('abiet : glose « (tonneau) » conservée au corps', (() => {
  const a = run.entries.find(e => e.vedette.startsWith('abiet'));
  return a && /\(tonneau\) aviné\./.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'abiet modifié');
// 27. la ligne de vedette distingue le breton (brun) du reste (gris) :
// virgules et conjonctions en gris, formes fléchies en brun
check('CSS : séparateurs gris, formes d’annotation en brun',
  /\.vedette \.sep, \.vedette \.mention \{ color: #8a8a8a; \}/.test(html)
  && /\.vedette \.anno b, \.vedette \.anno \.form, \.vedette \.anno \.form i \{ color: #8B4513; \}/.test(html),
  'règles absentes');
check('rendu : virgules de la vedette en span.sep', /<span class="sep">, <\/span>/.test(rLau2.html), 'absent');
// 28. les liens ne sont plus soulignés au survol
check('CSS : pas de soulignement des liens au survol', /a:hover \{ text-decoration: none; \}/.test(html), 'règle absente');

// 29. dérivés élidés à tiret hors du gras dans une énumération (« ; -<b>en</b> ») :
// la terminaison rejoint l'article de base au lieu de former une vedette parasite
check('hili : « -en, f. pl. -nneu, sauce » fusionné dans hili', (() => {
  const a = run.entries.find(e => e.vedette === 'hili');
  return a && /-en, f\. pl\. -nneu, sauce/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'hili incomplet');
check('hili : pas de vedette parasite « en » pour « sauce »', !run.entries.some(e =>
  e.vedette === 'en' && e.body.includes('sauce')), 'vedette parasite');
const rHilen = q('hilien');
check('« hilien » : retrouvé via hili (alias du dérivé)', rHilen.results[0] && rHilen.results[0].e.vedette === 'hili',
  rHilen.results.slice(0, 2).map(s => s.e.vedette).join(','));

// 30. formes fléchies après des marqueurs à variante typographique (« pl . »,
// « plur. », « pl. (peu usité) ») : reconnu comme fléchi par isInflected, elles
// ne doivent pas ouvrir de vedette parasite (« eu », « iér »)
check('aucune vedette parasite « eu »', !run.entries.some(e => e.vedette === 'eu'), 'vedette eu résiduelle');
check('aucune vedette parasite « iér »', !run.entries.some(e => e.vedette === 'iér'), 'vedette iér résiduelle');
check('greilh : « m. pl. eu » en annotation, « grille » au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'greilh');
  return a && /pl\s*\.\s*<span class="form"><b>eu<\/b><\/span>/.test(a.headHtml)
    && /^grille\.$/.test(a.body.replace(/<[^>]+>/g, '').trim());
})(), 'greilh mal analysé');
check('hoarh : dérivée « -aden » fusionnée, alias « hoarhaden »', (() => {
  const a = run.entries.find(e => e.vedette === 'hoarh');
  return a && (a.heads || []).includes('hoarhaden')
    && /éclat de rire/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'hoarh mal analysé');
const rHoaraden = q('hoarhaden');
check('« hoarhaden » : retrouvé via hoarh', rHoaraden.results[0] && rHoaraden.results[0].e.vedette === 'hoarh',
  rHoaraden.results.slice(0, 2).map(s => s.e.vedette).join(','));
check('ponnérded : parenthèse « (peu usité) » dans les annotations', (() => {
  const a = run.entries.find(e => e.vedette === 'ponnérded');
  return a && /\(peu usité\)/.test(a.headHtml) && /lourdeur, pesanteur/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'ponnérded mal analysé');
check('articles de suffixe « -ad » conservés', run.entries.filter(e => e.vedette === '-ad').length === 3,
  String(run.entries.filter(e => e.vedette === '-ad').length));

// 29 bis. Défaut de graisse du tiret et de sa terminaison (« <b> -</b>ein ») :
// le dérivé élidé reste rattaché à son article de base, sans vedette « - ».
check('dreskiz : -ein fusionné et dreskizein cherchable', (() => {
  const a = run.entries.find(e => e.vedette === 'dreskiz');
  return a && /<b>-ein<\/b>, v\. n\. ouvrir une rigole/.test(a.body)
    && (a.heads || []).includes('dreskizein')
    && !run.entries.some(e => e.vedette === '-');
})(), 'dérivé élidé mal rattaché');
const rDreskizein = q('dreskizein');
check('dreskizein : retrouvé via dreskiz', rDreskizein.results[0]
  && rDreskizein.results[0].e.vedette === 'dreskiz',
  rDreskizein.results.slice(0, 2).map(s => s.e.vedette).join(','));
check('bagajour : -éz et pl. ed conservés dans la ligne de vedette', (() => {
  const a = run.entries.find(e => e.vedette === 'bagajour');
  return a && /<b>-éz<\/b>/.test(a.headHtml) && /pl\.<span class="form"><b> ed<\/b><\/span>/.test(a.headHtml)
    && /^personne qui s’amuse/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'bagajour mal analysé');
check('artizand : pl. -ed ne laisse pas de tiret isolé', (() => {
  const a = run.entries.find(e => e.vedette === 'artizand');
  return a && a.body.includes('<b>-ed</b>') && !a.body.includes('<b>-</b>ed');
})(), 'artizand mal analysé');

// 29 ter. Variantes et notices regroupées dans une même balise italique :
// elles doivent former respectivement des variantes et une annotation de titre.
const variantCases = {
  aer: ['èr'],
  aléj: ['aléjein', 'alij'],
  amonennaour: ['amonaour'],
  Anbroéz: ['Angroéz'],
  ankoéhat: ['ankoéhein', 'ankouat', 'eit'],
  ankoéheh: ['ankoéheneh', 'ankoéhoni', 'ankoumant'],
  anontik: ['ahontik'],
  ansoéh: ['ansouéh'],
  arreihein: ['areihein'],
  astizein: ['astisein'],
  avoéein: ['aouéein']
};
for (const [vedette, expected] of Object.entries(variantCases)) {
  check(vedette + ' : variantes et notice de titre', (() => {
    const a = run.entries.find(e => e.vedette === vedette);
    return a && JSON.stringify(a.variants.map(v => v.text)) === JSON.stringify(expected)
      && !!a.annotationsPlain;
  })(), 'variantes ou notice incorrectes');
}
check('Anbroéz : Angroéz en variante, n. pr. m. en annotation, Ambroise au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'Anbroéz');
  return a && /<i>Angroéz<\/i>/.test(a.headHtml)
    && /<span class="anno"><i>n\. pr\. m\.<\/i><\/span>/.test(a.headHtml)
    && a.body === 'Ambroise.';
})(), 'Anbroéz mal analysé');
const rAngroez = q('Angroéz');
check('Angroéz : retrouvé via Anbroéz', rAngroez.results.some(s => s.e.vedette === 'Anbroéz'),
  rAngroez.results.slice(0, 3).map(s => s.e.vedette).join(','));
check('andennadur a sklerdér : pas de virgule fantôme, notice m. en annotation', (() => {
  const a = run.entries.find(e => e.vedette === 'andennadur a sklerdér');
  return a && a.variants.length === 0 && a.annotationsPlain === 'm.'
    && a.headHtml === '<b>andennadur</b> <i>a sklerdér</i><span class="sep">, </span><span class="anno"><i>m.</i></span>'
    && /rayonnement/.test(a.body);
})(), 'andennadur mal analysé');
const rAndennadur = q('andennadur a sklerdér');
check('andennadur a sklerdér : entrée complète cherchable', rAndennadur.results[0]
  && rAndennadur.results[0].e.vedette === 'andennadur a sklerdér',
  rAndennadur.results.slice(0, 2).map(s => s.e.vedette).join(','));
check('tanpl : article restauré, sans vedette parasite « m. »', (() => {
  const a = run.entries.find(e => e.vedette === 'tanpl');
  return a && a.variants.some(v => v.text === 'templ') && a.annotationsPlain === 'm. pl. eu'
    && !run.entries.some(e => e.vedette === 'm.');
})(), 'tanpl mal analysé');

// 30 bis. Défauts de balisage corrigés dans DBFV-cleaned.html.
check('nouiein : v. a. en annotation et extrémiser au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'nouiein');
  return a && a.annotationsPlain === 'v. a.' && /extrémiser/.test(a.body)
    && JSON.stringify(a.variants.map(v => v.text)) === JSON.stringify(['nouein', 'nuéein']);
})(), 'nouiein mal analysé');
const noticeCases = {
  ivet: ['v. a. et n.', 'boire.'],
  merboriein: ['v. a.', 'assoupir (Ch. ms.).'],
  santuhein: ['v. a.', 'éblouir, ébaubir (l’A.).'],
  jedein: ['v. a. et n.', 'compter de mémoire.'],
  mallohein: ['v. a. et n.', 'maudire, blasphémer.'],
  poèhein: ['v. a. et n.', 'brûler, cuire, griller, rôtir.']
};
for (const [vedette, [annotation, definition]] of Object.entries(noticeCases)) {
  check(vedette + ' : notice et définition correctement séparées', (() => {
    const a = run.entries.find(e => e.vedette === vedette);
    return a && a.annotationsPlain === annotation
      && a.body.replace(/<[^>]+>/g, '').trim() === definition;
  })(), 'notice ou définition incorrecte');
}
check('merboriein : le trait d’union appartient à la variante mor-', (() => {
  const a = run.entries.find(e => e.vedette === 'merboriein');
  return a && a.variants.some(v => v.text === 'mor-') && !a.body.trim().startsWith('-');
})(), 'mor- mal balisé');
check('horos : la seconde entrée a v. a. et n. en annotation', (() => {
  const a = run.entries.find(e => e.vedette === 'horos' && (e.variants || []).some(v => v.text === '-ein'));
  return a && a.annotationsPlain === 'v. a. et n.' && /heurter, secouer, cahoter/.test(a.body);
})(), 'horos mal analysé');
check('pahum : v. a. rétabli dans le dérivé -ein', (() => {
  const a = run.entries.find(e => e.vedette === 'pahum');
  return a && a.body.includes('<i>v. a.</i> entraver');
})(), 'pahum/-ein mal balisé');

// 31. URL des notes de bas de page rendues cliquables, la ponctuation
// fermante restant hors du lien
check('notes : URL cliquables (target _blank, rel noopener)', (() => {
  const e = run.entries.find(x => x.notesHtml && x.notesHtml.includes('cnrtl.fr'));
  return !!e && /<a href="https:\/\/www\.cnrtl\.fr\/definition\/academie8\/pic\/\/2" target="_blank" rel="noopener">/.test(e.notesHtml);
})(), 'lien absent');
check('notes : ponctuation fermante hors du lien', (() => {
  const e = run.entries.find(x => x.notesHtml && x.notesHtml.includes('cnrtl.fr') && x.notesHtml.includes(')</div>'));
  return !!e && /<\/a>\)<\/div>/.test(e.notesHtml);
})(), 'ponctuation capturée par le lien');
check('CSS : liens des notes en brun', /\.notes a \{ color: #8B4513; \}/.test(html), 'règle absente');

// 32. surlignage : les balises HTML ne doivent jamais être coupées en deux.
// La regex historique pouvait démarrer à l'intérieur d'une balise et la
// corrompre (« <<mark>b</mark>> »), affichant les balises en clair quand on
// cherchait une lettre seule (« b », « i »)
const rB = q('b');
check('recherche « b » : aucune balise corrompue', rB.html.indexOf('<<') === -1, 'balise corrompue');
// Une requête plus spécifique évite de dépendre de la pagination de « b »,
// dont le nombre de résultats change lorsqu'une entrée est fusionnée.
const rBarb = q('Barb');
check('recherche « b » : balises grasses intactes et surlignées', /<b><mark>/.test(rBarb.html)
  && /<\/b>/.test(rBarb.html), 'rendu inattendu');
const rI = q('i');
check('recherche « i » : aucune balise corrompue', rI.html.indexOf('<<') === -1, 'balise corrompue');
check('recherche « i » : balises intactes', /<i><mark>|<b><mark>/.test(rI.html), 'rendu inattendu');

// 33. formes au présent (« prés. <b>a</b> ») : le marqueur «prés.» est reconnu
// comme fléchi ; pas de vedette parasite, les formes rejoignent les annotations
check('« a » : seuls les deux articles de la préposition subsistent', (() => {
  const aas = run.entries.filter(e => e.vedette === 'a');
  return aas.length === 2
    && aas.some(e => /adoucit/.test(e.headHtml) && /^De, depuis/.test(e.body.replace(/<[^>]+>/g, '')))
    && aas.some(e => /sans mutation/.test(e.body));
})(), 'articles « a » incorrects');
check('meisklat : « prés. a » en annotation, définition au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'meisklat');
  return a && /prés\./.test(a.headHtml) && /^pêcher des moules/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'meisklat mal analysé');
check('pas de vedette parasite « ra » issue de «prés. ra»', !run.entries.some(e =>
  e.vedette === 'ra' && /donner/.test(e.body)), 'parasite résiduel');
check('pas de vedette parasite « disroeit »', !run.entries.some(e => e.vedette === 'disroeit'), 'parasite résiduel');
check('dizobér : « disroeit, prés. » conservés dans le corps', (() => {
  const a = run.entries.find(e => e.vedette === 'dizobér');
  return a && /disroeit, prés\./.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'dizobér incomplet');

// 34. renvois « id. et X » : les formes en toutes lettres qui suivent « id. et »
// appartiennent à l'entrée en cours et n'ouvrent pas d'article parasite
check('kanpen : entrée complète avec « id. et kanpennein »', (() => {
  const a = run.entries.find(e => e.vedette === 'kanpen');
  return a && /id\. et kanpennein, v\. a\. unir/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'kanpen tronqué');
check('kanpennein : pas de vedette parasite', !run.entries.some(e => e.vedette === 'kanpennein'), 'vedette résiduelle');
const rKanpennein = q('kanpennein');
check('« kanpennein » : retrouvé via kanpen', rKanpennein.results.some(s => s.e.vedette === 'kanpen'),
  rKanpennein.results.slice(0, 2).map(s => s.e.vedette).join(','));
check('formes « id. et » absorbées (ariùein, arrestein, bégaden, brunellat, kesténenneu)',
  !['ariùein', 'arrestein', 'bégaden', 'brunellat', 'kesténenneu'].some(v =>
    run.entries.some(e => e.vedette === v)), 'vedette résiduelle');
check('dariù : dérivé à tiret « -ein » fusionné avec alias', (() => {
  const a = run.entries.find(e => e.vedette === 'dariù');
  return a && (a.heads || []).includes('dariùein') && /id\. et -ein/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'dariù modifié');

// 35. renvois « id. » et séries « etc. » : l'article réduit à un renvoi garde
// son article et son texte d'origine ; le renvoi devient une redirection
// cliquable (« id. » seul → article précédent du paragraphe ; « etc. » → chacun
// des dérivés de la famille est nommé). Pas de ligne « Voir aussi » en fin
// d'article : les dérivés sont listés uniquement dans la redirection
check('bastardiah : article conservé, redirection vers bastardiaj', (() => {
  const a = run.entries.find(e => e.vedette === 'bastardiah');
  return a && /id\./.test(a.body.replace(/<[^>]+>/g, ''))
    && /bastardiah/.test(a.headHtml)
    && /href="\?q=bastardiaj"/.test(a.redirectHtml || '');
})(), 'redirection absente');
check('breinanté : redirection vers breinadur', (() => {
  const a = run.entries.find(e => e.vedette === 'breinanté');
  return a && /href="\?q=breinadur"/.test(a.redirectHtml || '');
})(), 'redirection absente');
check('bahailh : redirection listant chacun des dérivés de badailh', (() => {
  const a = run.entries.find(e => e.vedette === 'bahailh');
  const h = a ? a.redirectHtml || '' : '';
  return a && /data-q="badailh"/.test(h) && /data-q="badailhal"/.test(h)
    && /data-q="badailhereh"/.test(h) && /data-q="badailhour"/.test(h)
    && !/et ses dérivés/.test(h);
})(), 'redirection absente ou incomplète');
check('displantadur : redirection listant les dérivés de diblantadur', (() => {
  const a = run.entries.find(e => e.vedette === 'displantadur');
  const h = a ? a.redirectHtml || '' : '';
  return a && /data-q="diblantadur"/.test(h) && !/et ses dérivés/.test(h);
})(), 'redirection absente');
check('pas de ligne « Voir aussi » dans le rendu', (() => {
  const r = q('breinadur');
  return !/class="serie"/.test(r.html) && run.entries.every(e => !e.serieHtml);
})(), 'ligne résiduelle');
const rBastardiah2 = q('bastardiah');
check('« bastardiah » : article propre en tête de recherche', rBastardiah2.results[0] && rBastardiah2.results[0].e.vedette === 'bastardiah',
  rBastardiah2.results.slice(0, 2).map(s => s.e.vedette).join(','));
check('CSS : redirection présente, ligne « Voir aussi » supprimée',
  /\.redirect \{/.test(html) && !/\.serie \{/.test(html), 'règles');

// 36. apostrophes : dactylographes (') normalisées en typographiques (’),
// dans le corpus (vedettes, corps, notes) comme dans le terme de recherche —
// une recherche tapée avec « ' » doit retrouver les mêmes résultats
check('corpus : aucune apostrophe dactylographe résiduelle', run.entries.every(e =>
  !/'/.test(e.vedette + e.body + (e.headHtml || '') + (e.notesHtml || '')
    + JSON.stringify(e.variants || []))), 'apostrophe résiduelle');
const rApoTypo = q('d’ordinairement');   // présent dans le corps de l’article « a »
const rApoDactylo = q("d'ordinairement");
check('recherche « d’ordinairement » : résultats', rApoTypo.n > 0, '0');
check('apostrophe dactylographe : mêmes résultats qu’apostrophe typographique',
  rApoDactylo.n === rApoTypo.n && rApoDactylo.results[0].e.vedette === rApoTypo.results[0].e.vedette,
  rApoDactylo.results.slice(0, 2).map(s => s.e.vedette).join(',') + ' vs '
  + rApoTypo.results.slice(0, 2).map(s => s.e.vedette).join(','));

// 37. cas particuliers traités avec discernement : le « etc. » des pluriels
// rejoint la ligne de vedette (trepé), le « etc. » des autres radicaux en
// -our est explicitée (bregasour), et les entrées « X. Voir Y. » gardent leur
// lien dans le corps sans redirection dupliquée (gouri → groui…)
check('trepé : « etc. » des pluriels en tête, glose au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'trepé');
  return a && /<span class="anno">etc\.<\/span>/.test(a.headHtml || '')
    && /^trépied\.$/.test(a.body.replace(/<[^>]+>/g, '').trim())
    && !a.redirectHtml;
})(), 'trepé mal traité');
check('bregasour : redirection vers bregas (radical du paragraphe)', (() => {
  const a = run.entries.find(e => e.vedette === 'bregasour');
  return a && /href="\?q=bregas"/.test(a.redirectHtml || '')
    && !/bregasein/.test(a.redirectHtml || '')
    && /^roteur\.$/.test(a.body.replace(/<[^>]+>/g, '').trim())
    && /etc\., <i>m\.<\/i>/.test(a.headHtml || '');
})(), 'redirection incorrecte');
check('gouri : pas de renvoi dupliqué, lien groui dans le corps', (() => {
  const a = run.entries.find(e => e.vedette === 'gouri');
  return a && !a.redirectHtml && /data-q="groui"/.test(a.body);
})(), 'redirection dupliquée ou lien absent');
check('entrées « Voir X » sans « etc. » : mot cliquable dans le corps, pas de mention', (() => {
  const pairs = { elven: 'alven', èvr: 'èbr', fechein: 'fichein', Jan: 'Iehann',
    katèuen: 'gatèuen', march: 'fal', neu: 'deu', '-sen': '-sé' };
  // certaines vedettes sont dupliquées dans la source (« èvr » : « œuvre » et
  // « voir èbr ») : on vérifie qu’une entrée porte le lien
  return Object.entries(pairs).every(([v, t]) => run.entries.some(e =>
    e.vedette === v && (e.body || '').includes('data-q="' + t + '"') && !e.redirectHtml));
})(), 'lien ou mention incorrect');

// 38. participes « p. X » / « part. X » : la forme fléchie ne ouvre pas
// d'article — l'entrée du verbe garde sa définition (cas « eit » et autres)
check('pas d’articles parasites de participes', (() => {
  const parasites = ['gorteit', 'kizet', 'drujet', 'goleit', 'kendalhet', 'klaùet', 'koachet', 'skautet'];
  return !parasites.some(v => run.entries.some(e => e.vedette === v))
    // seul l’article réel « eit, aveit, prép. » subsiste
    && run.entries.filter(e => e.vedette === 'eit').length === 1
    && run.entries.some(e => e.vedette === 'eit' && /prép\./.test(e.headHtml || ''));
})(), 'article parasite résiduel');
check('bouitat : participe et définition correctement séparés', (() => {
  const a = run.entries.find(e => e.vedette === 'bouitat');
  const head = (a && a.headHtml || '').replace(/<[^>]+>/g, '');
  return a && /bouitein, etc\., v\. n\. et a\., part\., eit/.test(head)
    && /^paître, faire paître/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'bouitat mal traité');
check('ankoéhat : glose « oublier » rendue à l’article du verbe', (() => {
  const a = run.entries.find(e => e.vedette === 'ankoéhat');
  return a && /oublier/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'glose perdue');
// 39. énumérations « etc. » et entrées groupées : règles générales étendues
check('chasplouzen : « etc. » des pluriels en tête, glose au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'chasplouzen');
  return a && /<span class="anno">etc\.<\/span>/.test(a.headHtml || '')
    && /^chenille\.$/.test(a.body.replace(/<[^>]+>/g, '').trim());
})(), 'chasplouzen mal traité');
check('anouidek : redirection vers anouid (variantes du radical)', (() => {
  const a = run.entries.find(e => e.vedette === 'anouidek');
  return a && /href="\?q=anouid"/.test(a.redirectHtml || '');
})(), 'redirection absente');
check('dibluchér : redirection vers dibluchadur', (() => {
  const a = run.entries.find(e => e.vedette === 'dibluchér');
  return a && /href="\?q=dibluchadur"/.test(a.redirectHtml || '');
})(), 'redirection absente');
check('aheurtis : entrée unique avec vedette complète de la famille', (() => {
  const list = run.entries.filter(e => e.vedette === 'aheurtis');
  const a = list[0];
  const head = (a && a.headHtml || '').replace(/<[^>]+>/g, '');
  return list.length === 1 && a
    && /aheurtans, f\. pl\. eu\s*; aheurtaj, aheurtemant/.test(head)
    && /aheurtis, et ahurtans, etc\./.test(head)
    && /^entêtement/.test(a.body.replace(/<[^>]+>/g, ''))
    && !run.entries.some(e => e.vedette === 'aheurtans' || e.vedette === 'aheurtaj');
})(), 'aheurtis mal réuni');
check('brehonen : formes en vedette, définition au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'brehonen');
  const head = (a && a.headHtml || '').replace(/<[^>]+>/g, '');
  return a && /etc\. et brehoneu, berhoneu, etc\./.test(head)
    && /^miette, morceau/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'brehonen mal traité');

// 39 bis. « etc. » terminal dans une définition unique : le renvoi vers le
// radical est utile, mais les exemples et les phrases supplémentaires restent
// sans renvoi, sauf les cas bornés de série et de définition continuée testés
// ci-dessous.
check('barlennad : « etc. » terminal renvoie à barlen', (() => {
  const a = run.entries.find(e => e.vedette === 'barlennad');
  return a && /data-q="barlen"/.test(a.redirectHtml || '')
    && /plein le giron, etc\./.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'redirection absente ou incorrecte');
check('skrapareh : « etc. » terminal renvoie à skrap', (() => {
  const a = run.entries.find(e => e.vedette === 'skrapareh');
  return a && /data-q="skrap"/.test(a.redirectHtml || '')
    && /action d’enlever, etc\./.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'redirection absente ou incorrecte');
check('skarhereh : « etc. » suivi d’une autre définition renvoie à skarhein', (() => {
  const a = run.entries.find(e => e.vedette === 'skarhereh');
  return a && /data-q="skarhein"/.test(a.redirectHtml || '')
    && /action de vider, etc\.\s*; raffinage/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'redirection absente ou incorrecte');
check('devéhatat sans redirection, deùéhat vers la série', (() => {
  const a = run.entries.find(e => e.vedette === 'devéhatat');
  const v = run.entries.find(e => e.vedette === 'deùéhat');
  const vh = v ? v.redirectHtml || '' : '';
  return a && v
    && a.body.replace(/<[^>]+>/g, '').trim() === 'se faire tard.' && !a.redirectHtml
    && ['devéhan', 'devéhat', 'devéhadeu'].every(t => vh.includes('data-q="' + t + '"'))
    && v.variants.some(x => x.text === '-han') && /etc\./.test(v.headHtml);
})(), 'redirection ou séparation incorrecte');
check('splujen et huilhér : « etc. » sans radical identifiable reste sans renvoi', (() => {
  return ['splujen', 'huilhér'].every(name => {
    const a = run.entries.find(e => e.vedette === name);
    return a && !a.redirectHtml;
  });
})(), 'renvoi indu');
check('etc. parenthétique : pas de renvoi', (() => {
  return ['dibabein'].every(name => {
    const a = run.entries.find(e => e.vedette === name);
    return a && !a.redirectHtml;
  });
})(), 'renvoi indu');

// 40. harmonisation des participes : la mention et sa forme sont ensemble
// dans la ligne de vedette (« part. eit », « part. et ») ; kir reste un cas
// particulier : son « p. eit » appartient à un dérivé mentionné dans le corps
check('ankoéhat : « part. eit » complet en tête, glose au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'ankoéhat');
  return a && /part\.\s*(?:<\/i>)?<span class="form"><b>eit<\/b><\/span>/.test(a.headHtml || '')
    && /^oublier/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'harmonisation absente');
check('arat : « part. et » complet en tête, glose au corps', (() => {
  const a = run.entries.find(e => e.vedette === 'arat');
  return a && /part\.\s*(?:<\/i>)?<span class="form"><b>et<\/b><\/span>/.test(a.headHtml || '')
    && /^charruer/.test(a.body.replace(/<[^>]+>/g, ''));
})(), 'harmonisation absente');
check('kir : « p. eit » reste au corps (verbe dérivé mentionné)', (() => {
  const a = run.entries.find(e => e.vedette === 'kir');
  return a && /p\. <b>eit<\/b>/.test(a.body) && !/p\. <span class="form">/.test(a.headHtml || '');
})(), 'kir modifié');

// 41. liens « Voir X » dans le corps, même quand la mention n'en est pas la
// totalité, et couleur des liens (brun de la charte, pas de bleu)
check('corps : « Voir X » en milieu d’article rend le mot cliquable', (() => {
  const pairs = { amhél: 'arhmél', berpet: 'perpet', bert: 'bretat', bailhog: 'mailhog' };
  return Object.entries(pairs).every(([v, t]) => {
    const a = run.entries.find(e => e.vedette === v);
    return a && (a.body || '').includes('data-q="' + t + '"');
  });
})(), 'lien absent');
check('CSS : liens en brun (#8B4513)', /a \{ color: #8B4513; \}/.test(html), 'règle absente');

// 42. nettoyage des « etc. » en tête de corps : aucun corps ne commence plus
// par « etc. » ; la mention et les notices rejoignent la vedette, la glose
// (ou « id. ») reste au corps, les redirections sont conservées
check('aucun corps ne commence par « etc. »', run.entries.every(e =>
  !/^etc\.,?\s/i.test(e.body.replace(/<[^>]+>/g, ''))), 'corps résiduel');
check('nettoyage « etc. » : benaleg et displantadur', (() => {
  const b = run.entries.find(e => e.vedette === 'benaleg');
  const d = run.entries.find(e => e.vedette === 'displantadur');
  return b && /etc\., <i>f\.<\/i> pl\./.test(b.headHtml || '')
    && /^champ de genêt/.test(b.body.replace(/<[^>]+>/g, ''))
    && d && /^id\.$/.test(d.body.replace(/<[^>]+>/g, '').trim())
    && /href="\?q=diblantadur"/.test(d.redirectHtml || '');
})(), 'nettoyage incorrect');

// 43. participes et formes coordination perdues de la vedette : « part. »,
// « p. » et les formes qui les suivent doivent rester dans le titre, avec
// leurs notices grammaticales ; les articles sans marque « p. » dans la
// source (degemér, hoarhein) ne sont pas touchés
check('liénein : « part. et, prés. a, v. a. » en tête, glose au corps', (() => {
  const e = run.entries.find(x => x.vedette === 'liénein');
  const head = (e.headHtml || '').replace(/<[^>]+>/g, '');
  return e && head === 'liénein, part. et, prés. a, v. a.'
    && e.body.replace(/<[^>]+>/g, '').trim() === 'ensevelir.'
    && /part\./.test(e.annotationsPlain || '');
})(), 'liénein mal restauré');
check('kanderhel : « p. -dalhet, v. a. et n. » en tête', (() => {
  const e = run.entries.find(x => x.vedette === 'kanderhel');
  const head = (e.headHtml || '').replace(/<[^>]+>/g, '');
  return e && head === 'kanderhel, p. -dalhet, v. a. et n.'
    && /^maintenir/.test(e.body.replace(/<[^>]+>/g, ''));
})(), 'kanderhel mal restauré');
check('amhéliat : formes et notices restaurées, corps non vide', (() => {
  const e = run.entries.find(x => x.vedette === 'amhéliat');
  const head = (e.headHtml || '').replace(/<[^>]+>/g, '');
  return e && head === 'amhéliat, amhéliein ur vuoh, v. a. p. -et'
    && /^conduire une vache/.test(e.body.replace(/<[^>]+>/g, ''));
})(), 'amhéliat mal restauré');
check('degemér et hoarhein : inchangés (pas de marque « p. » dans la source)', (() => {
  const d = run.entries.find(x => x.vedette === 'degemér');
  const h = run.entries.find(x => x.vedette === 'hoarhein');
  return d && d.headHtml.replace(/<[^>]+>/g, '') === 'degemér, digemér, m.'
    && h && h.headHtml.replace(/<[^>]+>/g, '') === 'hoarhein, -het, v. n.';
})(), 'articles sans marque modifiés');

// 44. nouvelle source : les corrections acceptées par F. Louis ne produisent
// plus d'astérisques, mais les notices et formes restent dans le titre
const plainText = s => (s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
check('chérus : notice en tête, correction acceptée absente', (() => {
  const e = run.entries.find(x => x.vedette === 'chérus');
  return e && /<i>adj\.<\/i>/.test(e.headHtml) && !/class="so"/.test(e.headHtml)
    && plainText(e.body) === 'caressant (Ch. ms.).';
})(), 'structure incorrecte');
check('anpézereh : « m. pl. eu » complet en tête', (() => {
  const e = run.entries.find(x => x.vedette === 'anpézereh');
  return e && /pl\.<span class="form"><b> eu<\/b><\/span>/.test(e.headHtml)
    && !/class="so"/.test(e.headHtml) && plainText(e.body) === 'empesage.';
})(), 'forme fléchie restée au corps');
check('gerùel : forme « galùet » dans le titre', (() => {
  const e = run.entries.find(x => x.vedette === 'gerùel');
  return e && /<span class="form"><b>galùet<\/b><\/span>/.test(e.headHtml)
    && !/class="so msk"/.test(e.headHtml) && plainText(e.body) === 'appeler.';
})(), 'forme ou annotation incorrecte');
check('gouni : formes « gouniet » et « gounidet » dans le titre', (() => {
  const e = run.entries.find(x => x.vedette === 'gouni' && /gouniet/.test(x.headHtml || ''));
  return e && /gounidet/.test(e.headHtml) && !/so-m/.test(e.headHtml)
    && /^gagner, acquérir/.test(plainText(e.body));
})(), 'formes restées au corps');
check('gragellat : forme « et » dans le titre', (() => {
  const e = run.entries.find(x => x.vedette === 'gragellat');
  return e && /<span class="form"><b>et<\/b><\/span>/.test(e.headHtml)
    && plainText(e.body) === 'caqueter comme les poules.';
})(), 'forme restée au corps');
check('bliù : correction acceptée, définition complète', (() => {
  const e = run.entries.find(x => x.vedette === 'bliù');
  return e && /<i>adj\.<\/i>/.test(e.headHtml) && !/so-m/.test(e.headHtml)
    && /^un dén bliù/.test(plainText(e.body));
})(), 'définition incomplète');
check('aucun caractère de masquage résiduel dans le HTML rendu', run.entries.every(e =>
  !/\u0006/.test((e.headHtml || '') + (e.body || '') + (e.notesHtml || ''))), 'caractère \u0006 résiduel');
check('aucune bulle « skrid orin » imbriquée dans un passage masqué', (() => {
  const fields = [];
  for (const e of run.entries) {
    for (const s of [e.headHtml, e.body, e.notesHtml]) if (s && s.includes('so msk')) fields.push(s);
  }
  return fields.every(s => {
    const re = /<span class="so msk"[\s\S]*?<span class="so-tip">([\s\S]*?)<\/span><\/span>/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      if (/class="so"|so-m|skrid orin/.test(m[1])) return false;
    }
    return true;
  });
})(), 'imbrication détectée');
const rGaluet = q('galùet');
check('galùet : forme de titre de gerùel (zone head)', rGaluet.results.some(s =>
  s.e.vedette === 'gerùel' && s.zone === 'head' && s.sc === 95 && s.e.headForms.includes('galùet')),
  rGaluet.results.slice(0, 3).map(s => s.zone + ':' + s.e.vedette).join(', '));

// 45. rendu synthétique des annotations : la correction du titre et le
// passage masqué du corps conservent chacun un seul astérisque, sans imbrication
const { generateHTML, normalizeFinalPunctuation } = require('../extract.js');
const syntheticHtml = generateHTML([{
  vedette: 'test', variants: [], aliases: [],
  headHtml: '<b>test</b><span class="anno">[<i>ancien</i> so]</span>',
  body: '\u0006[ancien so]\u0006 définition.'
}], []);
const syntheticEntry = JSON.parse(syntheticHtml.match(/const entries = (\[[\s\S]*?\]);/)[1]
  .replace(/<\\\//g, '</'))[0];
check('rendu synthétique : une bulle par annotation, sans imbrication',
  /class="so"/.test(syntheticEntry.headHtml)
  && (syntheticEntry.headHtml.match(/so-m/g) || []).length === 1
  && /class="so msk"/.test(syntheticEntry.body)
  && (syntheticEntry.body.match(/so-m/g) || []).length === 1
  && !/skrid orin/.test(syntheticEntry.body),
  syntheticEntry.headHtml + ' | ' + syntheticEntry.body);

const punctuationCases = [
  ['definition ;', 'definition.'],
  ['definition,', 'definition.'],
  ['definition :', 'definition.'],
  ['<i>s.m.</i>,', '<i>s.m.</i>'],
  ['definition;\u00021\u0002', 'definition.\u00021\u0002'],
  ['definition; <i> </i>', 'definition. <i> </i>'],
  ['definition.', 'definition.']
];
const punctuationArticles = punctuationCases.map(([body]) => ({ body }));
normalizeFinalPunctuation(punctuationArticles);
check('ponctuation finale : balises, notes et abréviations', punctuationArticles.every((a, i) =>
  a.body === punctuationCases[i][1]), JSON.stringify(punctuationArticles));

// 46. notices et séparations demandées avec la source de décembre 2026
check('mat : parenthèses et notices dans les deux lignes de titre', (() => {
  const entries = run.entries.filter(e => e.vedette === 'mat');
  return entries.length === 2
    && entries.some(e => /\(par <i>a<\/i> long\), <i>adj\.<\/i>/.test(e.headHtml)
      && /^bon/.test(plainText(e.body)))
    && entries.some(e => /\(par <i>a<\/i> bref\), <i>adv\.<\/i>/.test(e.headHtml)
      && /^bien/.test(plainText(e.body)));
})(), 'parenthèse ou notice restée au corps');
check('Jeruzalem : comme Dol, « de ville » appartient à l’étiquette', (() => {
  const e = run.entries.find(x => x.vedette === 'Jeruzalem');
  return e && plainText(e.headHtml) === 'Jeruzalem, n. f. de ville'
    && plainText(e.body) === 'Jérusalem.';
})(), 'continuation de notice incorrecte');
check('naù : « n. de n. » en tête, « neuf » dans la définition', (() => {
  const e = run.entries.find(x => x.vedette === 'naù');
  return e && plainText(e.headHtml) === 'naù, n. de n.'
    && /^neuf,/.test(plainText(e.body));
})(), '« neuf » absorbé dans l’étiquette');
check('-adur : la parenthèse d’exception reste dans l’en-tête', (() => {
  const e = run.entries.find(x => x.vedette === '-adur');
  return e && /\(sauf dans <i>plijadur<\/i>, <i>f\.<\/i> pl\. <b>ieu<\/b>, plaisir\)/.test(e.headHtml)
    && /^noms marquant/.test(plainText(e.body));
})(), 'parenthèse déplacée ou perdue');
check('aucun corps ne se limite à « etc. » ; redirections conservées', (() => {
  const etcOnly = run.entries.filter(e => plainText(e.body) === 'etc.');
  const bahailh = run.entries.find(e => e.vedette === 'bahailh');
  const dournad = run.entries.find(e => e.vedette === 'dournad');
  return etcOnly.length === 0 && bahailh && dournad
    && plainText(bahailh.body) === '' && plainText(dournad.body) === ''
    && /etc\./.test(bahailh.headHtml) && /etc\./.test(dournad.headHtml)
    && !!bahailh.redirectHtml && !!dournad.redirectHtml;
})(), 'corps « etc. » résiduel ou redirection absente');
check('notices de lieux : continuations « de lieu », « de pays », « de ville »', (() => {
  const names = ['Ardeùen', 'Arh', 'Arhon', 'Azi', 'Begnén', 'Betléem', 'Gémené',
    'Gervér', 'Guiskri', 'Karvéz', 'Kastellin', 'Kastennek', 'Kiberén', 'Losteng', 'Jeruzalem'];
  return names.every(name => {
    const e = run.entries.find(x => x.vedette === name);
    return e && /\bde (lieu|pays|ville)\b/.test(plainText(e.headHtml))
      && !/^de (lieu|pays|ville)\b/.test(plainText(e.body));
  });
})(), 'continuation de notice restée au corps');
check('abuzasion et strimpeu : parenthèses et marqueurs dans le titre', (() => {
  const a = run.entries.find(e => e.vedette === 'abuzasion');
  const s = run.entries.find(e => e.vedette === 'strimpeu');
  return a && /prononcez/.test(a.headHtml) && /<i>f\.<\/i> pl\./.test(a.headHtml)
    && /^\(par /.test(plainText(a.body))
    && s && /<i>pl\.<\/i>/.test(s.headHtml) && plainText(s.body) === 'des tripes.';
})(), 'cas similaires non traités');

// 47. les liens internes ramènent le premier résultat dans le champ visuel
const scrollHelper = js.match(/function scrollToTop\(\) \{[\s\S]*?\n\}/);
check('liens internes : retour en haut après la recherche', (() => {
  if (!scrollHelper || !/\.entry a\[href\^="\?q="\]/.test(js)
      || !/syncUrl\(q\);\s*scrollToTop\(\);/.test(js)) return false;
  const calls = [];
  const fakeWindow = { scrollTo: (x, y) => calls.push([x, y]) };
  new Function('window', 'document', scrollHelper[0] + '\nscrollToTop();')(fakeWindow, {});
  return calls.length === 1 && calls[0][0] === 0 && calls[0][1] === 0;
})(), 'retour en haut absent ou non appelé par les liens');

// 48. comparatifs et superlatifs : comp. et sup. introduisent des formes
// fléchies de l'article en cours, jamais de nouvelles vedettes. Les graphies
// de libr sont celles corrigées dans la source, et les formes restent cherchables.
const { isNotice, tokenize, isInflected } = require('../extract.js');
check('comp. et sup. : abréviations grammaticales reconnues', isNotice('comp.') && isNotice('sup.'));
const compTokens = tokenize('comp. <b>libroh</b>, sup. <b>libran</b>');
check('comp. et sup. : les deux formes sont fléchies', compTokens[1].type === 'b'
  && compTokens[3].type === 'b' && isInflected(compTokens, 1) && isInflected(compTokens, 3));
const librEntry = run.entries.find(e => e.vedette === 'libr');
check('libr : comparatif libroh et superlatif libran dans le corps complet', (() => {
  return librEntry && plainText(librEntry.body) ===
    'libre, facile ; librement, facilement ; comp. libroh, sup. libran.';
})(), librEntry ? plainText(librEntry.body) : 'article absent');
check('comp./sup. : aucune vedette parasite résiduelle', (() => {
  const parasites = ['liañnoh', 'liproh', 'lipran', 'libroh', 'libran', 'liésan'];
  return parasites.every(v => !run.entries.some(e => e.vedette === v));
})(), 'vedette parasite résiduelle');
const libransEntry = run.entries.find(e => e.vedette === 'librans');
check('librans : article distinct avec pluriel et définition', (() => {
  return libransEntry && /pl\.\s*eu/.test(plainText(libransEntry.headHtml))
    && plainText(libransEntry.body) === 'délivrance (l’A.).';
})(), libransEntry ? plainText(libransEntry.headHtml + ' ' + libransEntry.body) : 'article absent');
for (const [term, parent] of [['libroh', 'libr'], ['libran', 'libr'],
  ['liañnoh', 'lian'], ['liésan', 'liés']]) {
  const r = q(term);
  check(term + ' : retrouvé via ' + parent, r.results.some(s => s.e.vedette === parent),
    r.results.slice(0, 3).map(s => s.e.vedette).join(','));
}
const lianEntry = run.entries.find(e => e.vedette === 'lian');
const liesEntry = run.entries.find(e => e.vedette === 'liés');
check('lian et liés : les formes comp./sup. restent dans leur article', (() => {
  return lianEntry && /comp\. liañnoh/.test(plainText(lianEntry.body))
    && liesEntry && /sup\. liésan/.test(plainText(liesEntry.body));
})(), 'forme ou article incomplet');
const spesEntry = run.entries.find(e => e.vedette === 'spés');
check('spés : comp. et ses formes rejoignent les annotations de tête', (() => {
  return spesEntry && /comp\./.test(spesEntry.headHtml)
    && /spésoh/.test(spesEntry.headHtml) && /spisoh/.test(spesEntry.headHtml)
    && /^\(Son\)/.test(plainText(spesEntry.body));
})(), spesEntry ? spesEntry.headHtml + ' | ' + spesEntry.body : 'article absent');

// 49. audit des abréviations : les étiquettes repérées aux points suivis
// d'une minuscule sont des notices, jamais des variantes. Les formes
// plurielles en texte simple ou dans un balisage imbriqué rejoignent le titre.
const { splitAnnotations } = require('../extract.js');
const abbreviationLabels = ['pl.', 'p.', 'art.', 'loc.', 'geogr.', 'ord.', 'a.',
  'plur.', 'interr.', 'relat.', 'rég.'];
check('abréviations : étiquettes grammaticales reconnues',
  abbreviationLabels.every(label => isNotice(label)),
  abbreviationLabels.filter(label => !isNotice(label)).join(','));
const annotationCases = [
  ['pl. gens d’Auray', 'pl.', 'gens d’Auray'],
  ['v. armerh.', 'v.', 'armerh.'],
  ['rég. de prép. Toi.', 'rég. de prép.', 'Toi.']
];
for (const [source, annotation, definition] of annotationCases) {
  check('splitAnnotations : « ' + source + ' »', (() => {
    const split = splitAnnotations(source);
    return split && plainText(split.annotationsHtml) === annotation
      && plainText(split.rest) === definition;
  })(), JSON.stringify(splitAnnotations(source)));
}
check('aucune variante réduite à une abréviation grammaticale', run.entries.every(e =>
  (e.variants || []).every(v => !/^(?:pl|plur|p|art|loc|geogr|ord|a|interr|relat|rég|v|n)\.$/i.test(v.text))),
  'variante abréviative résiduelle');
check('aucun point double dans les annotations ou les titres', run.entries.every(e =>
  !/\.\./.test(plainText(e.annotationsPlain)) && !/\.\./.test(plainText(e.headHtml))),
  'point double résiduel');

const entryByName = name => run.entries.find(e => e.vedette === name);
const abbreviationNoticeCases = {
  'a vagad': ['loc.', 'par bande.'],
  'erùiigeu': ['pl.', 'de petits sillons.'],
  'goal-dailhet': ['p.', 'mal taillé.'],
  'milvet': ['adj. ord.', 'millième.'],
  'uinekvet': ['adj. ord.', 'onzième.'],
  'tregontved': ['m., tregontvet, adj. ord.', 'trentième.'],
  'amerh': ['v.', 'armerh.'],
  'Izenah': ['n. de lieu :', 'en Izenah, l’Ile-aux-Moines.'],
  'artichaud': ['m. plur. id.', 'artichaut (l’A.) ; sing. artichauden f. (Gr.).'],
  'guérennet': ['p.', '(yeux) vitreux ; (fenêtre) vitrée.'],
  'oud': ['pron. pers. rég. de prép.', 'Toi.']
};
for (const [name, [annotation, definition]] of Object.entries(abbreviationNoticeCases)) {
  check(name + ' : notice et définition séparées', (() => {
    const e = entryByName(name);
    return e && e.annotationsPlain === annotation && plainText(e.body) === definition;
  })(), entryByName(name) ? entryByName(name).headHtml + ' | ' + entryByName(name).body : 'article absent');
}
check('armerhein/amerhein : « v. a. » rétabli et variante conservée', (() => {
  const e = entryByName('armerhein');
  return e && e.annotationsPlain === 'v. a.'
    && e.variants.some(v => v.text === 'amerhein')
    && plainText(e.body) === 'épargner (en ne prenant plus d’une chose), ménager, mettre de côté.'
    && q('amerhein').results.some(s => s.e.vedette === 'armerhein');
})(), entryByName('armerhein') ? entryByName('armerhein').headHtml + ' | ' + entryByName('armerhein').body : 'article absent');
check('Pourlet : géogr. et le pluriel restent dans le titre', (() => {
  const e = entryByName('Pourlet');
  return e && /geogr\./.test(e.annotationsPlain) && /^Pourlet/.test(plainText(e.body));
})(), 'notice ou définition incorrecte');
check('el : art. est une notice, pas une variante', (() => {
  const e = run.entries.find(x => x.vedette === 'el' && x.annotationsPlain === 'art.');
  return e && e.variants.length === 0 && /^devant un/.test(plainText(e.body));
})(), 'article art. incorrect');
check('baouz : les deux formes plurielles sont dans le titre', (() => {
  const e = entryByName('baouz');
  return e && /pl\.\s*<span class="form"><b>ed<\/b><\/span>/.test(e.headHtml)
    && plainText(e.body) === 'baveur ; bavard.';
})(), 'formes ou définition incorrectes');
for (const [name, form, definition] of [
  ['konfizour', '-zerion', 'confiseur.'],
  ['lardonen', '-oned', 'grosse femme, dondon.']
]) {
  check(name + ' : forme plurielles en titre et définition au corps', (() => {
    const e = entryByName(name);
    return e && plainText(e.headHtml).includes(form) && plainText(e.body) === definition;
  })(), 'forme ou définition incorrecte');
}
const plainPluralForms = {
  anbrugour: '-gerion', ansansoér: 'ieu', levé: 'eu', mouz: 'eu',
  propikadur: 'eu', rekord: 'ed', toulad: 'eu', triket: 'eu'
};
for (const [name, form] of Object.entries(plainPluralForms)) {
  check(name + ' : forme plurielles plain-text rattachée au titre', (() => {
    const e = entryByName(name);
    return e && plainText(e.headHtml).includes('pl. ' + form)
      && !new RegExp('^' + form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:\\s|[,;.]|$)', 'u').test(plainText(e.body));
  })(), entryByName(name) ? entryByName(name).headHtml + ' | ' + entryByName(name).body : 'article absent');
}
check('reval : notice m. pl. eu sans point double', (() => {
  const e = entryByName('reval');
  return e && e.annotationsPlain === 'm. pl. eu' && /^ravalement/.test(plainText(e.body));
})(), 'notice ou définition incorrecte');
check('rodellein : hum r. est une forme pronominale dans le titre', (() => {
  const e = entryByName('rodellein');
  return e && /<span class="form"><i>hum r\.<\/i><\/span>/.test(e.headHtml)
    && /^se carrer/.test(plainText(e.body)) && e.variants.length === 0;
})(), 'forme ou définition incorrecte');
check('terén et diarrumein : v. a. n’est pas une variante', (() => {
  const ter = entryByName('terén'), dia = entryByName('diarrumein');
  return ter && dia && ter.annotationsPlain === 'v. a. et n.'
    && JSON.stringify(ter.variants.map(v => v.text)) === JSON.stringify(['terénein', 'derén', '-ein'])
    && dia.annotationsPlain === 'v. a.' && dia.variants.length === 0;
})(), 'variantes ou notices incorrectes');
check('grouien : v. a. est rétabli dans le corps', (() => {
  const e = entryByName('grouien');
  return e && e.body.includes('v. <i>a.</i> et n.') && !e.variants.some(v => v.text === 'a.');
})(), 'notice coupée non corrigée');
check('péhani : interr. et relat. restent dans les annotations', (() => {
  const e = entryByName('péhani');
  return e && /interr\./.test(e.annotationsPlain) && /relat\./.test(e.annotationsPlain)
    && /^lequel/.test(plainText(e.body));
})(), 'notice ou définition incorrecte');
check('goal-zesaùet : article restauré hors de goal-zén', (() => {
  const z = entryByName('goal-zesaùet'), parent = entryByName('goal-zén');
  return z && parent && z.annotationsPlain === 'p.' && !parent.body.includes('goal-zesaùet');
})(), 'article absent ou corps non séparé');
check('rebond : nt. est conservé pour vérification, sans invention', (() => {
  const e = entryByName('rebond');
  return e && /^nt\. pl\.\s*eu/.test(plainText(e.body));
})(), 'mention nt. perdue ou modifiée');

// 50. formes après « dim. », ponctuation de source et redirections « id. » :
// la forme pleine ne doit pas devenir une vedette, tandis qu'un article qui
// commence par « id. » renvoie dans le bon sens, sans effacer une glose.
const dimTokens = tokenize('dim. <b>kamuzellig</b>');
const dimSuffixTokens = tokenize('dim. <b>-ig</b>');
check('dim. : forme pleine fléchie, suffixe à tiret inchangé',
  isInflected(dimTokens, 1) && !isInflected(dimSuffixTokens, 1), 'marqueur dim. incorrect');
const singTokens = tokenize('sing. <b>artichauden</b>');
const singSuffixTokens = tokenize('sing. <b>-ñnien</b>');
check('sing. : forme pleine absorbée, suffixe à tiret inchangé',
  isInflected(singTokens, 1) && !isInflected(singSuffixTokens, 1), 'marqueur sing. incorrect');
const identicalPluralSplit = splitAnnotations('<i>f.</i> pl. id., galère ;');
const referredPluralSplit = splitAnnotations('<i>m.</i> pl.<b> eu</b>, id., vitonnières.');
check('pl. id. : annotation de pluriel identique, définition conservée', (() => {
  return identicalPluralSplit && plainText(identicalPluralSplit.annotationsHtml) === 'f. pl. id.'
    && plainText(identicalPluralSplit.rest) === 'galère ;';
})(), 'pluriel identique mal séparé');
check('pl. eu, id. : le renvoi reste dans le corps', (() => {
  return referredPluralSplit && !/id\./.test(plainText(referredPluralSplit.annotationsHtml))
    && plainText(referredPluralSplit.rest).startsWith('id.');
})(), 'renvoi confondu avec un pluriel identique');
check('kamuzellig : absorbé dans kamuz, pas de fausse vedette', (() => {
  const kamuz = entryByName('kamuz');
  return kamuz && kamuz.body.includes('dim. <b>kamuzellig</b>')
    && !run.entries.some(e => e.vedette === 'kamuzellig');
})(), 'kamuz ou kamuzellig incorrect');
const rKamuzellig = q('kamuzellig');
check('kamuzellig : retrouvé dans l’article kamuz', rKamuzellig.results.some(s => s.e.vedette === 'kamuz'),
  rKamuzellig.results.slice(0, 3).map(s => s.e.vedette).join(','));
check('hual : point isolé supprimé et notice v. n. en tête', (() => {
  const e = entryByName('hual');
  return e && e.annotationsPlain === 'v. n.' && plainText(e.body) === 'huer.'
    && !plainText(e.body).startsWith('.');
})(), 'article hual incorrect');

const idRedirects = {
  loérek: 'loéraour', gourdakoh: 'gourdadieu', poulennein: 'poulein', tronpilh: 'tronpet',
  divegluemmein: 'diveg', guendér: 'guended', sklaseréz: 'sklasereh', tiekat: 'tiegein', limiradur: 'limérieu',
  balbeseh: 'balbereh', bandennad: 'banden', krabotek: 'krabosek', kreskein: 'kreskat',
  memes: 'memb', poderi: 'podereh', tresplu: 'trespleg', tuforek: 'tufek',
  téoualijen: 'téoualigeh'
};
for (const [name, target] of Object.entries(idRedirects)) {
  check(name + ' : redirection vers ' + target, (() => {
    const e = entryByName(name);
    return e && (e.redirectHtml || '').includes('data-q="' + target + '"');
  })(), entryByName(name) ? entryByName(name).redirectHtml || 'redirection absente' : 'article absent');
}
check('tronpilh : la glose « guimbarde » est conservée avec la redirection', (() => {
  const e = entryByName('tronpilh');
  return e && /guimbarde/.test(plainText(e.body)) && /data-q="tronpet"/.test(e.redirectHtml || '');
})(), 'glose perdue');
check('jotek/jotus : le renvoi va de jotus vers jotek, jamais l’inverse', (() => {
  const jotek = entryByName('jotek'), jotus = entryByName('jotus');
  return jotek && jotus && !jotek.redirectHtml && /data-q="jotek"/.test(jotus.redirectHtml || '')
    && !(jotek.aliases || []).includes('jotus');
})(), 'direction ou article jotus incorrect');
check('artichauden : singulier absorbé dans artichaud, sans article autonome', (() => {
  const e = entryByName('artichaud');
  return e && e.annotationsPlain === 'm. plur. id.'
    && plainText(e.body) === 'artichaut (l’A.) ; sing. artichauden f. (Gr.).'
    && !run.entries.some(x => x.vedette === 'artichauden');
})(), 'découpage ou forme singulière incorrect');
const rArtichauden = q('artichauden');
check('artichauden : retrouvé dans l’article artichaud', rArtichauden.results.some(s => s.e.vedette === 'artichaud'),
  rArtichauden.results.slice(0, 3).map(s => s.e.vedette).join(','));
for (const name of ['grenozel', 'galéeu']) {
  check(name + ' : pluriel identique en titre, pas de redirection', (() => {
    const e = entryByName(name);
    return e && e.annotationsPlain === 'f. pl. id.' && !e.redirectHtml
      && !plainText(e.body).startsWith('id.');
  })(), 'pluriel identique mal analysé');
}
check('limiradur : la glose vitonnières est conservée avec le renvoi', (() => {
  const e = entryByName('limiradur');
  return e && /vitonnières/.test(plainText(e.body)) && /data-q="limérieu"/.test(e.redirectHtml || '');
})(), 'glose ou redirection incorrecte');
check('Sauz (2) : redirection vers bro-Sauz', (() => {
  const entries = run.entries.filter(e => e.vedette === 'Sauz');
  return entries.length === 2 && !entries[0].redirectHtml
    && entries[1].redirectHtml.includes('data-q="bro-Sauz"');
})(), 'redirection absente ou incorrecte');
const rBroSauzHyphen = q('bro-Sauz');
check('« bro-Sauz » : recherche aboutissant à la première entrée Sauz', (() => {
  const first = rBroSauzHyphen.results[0];
  return first && first.e.vedette === 'Sauz' && /bro-Sauz/.test(first.e.body);
})(), rBroSauzHyphen.results.slice(0, 3).map(s => s.e.vedette).join(','));

// 51. renvois vers des expressions de plusieurs mots : le lien porte sur
// l'expression entière, conserve son libellé d'origine et ne coupe pas les
// liens simples déjà en place.
const bresauz = entryByName('Bresauz');
check('Bresauz : renvoi vers l’expression complète « bro Sauz »', (() => {
  return bresauz && bresauz.body.includes(
    'href="?q=bro%20Sauz" data-q="bro Sauz">Bro Sauz</a>')
    && !bresauz.body.includes('data-q="bro"');
})(), bresauz ? bresauz.body : 'article absent');
const rBroSauz = q('bro Sauz');
check('« bro Sauz » : recherche aboutissant à l’article bro', rBroSauz.results.some(s => s.e.vedette === 'bro'),
  rBroSauz.results.slice(0, 3).map(s => s.e.vedette).join(','));
const elinatein = entryByName('élinatein');
check('élinatein : renvoi vers l’expression complète « glin bréh »', (() => {
  return elinatein && elinatein.body.includes(
    'href="?q=glin%20br%C3%A9h" data-q="glin bréh">glin bréh</a>');
})(), elinatein ? elinatein.body : 'article absent');
check('renvois simples : pas de lien imbriqué ni de cible tronquée', (() => {
  const gouri = entryByName('gouri');
  const bailhog = entryByName('bailhog');
  return gouri && gouri.body.includes('data-q="groui"')
    && !gouri.body.includes('<a href="?q=groui" data-q="groui"><a')
    && bailhog && bailhog.body.includes('data-q="mailhog"')
    && !bailhog.body.includes('data-q="mailhog et"');
})(), 'lien simple modifié');

// 52. exposants de l'ODT : le style est conservé dans le HTML, tandis que
// l'index texte reste « 2e », « 1re », « xive », sans espace parasite.
const supBody = run.entries.find(e => e.body.includes('2<sup>e</sup> personne'));
check('exposants : « 2e » conserve <sup> et son index texte', (() => {
  return supBody && supBody.plain.includes('2e personne');
})(), supBody ? supBody.plain.slice(0, 180) : 'article absent');
const rSupOrdinal = q('2e');
check('exposants : la recherche « 2e » retrouve le corps balisé', rSupOrdinal.results.some(s =>
  s.e.body.includes('2<sup>e</sup>')), rSupOrdinal.results.slice(0, 3).map(s => s.e.vedette).join(','));
const supFirst = entryByName('-eemb');
check('exposants : « 1re » conserve <sup> et son index texte', (() => {
  return supFirst && supFirst.body.includes('1<sup>re</sup>')
    && supFirst.plain.includes('1re pers.');
})(), supFirst ? supFirst.body : 'article absent');
const supNote = entryByName('barrein');
check('exposants : les notes conservent le style et leur index', (() => {
  return supNote && supNote.notesHtml.includes('xiv<sup>e</sup>')
    && supNote.notesPlain.includes('xives');
})(), supNote ? supNote.notesPlain.slice(0, 180) : 'article absent');
check('exposants : aucun conteneur vide', run.entries.every(e =>
  !/<sup>\s*<\/sup>/.test((e.body || '') + (e.headHtml || '') + (e.notesHtml || ''))),
  'exposant vide');

// 53. fragments de formes et allomorphes : une entrée, les formes dans le
// titre, la définition au corps, sans articles parasites ni perte de mention.
const beneg = entryByName('benùeg');
check('benùeg : formes et définition réunies dans une seule entrée', (() => {
  return beneg && !entryByName('benùiér')
    && ['benùigér', 'benùiér', 'benùieu'].every(x => beneg.variants.some(v => v.text === x))
    && /^instrument, outil/.test(plainText(beneg.body));
})(), 'article benùeg incorrect');
const anoner = entryByName('añnoér');
check('añnoér : añnoérzi est une forme de l’entrée, pas un article orphelin', (() => {
  return anoner && !entryByName('añnoérzi') && anoner.variants.some(v => v.text === 'añnoérzi')
    && plainText(anoner.body) === 'génisse.';
})(), 'article añnoér incorrect');
const dorn = entryByName('dorn');
check('dorn : variantes multiples et definition « main » réunies', (() => {
  return dorn && ['deu zorn', 'dehorn', 'deuhorn', 'deourn'].every(x => dorn.variants.some(v => v.text === x))
    && /^main ;/.test(plainText(dorn.body));
})(), 'article dorn incorrect');
const gueren = entryByName('guéren');
check('guéren : guér et guir sont des variantes, avec « verre, vitre »', (() => {
  return gueren && gueren.variants.some(v => v.text === 'guér') && gueren.variants.some(v => v.text === 'guir')
    && plainText(gueren.body) === 'verre, vitre.';
})(), 'article guéren incorrect');
check('krogen : kergad et « coquille » sont rattachés à krogen', (() => {
  const e = entryByName('krogen');
  return e && !entryByName('kergad') && e.variants.some(v => v.text === 'kergad')
    && plainText(e.body) === 'coquille.';
})(), 'article krogen incorrect');
const bilien = entryByName('bilien');
check('bilien : bili, biliad et bilied restent dans la même entrée', (() => {
  return bilien && ['bili', 'biliad', 'bilied'].every(x => bilien.variants.some(v => v.text === x))
    && /^caillou, pierre/.test(plainText(bilien.body));
})(), 'article bilien incorrect');
const fachemant = entryByName('fachemant');
check('fachemant : facheris et fachoni sont des variantes du nom', (() => {
  return fachemant && !entryByName('fachoni') && fachemant.variants.some(v => v.text === 'facheris')
    && fachemant.variants.some(v => v.text === 'fachoni') && plainText(fachemant.body) === 'fâcherie, colère.';
})(), 'article fachemant incorrect');

const kouifet = entryByName('kouifet');
check('kouifet : koupian et la mention bas van. sont conservés', (() => {
  return kouifet && !entryByName('koupian') && kouifet.variants.some(v => v.text === 'koupian')
    && /bas van\./.test(plainText(kouifet.headHtml)) && plainText(kouifet.body) === 'petite coiffe.';
})(), 'article kouifet incorrect');
const kuhVerb = run.entries.find(e => e.vedette === 'kuh' && /^cacher/.test(plainText(e.body)));
check('kuh (verbe) : kuhet et la mention bas-van. sont conservés', (() => {
  return kuhVerb && !entryByName('kuhet') && kuhVerb.variants.some(v => v.text === 'kuhet')
    && /bas-van/.test(plainText(kuhVerb.headHtml));
})(), 'article kuh verbe incorrect');
const ledein = entryByName('ledein');
check('ledein : ledek, led et lideg sont des variantes dialectales', (() => {
  return ledein && !entryByName('ledek') && ['ledek', 'led', 'lideg'].every(x => ledein.variants.some(v => v.text === x))
    && /bas van\./.test(plainText(ledein.headHtml)) && plainText(ledein.body) === 'tendre, étendre, coucher.';
})(), 'article ledein incorrect');
const na = entryByName('na');
check('na : nag et nak sont des variantes, avec la notice conj.', (() => {
  return na && !entryByName('nag') && na.variants.some(v => v.text === 'nag') && na.variants.some(v => v.text === 'nak')
    && /devant voy\./.test(plainText(na.headHtml)) && /^ni ;/.test(plainText(na.body));
})(), 'article na incorrect');
const vureh = entryByName('vureh');
check('vureh : er vureh est la forme de l’expression, pas un article distinct', (() => {
  return vureh && !entryByName('er vureh') && vureh.variants.some(v => v.text === 'er vureh')
    && /^la chaleur/.test(plainText(vureh.body));
})(), 'article vureh incorrect');

const ken = run.entries.find(e => e.vedette === 'ken' && /^si, tellement/.test(plainText(e.body)));
check('ken : les allomorphes et « toujours ken » restent dans la notice', (() => {
  return ken && /ker/.test(plainText(ken.headHtml)) && /toujours ken/.test(plainText(ken.headHtml))
    && /adv\./.test(plainText(ken.headHtml));
})(), 'article ken incorrect');
const hunEntries = run.entries.filter(e => e.vedette === 'hun');
check('hun : hur et hul sont les allomorphes de la même entrée possessive', (() => {
  const e = hunEntries.find(x => x.variants.some(v => v.text === 'hur'));
  return hunEntries.length === 2 && e && !entryByName('hul') && e.variants.some(v => v.text === 'hul')
    && /^notre ;/.test(plainText(e.body)) && /devant 1/.test(plainText(e.headHtml));
})(), 'article hun incorrect');
check('m’ : passage absorbé dans me, sans article autonome', (() => {
  const me = run.entries.find(e => e.vedette === 'me' && /pron\. pers\. sujet,/.test(plainText(e.headHtml)));
  return !entryByName('m’') && me && /^je :/.test(plainText(me.body))
    && /<b>m’<\/b> devant voyelle/.test(me.body);
})(), 'article m’ parasite');

const houAllomorph = run.entries.find(e => e.vedette === 'hou' && e.variants.some(v => v.text === 'hous'));
check('hou : hous est rétabli comme variante de la seconde entrée hou', (() => {
  return houAllomorph && /^votre ;/.test(plainText(houAllomorph.body))
    && /devant voyelle/.test(plainText(houAllomorph.headHtml)) && !entryByName('hous');
})(), 'article hou/hous incorrect');
const dremad = entryByName('dremad');
check('dremad : dremeha et dremehad sont rétablis dans la même entrée', (() => {
  return dremad && !entryByName('dremehad') && dremad.variants.some(v => v.text === 'dremeha')
    && dremad.variants.some(v => v.text === 'dremehad') && /^vers, du côté de/.test(plainText(dremad.body));
})(), 'article dremad incorrect');
const marse = entryByName('marsé');
check('marsé : martezé et marsen sont rétablis, avec « peut-être » au corps', (() => {
  return marse && !entryByName('marsen') && marse.variants.some(v => v.text === 'martezé')
    && marse.variants.some(v => v.text === 'marsen') && plainText(marse.body) === 'peut-être.';
})(), 'article marsé incorrect');
const avaze = entryByName('avazé');
check('avazé : la mention « et devant voyelle » est conservée dans le titre', (() => {
  return avaze && /et devant voyelle/.test(plainText(avaze.headHtml))
    && avaze.variants.some(v => v.text === 'avazen') && avaze.variants.some(v => v.text === 'ava-zé' && v.sep === ';');
})(), 'mention avazé perdue');
const haEntries = run.entries.filter(e => e.vedette === 'ha');
check('ha : les mentions allomorphes restent dans les titres', (() => {
  return haEntries.some(e => /qui adoucit/.test(plainText(e.headHtml)) && /^Ton/.test(plainText(e.body))
      && /devant voyelle ou h muet/.test(plainText(e.headHtml)))
    && haEntries.some(e => /^Et\./.test(plainText(e.body)) && /hag/.test(plainText(e.headHtml))
      && /devant consonnes/.test(plainText(e.headHtml)) && /devant voyelles/.test(plainText(e.headHtml)));
})(), 'mentions ha incorrectes');

for (const [term, parent] of [['benùiér', 'benùeg'], ['añnoérzi', 'añnoér'],
  ['deu zorn', 'dorn'], ['koupian', 'kouifet'], ['nag', 'na'],
  ['hous', 'hou'], ['dremehad', 'dremad'], ['marsen', 'marsé']]) {
  const r = q(term);
  check('recherche « ' + term + ' » : retrouvée via ' + parent, r.results.some(s => s.e.vedette === parent),
    r.results.slice(0, 3).map(s => s.zone + ':' + s.e.vedette).join(','));
}

// 48. formes bretonnes des annotations : couleur, index titre et exclusions
const rAnbreet = q('anbréet');
const sAnbreet = rAnbreet.results.find(s => s.e.vedette === 'anbren'
  && (s.e.headForms || []).includes('anbréet'));
check('anbréet : forme de titre balisée et classée (95/head)', !!sAnbreet && sAnbreet.sc === 95
  && sAnbreet.zone === 'head' && /<span class="form"><i>anbréet<\/i><\/span>/.test(sAnbreet.e.headHtml),
  rAnbreet.results.slice(0, 3).map(s => s.sc + ':' + s.zone + ':' + s.e.vedette).join(', '));

const rRaou = q('raouein');
const sRaou = rRaou.results.find(s => s.e.vedette === 'reùein');
check('raouein : variante dialectale en zone titre', !!sRaou && sRaou.sc === 95 && sRaou.zone === 'head'
  && sRaou.e.headForms.includes('raouein') && /<span class="form"><i>raouein<\/i><\/span>/.test(sRaou.e.headHtml),
  rRaou.results.slice(0, 3).map(s => s.sc + ':' + s.zone + ':' + s.e.vedette).join(', '));

const rZeiaou = q('zéiaou');
const sZeiaou = rZeiaou.results.find(s => s.e.vedette === 'sé');
check('zéiaou : mention dialectale prioritaire sur le pluriel antérieur', !!sZeiaou && sZeiaou.sc === 95
  && sZeiaou.e.headForms.includes('zéiaou') && !sZeiaou.e.headForms.includes('séieu'),
  JSON.stringify(sZeiaou && sZeiaou.e.headForms));

const rTreo = q('treo');
const sTreo = rTreo.results.find(s => s.e.vedette === 'tra');
check('tra : formes dialectales et expressions en zone titre', !!sTreo && sTreo.sc === 95
  && ['tra', 'en trè-man', 'en trè-zé', 'treo', 'tro'].every(f => sTreo.e.headForms.includes(f))
  && !sTreo.e.headForms.includes('treu')
  && /<span class="form"><i>en trè-man<\/i><\/span>/.test(sTreo.e.headHtml),
  JSON.stringify(sTreo && sTreo.e.headForms));

const rTaulet = q('taulet');
const tauTitles = rTaulet.results.map(s => s.e.vedette);
const iTaulein = tauTitles.indexOf('taulein'), iTurel = tauTitles.indexOf('turel');
const iEueh = tauTitles.indexOf('eùeh'), iDisturel = tauTitles.indexOf('disturel');
check('taulet : taulein et turel avant eùeh', iTaulein >= 0 && iTurel >= 0 && iEueh >= 0
  && iTaulein < iEueh && iTurel < iEueh
  && rTaulet.results[iTaulein].sc === 95 && rTaulet.results[iTurel].sc === 95,
  tauTitles.slice(0, 5).join(' | '));
check('taulet : mot entier du corps avant partie de mot du titre', iEueh >= 0 && iDisturel >= 0
  && iEueh < iDisturel && rTaulet.results[iEueh].zone === 'body' && rTaulet.results[iDisturel].zone === 'head',
  tauTitles.slice(0, 5).join(' | '));

const betEntry = run.entries.find(e => e.vedette === 'bet');
const arfleietEntry = run.entries.find(e => e.vedette === 'arfleiet');
const ankoehatEntry = run.entries.find(e => e.vedette === 'ankoéhat');
check('formes de titre : pas de faux positif passé, exemple ou terminaison', !!betEntry && !!arfleietEntry
  && !!ankoehatEntry && !betEntry.headForms.includes('passé')
  && !/<span class="form"><i>passé<\/i><\/span>/.test(betEntry.headHtml)
  && !arfleietEntry.headForms.includes('m’em es ean') && !ankoehatEntry.headForms.includes('eit'),
  JSON.stringify({ bet: betEntry && betEntry.headForms, arfleiet: arfleietEntry && arfleietEntry.headForms,
    ankoehat: ankoehatEntry && ankoehatEntry.headForms }));

// 49. variantes absorbées avec leurs notices et allomorphes de « un »
const mixedVariantCases = [
  ['amhéliat', 'amhéliein ur vuoh', 'v. a. p. -et'],
  ['anbregérein', 'imbergerein', 'v. a.'],
  ['amourabl', 'amurabl', 'adj.']
];
for (const [vedette, variant, annotation] of mixedVariantCases) {
  const e = run.entries.find(x => x.vedette === vedette);
  check(vedette + ' : variante rétablie dans la ligne de vedette', !!e
    && e.variants.some(v => v.text === variant)
    && e.headHtml.includes('<i>' + variant + '</i><span class="sep">, </span><span class="anno"><i>')
    && e.annotationsPlain === annotation,
    e ? e.headHtml + ' | ' + e.annotationsPlain : 'article absent');
}
const unEntry = run.entries.find(e => e.vedette === 'un');
check('un : ul et ur balisés et indexés comme formes de titre', !!unEntry
  && /<span class="form"><b>ul<\/b><\/span>/.test(unEntry.headHtml)
  && /<span class="form"><i>ur<\/i><\/span>/.test(unEntry.headHtml)
  && unEntry.headForms.includes('ul') && unEntry.headForms.includes('ur'),
  unEntry ? unEntry.headHtml + ' | ' + JSON.stringify(unEntry.headForms) : 'article absent');
const rUr = q('ur');
const urUn = rUr.results.find(s => s.e.vedette === 'un');
check('ur : article un retrouvé en zone titre', !!urUn && urUn.sc === 95 && urUn.zone === 'head'
  && rUr.results.indexOf(urUn) < 50,
  rUr.results.slice(0, 5).map(s => s.sc + ':' + s.zone + ':' + s.e.vedette).join(' | '));

// 54. tirets de source : composes, formes élidées et renvois « id. »
const menahigiah = entryByName('menahigiah');
check('menahigiah : « - id. » produit un renvoi vers menahereh', (() => {
  return menahigiah && /data-q="menahereh"/.test(menahigiah.redirectHtml || '');
})(), menahigiah ? menahigiah.redirectHtml || 'renvoi absent' : 'article absent');
const goaiennek = entryByName('goaiennek');
check('goaiennek : goè- est une variante et adj. rejoint le titre', (() => {
  return goaiennek && goaiennek.variants.some(v => v.text === 'goè-' && v.trailingHyphen === '-')
    && /<b>goè<\/b>-/.test(goaiennek.headHtml)
    && goaiennek.annotationsPlain === 'adj.' && plainText(goaiennek.body) === 'veineux.';
})(), goaiennek ? goaiennek.headHtml + ' | ' + goaiennek.body : 'article absent');
const podourArgand = entryByName('podour-argand');
check('podour-argand : compose en une vedette et pluriel complet', (() => {
  return podourArgand && !entryByName('podour')
    && podourArgand.vedetteHtml === '<b>podour</b>-<i>argand</i>'
    && podourArgand.headHtml.includes('<span class="form"><b>poderion</b>-<i>argand</i></span>')
    && plainText(podourArgand.body) === 'orfèvre (l’A.).';
})(), podourArgand ? podourArgand.headHtml + ' | ' + podourArgand.body : 'article absent');
for (const [name, forms, definition] of [
  ['ingailhour', ['-lherion', '-lerion'], 'répartiteur, distributeur.'],
  ['salour', ['-lerion', '-lourian'], 'saleur, celui qui sale (Gr.).'],
  ['truheg', ['-heged', '-higed'], '(un) misérable, gredin, malotru.'],
  ['kansort', ['-éz', 'pl. ed'], 'compagnon, ami ; er h. le gaillard.'],
  ['tigr', ['-en'], '']
]) {
  check(name + ' : formes à tiret dans le titre, définition au corps', (() => {
    const e = entryByName(name);
    const head = plainText(e && e.headHtml);
    return e && forms.every(form => head.includes(form)) && plainText(e.body) === definition;
  })(), (() => {
    const e = entryByName(name);
    return e ? plainText(e.headHtml) + ' | ' + plainText(e.body) : 'article absent';
  })());
}

// 55. recherche : une occurrence en mot entier entre parenthèses est
// dépriorisée, mais reste au-dessus d'une préfixe ou d'une partie de mot.
function syntheticSearch(articles, term) {
  const synthetic = generateHTML(articles, []);
  const script = synthetic.match(/<script>([\s\S]*)<\/script>/)[1];
  const elements = {};
  const get = id => {
    if (!elements[id]) elements[id] = {
      innerHTML: '', value: '', listeners: {},
      addEventListener(ev, fn) { this.listeners[ev] = fn; },
      querySelectorAll() { return []; }
    };
    return elements[id];
  };
  const doc = { getElementById: get, addEventListener() {}, querySelectorAll() { return []; } };
  const loc = { search: '', pathname: '/' };
  const hist = { pushState() {} };
  const win = { addEventListener() {} };
  const runner = new Function('document', 'window', 'location', 'history',
    script + '\n;return { search, getResults: () => lastResults };')(doc, win, loc, hist);
  get('inputTextArea').value = term;
  runner.search();
  return runner.getResults().map(s => ({ vedette: s.e.vedette, sc: s.sc, zone: s.zone, whole: s.whole, exact: s.exact }));
}
const ranking = syntheticSearch([
  { vedette: 'normal', variants: [], body: 'une cible definition.' },
  { vedette: 'parenthese', variants: [], body: 'une (cible) definition.' },
  { vedette: 'cibleextra', variants: [], body: 'autre definition.' },
  { vedette: 'autre', variants: [], body: 'une anticible definition.' }
], 'cible');
check('parenthèses : ordre normal 75, parenthèse 66, préfixe 65, partie 30', (() => {
  return JSON.stringify(ranking.map(r => r.vedette + ':' + r.sc)) === JSON.stringify([
    'normal:75', 'parenthese:66', 'cibleextra:65', 'autre:30'
  ]) && ranking[1].whole;
})(), JSON.stringify(ranking));
const mixedRanking = syntheticSearch([
  { vedette: 'mixte', variants: [], body: '(cible) puis cible.' },
  { vedette: 'cibleextra', variants: [], body: 'autre definition.' }
], 'cible');
check('parenthèses : une occurrence hors parenthèses revalorise l’article', (() => {
  return mixedRanking[0] && mixedRanking[0].vedette === 'mixte' && mixedRanking[0].sc === 75;
})(), JSON.stringify(mixedRanking));

// 56. malloh : la parenthèse dialectale de sa variante ne doit pas
// l'absorber dans malitouch ; les deux entrées ont leur définition propre.
const malitouchEntry = entryByName('malitouch');
const mallohEntry = entryByName('malloh');
const mallohMentionHtml = '(b. van. <i>maloah</i>, <i>malah</i>, et <i>malach</i>, <i>malech</i>, devant <i>Tou</i>, Dieu)';
check('malloh : entrée autonome avec variante, mention et définition', (() => {
  return malitouchEntry && mallohEntry
    && plainText(malitouchEntry.body) === 'chancre, cancer.'
    && !/malloh/.test(malitouchEntry.body)
    && mallohEntry.variants.some(v => v.text === 'maluéh' && /b\. van\./.test(v.mention || '')
      && v.mentionHtml === mallohMentionHtml)
    && mallohEntry.annotationsPlain === 'm. pl. eu'
    && !/<\/?[a-z]/i.test(mallohEntry.plain)
    && /^malédiction, imprécation/.test(plainText(mallohEntry.body));
})(), mallohEntry ? mallohEntry.headHtml + ' | ' + mallohEntry.body : 'article absent');
const rMalloh = q('malloh');
check('malloh : la recherche renvoie son entrée autonome en premier', (() => {
  return rMalloh.results[0] && rMalloh.results[0].e.vedette === 'malloh' && rMalloh.results[0].sc === 100;
})(), rMalloh.results.slice(0, 3).map(s => s.sc + ':' + s.e.vedette).join(','));

// 57. « mieux » avant une variante avec notice grammaticale : la mention
// appartient à la vedette, et la forme ne devient pas un article parasite.
check('adoratour : « mieux adorér » est une variante et le corps est complet', (() => {
  const a = entryByName('adoratour');
  return a && a.variants.some(v => v.text === 'adorér' && v.mention === 'mieux')
    && /<span class="mention">mieux<\/span> <b>adorér<\/b>/.test(a.headHtml)
    && /^adorateur/.test(plainText(a.body)) && !entryByName('adorér');
})(), entryByName('adoratour') ? entryByName('adoratour').headHtml + ' | ' + entryByName('adoratour').body : 'article absent');
const rAdorer = q('adorér');
check('adorér : retrouvé comme variante de adoratour', rAdorer.results.some(s => s.e.vedette === 'adoratour'),
  rAdorer.results.slice(0, 3).map(s => s.e.vedette).join(','));

// 58. fusions de vedettes et connecteurs terminaux de série
const antEntry = entryByName('ant');
check('ant et and : une entrée, variantes et notices dans l’ordre de la source', (() => {
  return antEntry && !entryByName('and')
    && antEntry.variants.some(v => v.text === 'and')
    && plainText(antEntry.body) === 'raie, creux entre deux sillons.'
    && plainText(antEntry.headHtml) === 'ant, m. pl. eu ; and, pl. andeu';
})(), antEntry ? antEntry.headHtml + ' | ' + antEntry.body : 'article absent');
check('and : retrouvé comme variante de ant', q('and').results.some(s => s.e.vedette === 'ant'));

const bauzerEntry = entryByName('bauzér');
check('bauzér et bauzet : fusion dans l’ordre de la source, baujér distinct', (() => {
  return bauzerEntry && !entryByName('bauzet') && entryByName('baujér')
    && bauzerEntry.variants.some(v => v.text === 'bauzet')
    && plainText(bauzerEntry.body) === 'bavette (d’un tablier), piécette.'
    && plainText(bauzerEntry.headHtml) === 'bauzér, m. pl. ieu ; bauzet, m. pl. eu'
    && /dalot/.test(entryByName('baujér').body);
})(), bauzerEntry ? bauzerEntry.headHtml + ' | ' + bauzerEntry.body : 'article absent');
check('bauzet : retrouvé comme variante de bauzér', q('bauzet').results.some(s => s.e.vedette === 'bauzér'));

check('badailhour : connecteur final et retiré', (() => {
  const e = entryByName('badailhour');
  return e && plainText(e.body) === 'bâilleur.' && !/\bet\s*$/.test(plainText(e.body));
})(), entryByName('badailhour') ? entryByName('badailhour').body : 'article absent');
check('dornig : « De même » retiré, dournad suit la règle générale du paragraphe', (() => {
  const e = entryByName('dornig'), r = entryByName('dournad');
  return e && plainText(e.body) === 'petite main.' && r && r.redirectHtml
    && /data-q="dornig"/.test(r.redirectHtml) && /data-q="dornet mat"/.test(r.redirectHtml);
})(), 'corps ou redirection incorrect');
check('tigr : aucune définition inventée', (() => {
  const e = entryByName('tigr');
  return e && plainText(e.body) === '' && /m\./.test(e.annotationsPlain || '');
})(), 'définition ou article incorrect');

const diskourEntry = entryByName('diskour');
check('diskour : « id., -ein » et diskourrein fusionnés, homonyme diskourein conservé', (() => {
  const homonym = entryByName('diskourein');
  return diskourEntry && !entryByName('diskourrein')
    && (diskourEntry.heads || []).includes('diskourein')
    && (diskourEntry.heads || []).includes('diskourrein')
    && /dépendre, émonder, ébrancher/.test(plainText(diskourEntry.body))
    && homonym && plainText(homonym.body) === 'discourir.';
})(), diskourEntry ? diskourEntry.headHtml + ' | ' + diskourEntry.body : 'article absent');
check('diskourrein : retrouvé comme forme de diskour', (() => {
  const r = q('diskourrein');
  return r.results[0] && r.results[0].e.vedette === 'diskour' && r.results[0].zone === 'head';
})(), q('diskourrein').results.slice(0, 2).map(s => s.zone + ':' + s.e.vedette).join(','));
check('diskourein : les deux sens homonymes restent retrouvables', (() => {
  const r = q('diskourein');
  return r.results.some(s => s.e.vedette === 'diskour')
    && r.results.some(s => s.e.vedette === 'diskourein' && plainText(s.e.body) === 'discourir.');
})(), q('diskourein').results.slice(0, 3).map(s => s.e.vedette).join(','));

// 59. normalisation des notices, continuations de paragraphe et annotations
// sans définition, avec conservation des espaces insécables et de « || ».
check('mignon/el/mignonaj : formes fléchies de mignon, entrée mignonaj distincte', (() => {
  const m = entryByName('mignon'), n = entryByName('mignonaj');
  return m && n && n.variants.some(v => v.text === '-niaj')
    && n.headHtml.includes('-<b>niaj</b>') && !n.headHtml.includes('<b>-niaj</b>')
    && plainText(n.body) === 'caresse, amitié.'
    && !/caresse, amitié/.test(m.body) && /ami, favori/.test(m.body)
    && /<span class="form"><b>el<\/b><\/span>/.test(m.headHtml)
    && /<span class="form"><b>ellézed<\/b><\/span>/.test(m.headHtml)
    && !run.entries.some(x => x.vedette === 'el' && x.body === 'caresse, amitié.')
    && !run.entries.some(x => x.vedette === 'ellézed')
    && q('niaj').results.some(s => s.e.vedette === 'mignonaj');
})(), 'segmentation incorrecte');
check('jal/jalen : la continuation est fusionnée sans supprimer l’homonyme', (() => {
  const e = run.entries.find(x => x.vedette === 'jal' && x.body === 'engelure.');
  return e && e.variants.some(v => v.text === 'jalen')
    && !run.entries.some(x => x.vedette === 'jalen')
    && run.entries.filter(x => x.vedette === 'jal').length === 2
    && q('jalen').results.some(s => s.e.vedette === 'jal');
})(), 'continuation non fusionnée');
check('menal/-ein, : la ponctuation ne devient pas une vedette', (() => {
  const e = entryByName('menal');
  return e && (e.heads || []).includes('menalein')
    && /<b>-ein<\/b>,/.test(e.body) && !run.entries.some(x => x.vedette === '-ein,')
    && q('menalein').results.some(s => s.e.vedette === 'menal');
})(), entryByName('menal') ? entryByName('menal').body : 'article absent');
check('notices <i>m</i>. : point rétabli et définition séparée', (() => {
  const e = entryByName('achimant');
  return e && e.annotationsPlain === 'm.' && /^fin, achèvement/.test(plainText(e.body));
})(), entryByName('achimant') ? entryByName('achimant').headHtml : 'article absent');
check('arm : « arme » est la définition', (() => {
  const arm = entryByName('arm');
  return arm && arm.body === '<b>arme</b>.'
    && arm.annotationsPlain === 'm. pl. eu'
    && !/arme/.test(arm.headHtml);
})(), 'définition ou annotation incorrecte');
check('betraven et boetraben : une entrée, ordre de la source et notices réunis', (() => {
  const e = entryByName('betraven');
  return e && !entryByName('boetraben')
    && e.variants.some(v => v.text === 'boetraben')
    && plainText(e.body) === 'betterave.'
    && plainText(e.headHtml) === 'betraven, f. pl. betrav ; boetraben, f. pl. boetrab'
    && e.annotationsPlain === 'f. pl. betrav ; f. pl. boetrab'
    && q('boetraben').results[0] && q('boetraben').results[0].e.vedette === 'betraven'
    && q('betrav').results.some(s => s.e.vedette === 'betraven')
    && q('boetrab').results.some(s => s.e.vedette === 'betraven');
})(), 'fusion ou recherche incorrecte');
check('labels plain-text : notices de genre et de nombre remontées', (() => {
  const cases = [
    ['héchennour', 'm. pl. -nerion', 'scieur.'],
    ['kanton', 'm. pl. ieu', 'canton.'],
    ['lunetour', 'm. pl. -terion', 'lunettier.'],
    ['téz', 'm. pl. eu', 'toise'],
    ['dreskiz', 'f. pl. eu', 'passage pour l’eau']
  ];
  return cases.every(([name, annotation, definition]) => {
    const e = entryByName(name);
    return e && (e.annotationsPlain || '').includes(annotation)
      && plainText(e.body).includes(definition);
  });
})(), 'notice plain-text restée au corps');
check('continuations : pas de fusion des entrées sans relation de forme', (() => {
  return entryByName('arm') && entryByName('armaj');
})(), 'entrées fusionnées à tort');
check('source OCR : klohad est présent, k1ohad absent', (() => {
  return run.entries.some(e => JSON.stringify(e).includes('klohad'))
    && !run.entries.some(e => JSON.stringify(e).includes('k1ohad'));
})(), 'graphie incorrecte');
check('caractères invisibles : pas de U+0004 et les doubles barres sont conservées', (() => {
  return run.entries.every(e => !/\u0004/.test(JSON.stringify(e)))
    && run.entries.some(e => ((e.headHtml || '') + (e.body || '') + (e.notesHtml || '')).includes('||'));
})(), 'caractère invisible ou double barre perdu');
check('insécables : ils sont conservés dans le texte visible', (() => {
  return run.entries.some(e => /\u00a0/.test(e.body || ''));
})(), 'aucune insécable conservée');

// 60. recherche insensible aux accents, avec surlignage du texte d’origine.
const rZeiaouSansAccent = q('zeiaou');
check('recherche sans accent : zeyaou retrouve zéiaou et surligne l’original', (() => {
  return rZeiaouSansAccent.results.some(s => s.e.vedette === 'sé' && s.zone === 'head')
    && /<mark>zéiaou<\/mark>/.test(rZeiaouSansAccent.html);
})(), rZeiaouSansAccent.results.slice(0, 3).map(s => s.zone + ':' + s.e.vedette).join(', '));
const accentArticles = [
  { vedette: 'sans-accent', variants: [], body: 'zeiaou definition.' },
  { vedette: 'accentue', variants: [], body: 'zéiaou definition.' }
];
const rAccentSans = syntheticSearch(accentArticles, 'zeiaou');
check('accents : la graphie sans accent est prioritaire quand elle est saisie', (() => {
  return rAccentSans[0] && rAccentSans[0].vedette === 'sans-accent' && rAccentSans[0].exact
    && rAccentSans[1] && rAccentSans[1].vedette === 'accentue' && !rAccentSans[1].exact;
})(), JSON.stringify(rAccentSans));
const rAccentExact = syntheticSearch(accentArticles, 'zéiaou');
check('accents : la graphie accentuée est prioritaire quand elle est saisie', (() => {
  return rAccentExact[0] && rAccentExact[0].vedette === 'accentue' && rAccentExact[0].exact
    && rAccentExact[1] && rAccentExact[1].vedette === 'sans-accent' && !rAccentExact[1].exact;
})(), JSON.stringify(rAccentExact));
const rNbspPhrase = q('un, une');
check('recherche avec insécable : la phrase de un est retrouvée', (() => {
  return rNbspPhrase.results.some(s => s.e.vedette === 'un' && s.zone === 'body')
    && /<mark>un, une<\/mark>/.test(rNbspPhrase.html);
})(), rNbspPhrase.results.slice(0, 3).map(s => s.zone + ':' + s.e.vedette).join(', '));

// 61. Suffixes autonomes et dérivations dans le même paragraphe
const suffixCases = ['-aour', '-aù', '-eet', '-el', '-él', '-èt'];
check('suffixe : les articles autonomes sont restaurés', (() => {
  return suffixCases.every(name => entryByName(name))
    && run.entries.filter(e => e.vedette === '-en').length === 3
    && run.entries.filter(e => e.vedette === '-ér').length === 3
    && !/<b>-aour<\/b>/.test(entryByName('avoultren').body)
    && !/<b>-aù<\/b>/.test(entryByName('auzour').body)
    && !/<b>-el<\/b>/.test(entryByName('èl').body);
})(), 'suffixes absorbés ou perdus');
check('suffixe : les dérivations du même paragraphe restent fusionnées', (() => {
  const eru = entryByName('erù'), musk = entryByName('musk');
  return eru && musk && /<b>-en<\/b>/.test(eru.body) && /<b>-ad<\/b>/.test(musk.body)
    && !entryByName('-at -ein');
})(), 'dérivation scindée');

// 62. Coordinations et exception de mus
check('coordination : penneg conserve pennek et sa définition', (() => {
  const e = entryByName('penneg');
  return e && /pennek/.test(e.headHtml + e.body) && /grosse tête/.test(e.body)
    && !entryByName('pennek');
})(), 'pennek séparé ou définition perdue');
check('coordination : brudein et koustelé conservent leurs formes', (() => {
  const b = entryByName('brudein'), k = entryByName('koustelé');
  return b && k && /brudellat/.test(b.body) && /mauvais bruits/.test(b.body)
    && /kousteléein/.test(k.body) && /parier, gager/.test(k.body)
    && !entryByName('brudellat') && !entryByName('kousteléein');
})(), 'forme coordonnée séparée');
check('mus : -at -ein et munsat sont rattachés à mus', (() => {
  const e = entryByName('mus');
  return e && /<b>-at<\/b> <b>-ein<\/b>/.test(e.body) && /munsat/.test(e.body)
    && !entryByName('-at -ein');
})(), 'expression de mus scindée');

// 63. Notices et mentions de la source
check('source : farsi, farseu et expression adv. sont correctement analysés', (() => {
  const e = entryByName('farsi');
  return e && /<b>farseu<\/b>/.test(e.headHtml)
    && /<span class="anno"><i>expression adv.<\/i><\/span>/.test(e.headHtml)
    && !entryByName('farsi, farseu');
})(), 'vedette ou annotation incorrecte');
check('source : notices conj. et adj. et pron. séparées', (() => {
  const p = entryByName('pétremant'), a = entryByName('al'), b = entryByName('bousellek');
  return p && a && b && p.annotationsPlain === 'conj.' && plainText(p.body) === 'ou bien.'
    && a.annotationsPlain === 'adj. et pron.' && plainText(a.body) === 'autre.'
    && plainText(b.body) === 'joufflu.';
})(), 'notice restée dans le corps');
check('ponctuation : le point déplacé revient au corps', (() => {
  return plainText(entryByName('dog').body) === 'dogue.'
    && plainText(entryByName('doian').body) === 'doyen.';
})(), 'point final absent');
check('mentions : en et Arvor accompagnent la vedette suivante', (() => {
  const anko = entryByName('ankoéhenek'), arvor = entryByName('arvor');
  const arvorig = entryByName('Arvorig');
  const hum = entryByName('hum aroaregein');
  return anko && arvor && arvorig && hum
    && anko.headHtml.startsWith('<i>en </i>')
    && arvorig.headHtml.startsWith('<i>Arvor, en Arvor, en </i>')
    && plainText(arvor.body).endsWith('.')
    && plainText(entryByName('aroaregeh').body) === 'oisiveté.';
})(), 'mention détachée ou expression hum perdue');
check('tinéran : en t., en tinéran est rattaché à tinér', (() => {
  const tiner = entryByName('tinér');
  const result = q('tinéran');
  return tiner && !entryByName('tinéran')
    && /<i>en t\., en <\/i><b>tinéran<\/b>, <i>m\.<\/i>/.test(tiner.body)
    && /le tendron/.test(tiner.body)
    && tiner.heads.includes('tinéran')
    && result.results.some(s => s.e.vedette === 'tinér');
})(), 'expression détachée, définition perdue ou recherche cassée');
check('meleneg : mention, variante et notice restent dans le titre', (() => {
  const e = entryByName('meleneg');
  const result = q('mileineq');
  return e && e.vedetteMention === '(à Sarzeau)'
    && e.variants.some(v => v.text === 'mileineq' && v.italic)
    && e.annotationsPlain === 'm. pl. ed'
    && plainText(e.body) === 'verdier.'
    && result.results[0] && result.results[0].e.vedette === 'meleneg';
})(), 'mention, variante ou définition mal découpée');
check('sections : notes linguistes rattachées à CH, S et T', (() => {
  const ch = entryByName('CH'), s = entryByName('S'), t = entryByName('T');
  const but = entryByName('butumér'), ruz = entryByName('ruzein'), suz = entryByName('suzon');
  return ch && s && t && but && ruz && suz
    && /L’s prend souvent/.test(ch.body)
    && /Cette lettre initiale/.test(s.body)
    && /Cette lettre finale/.test(t.body) && /‘t/.test(t.body)
    && !/L’s prend souvent/.test(but.body)
    && !/Cette lettre initiale/.test(ruz.body)
    && !/Cette lettre finale/.test(suz.body)
    && !entryByName('‘t');
})(), 'note mal rattachée ou faux article résiduel');
check('soudénik : dérivation conservée dans soudén', (() => {
  const e = entryByName('soudén');
  const result = q('soudénik');
  return e && e.heads.includes('soudénik') && /<b>-ik<\/b>/.test(e.body)
    && !entryByName('soudénik')
    && result.results[0] && result.results[0].e.vedette === 'soudén';
})(), 'dérivation ou contexte de soudén perdus');

// 64. Index des notes : entités décodées, métadonnées et URLs exclues
check('notes : index texte nettoyé sans entités ni métadonnées', (() => {
  const e = entryByName('pahlat');
  return e && e.notesPlain.includes('pesseler > paisseler')
    && !/&(?:gt|amp|lt);/.test(e.notesPlain)
    && !/tlfi|littré|https?:/i.test(e.notesPlain);
})(), 'index des notes incorrect');

// 65. Tête avec formes fléchies et préambule : la notice doit être atteinte
// sans perdre les marqueurs ni ouvrir d'article sur une forme isolée.
check('-éz : pl. ed et quelquefois i restent dans le titre, fém. ouvre le corps', (() => {
  const e = entryByName('-éz');
  return e && JSON.stringify(e.variants.map(v => v.text)) === JSON.stringify(['ed', 'i'])
    && e.variants[0].mention === 'pl.' && e.variants[1].mention === 'quelquefois'
    && !/kahéz/.test(e.headHtml)
    && /^fém\.\s*: kahéz, chatte\.$/.test(plainText(e.body))
    && !entryByName('i');
})(), 'tête -éz mal analysée');

const parenVariantCases = [
  ['bizour', 'lér'],
  ['kouskadel', 'rohkennek']
];
for (const [vedette, variant] of parenVariantCases) {
  check(vedette + ' : pas de virgule inventée après la parenthèse', (() => {
    const e = entryByName(vedette);
    const v = e && e.variants.find(x => x.text === variant);
    return v && v.noSep === ' '
      && e.headHtml.includes('</span> <i>' + variant + '</i>')
      && !e.headHtml.includes('</span><span class="sep">, </span><i>' + variant + '</i>');
  })(), 'séparateur de variante incorrect');
}
check('oheh : Loth et les références restent dans le titre', (() => {
  const e = entryByName('oheh');
  const v = e && e.variants.find(x => x.text === 'oah');
  return v && v.noSep === ' ' && e.headHtml.includes('(b.-van.)</span> <i>oah</i>')
    && /Loth, <i>m\.<\/i> pl\./.test(e.headHtml)
    && /\(Ch\.\).*\(Gr\.\)/.test(e.headHtml)
    && plainText(e.body) === 'homme marié, maître, chef de maison.';
})(), 'référence ou définition oheh mal placée');
check('-el : fém. : reste au début du corps', (() => {
  const e = entryByName('-el');
  return e && plainText(e.headHtml) === '-el'
    && /^fém\.\s*: friponel,/.test(plainText(e.body));
})(), 'définition -el déplacée dans le titre');
check('saléad : pl. dans le titre, ér saléad hont dans le corps', (() => {
  const e = entryByName('saléad');
  return e && plainText(e.headHtml) === 'saléad, saléeu, pl.'
    && plainText(e.body) === 'ér saléad hont, à cette époque (Bul.)';
})(), 'notice ou définition saléad mal placée');
check('poteranedeu : même traitement que saléad', (() => {
  const e = entryByName('poteranedeu');
  return e && plainText(e.headHtml) === 'poteranedeu, pl.'
    && /<i>pl\.<\/i>/.test(e.headHtml)
    && plainText(e.body) === 'a boteranedeu, (suer) à grosses gouttes (Ch. ms.).'
    && /<i>a boteranedeu<\/i>/.test(e.body);
})(), 'notice ou expression poteranedeu mal placée');
check('notices v. : restent dans le titre', (() => {
  const don = run.entries.find(e => e.vedette === 'don' && /a pen don/.test(e.body));
  const dig = entryByName('digargusennein');
  return don && /v\.\s*:/.test(plainText(don.headHtml))
    && /^<i>a pen don<\/i>/.test(don.body)
    && dig && /v\. réfl\.\s*:/.test(plainText(dig.headHtml))
    && /^hum zigargusennein,/.test(plainText(dig.body));
})(), 'notice verbale déplacée dans le corps');

const idRedirectCases = {
  'dihou-': 'dishrouiennour',
  'douséniad': 'dousén',
  'druein': 'druat',
  'Jannig': 'Jannet'
};
for (const [vedette, target] of Object.entries(idRedirectCases)) {
  check(vedette + ' : id. renvoie à ' + target, (() => {
    const e = entryByName(vedette);
    return e && plainText(e.body) === 'id.'
      && e.redirectHtml.includes('data-q="' + target + '"');
  })(), 'redirection absente ou incorrecte');
}

// 61. corrections de la passe de vérification libre
const pluskenEntry = entryByName('plusken');
check('plusken : -skad et -chad sont rattachés au pluriel', (() => {
  return pluskenEntry && !entryByName('-skad')
    && plainText(pluskenEntry.headHtml) === 'plusken, pluchen, f. pl. -skad, -chad'
    && plainText(pluskenEntry.body) === 'pelure, coque, cosse, membrane, pellicule.'
    && ['-skad', '-chad'].every(form => pluskenEntry.heads.includes(form));
})(), pluskenEntry ? pluskenEntry.headHtml + ' | ' + pluskenEntry.body : 'article absent');

for (const [name, head, bodyStart] of [
  ['bijon', 'bijon, m. :', 'merher er bijon,'],
  ['chlam', 'chlam, m. pl. eu :', 'chlam dan,'],
  ['-idanted', '-idanted, m. :', 'lizidanted,']
]) {
  check(name + ' : notice dans le titre, expression dans le corps', (() => {
    const e = entryByName(name);
    return e && plainText(e.headHtml) === head && plainText(e.body).startsWith(bodyStart);
  })(), entryByName(name) ? plainText(entryByName(name).headHtml) + ' | ' + plainText(entryByName(name).body) : 'article absent');
}

for (const [name, annotation, definition] of [
  ['braounennig', 'f', 'petit brin'],
  ['goaratennig', 'f pl. eu.', 'petit ruisseau.'],
  ['kariolen', 'f.', 'char, carriole, voiture.'],
  ['huigellennet', 'part.', 'tuméfié.'],
  ['Malastreg', 'm.', 'Malestroit'],
  ['tèr', 'f.', 'trois.']
]) {
  check(name + ' : notice plain-text remontée', (() => {
    const e = entryByName(name);
    return e && (e.annotationsPlain || '').includes(annotation)
      && plainText(e.body).includes(definition);
  })(), entryByName(name) ? plainText(entryByName(name).headHtml) + ' | ' + plainText(entryByName(name).body) : 'article absent');
}
check('skoarneg : skoarnek et adj. sont fusionnés dans le titre', (() => {
  const e = entryByName('skoarneg');
  return e && !entryByName('skoarnek')
    && plainText(e.headHtml) === 'skoarneg, s.m., skoarnek, adj.'
    && /^\(écuelle\) à oreilles/.test(plainText(e.body))
    && (e.annotationsPlain || '').includes('s.m.')
    && (e.annotationsPlain || '').includes('adj.');
})(), 'fusion ou définition incorrecte');

for (const [name, forbidden] of [
  ['abeban', 'abeban, ('],
  ['bugad', '(bas van. bigoad Loth),'],
  ['hoantus', '(l’A.), adj.']
]) {
  check(name + ' : pas de virgule ajoutée autour de la mention', (() => {
    const e = entryByName(name);
    return e && !plainText(e.headHtml).includes(forbidden);
  })(), entryByName(name) ? plainText(entryByName(name).headHtml) : 'article absent');
}
for (const [name, expected] of [
  ['ah !', 'ah ! interj.'],
  ['ai ! aiau ! aiou !', 'ai ! aiau ! aiou ! interj.']
]) {
  check(name + ' : notice interj. sans virgule fantôme', (() => {
    const e = run.entries.find(x => x.vedette.replace(/\u00a0/g, ' ') === name);
    return e && plainText(e.headHtml) === expected;
  })(), 'titre incorrect');
}

check('barùek : l’ordre de la coordination et de la définition est conservé', (() => {
  const e = entryByName('barùek');
  if (!e) return false;
  const body = plainText(e.body);
  return plainText(e.headHtml) === 'barùek, adj. et barùeg, m. pl. ed, barùiged'
    && body.indexOf('barbu') < body.indexOf('f. barùegen')
    && !plainText(e.headHtml).includes('barùegen');
})(), 'ordre des blocs inversé');

check('liens : accents, variantes et coordinations sont résolus', (() => {
  const adrez = entryByName('adrez'), bailhog = entryByName('bailhog');
  const devoem = entryByName('devoém'), intertan = entryByName('intertan');
  return adrez && /data-q="tréz"/.test(adrez.body) && />trez<\/a>/.test(adrez.body)
    && bailhog && /data-q="mailhog"/.test(bailhog.body) && /data-q="balog"/.test(bailhog.body)
    && devoem && /data-q="divoem"/.test(devoem.body)
    && intertan && /data-q="é-tretant"/.test(intertan.body);
})(), 'lien absent ou libellé altéré');
check('liens : aucune cible absente n’est inventée', (() => {
  const oni = entryByName('-oni'), beuzen = entryByName('beuzen');
  return oni && /data-q="rustoniein"/.test(oni.body) && !/data-q="goardonigiah"/.test(oni.body)
    && beuzen && !/data-q="bouiz"/.test(beuzen.body);
})(), 'lien vers une cible inexistante');

// 62. séparateurs de mentions et ordre des annotations après correction
for (const [name, expected] of [
  ['malloh', 'malloh, maluéh (b. van. maloah, malah, et malach, malech, devant Tou, Dieu), m. pl. eu'],
  ['inojen', 'inojen (Lorient, Hennebont), inorzen (Baud), s.'],
  ['hoantus', 'hoantus, hoanteüs (Ch. ms.), hoanti (l’A.) adj.'],
  ['kas', 'kas, kass (par a bref), m. pl. eu']
]) {
  check(name + ' : séparateur de mention conservé', (() => {
    const e = run.entries.find(x => x.vedette === name && plainText(x.headHtml) === expected);
    return !!e;
  })(), run.entries.filter(x => x.vedette === name).map(x => plainText(x.headHtml)).join(' | '));
}
check('ferm et infam : formes fléchies remontées sans bloquer la coordination de catégories', (() => {
  const ferm = entryByName('ferm'), infam = entryByName('infam');
  return ferm && infam
    && plainText(ferm.headHtml) === 'ferm, adj. et adv., f. pl. eu'
    && plainText(infam.headHtml) === 'infam, ifam, adj. et s. m., f. -éz, pl. ed'
    && !plainText(ferm.body).includes('f. pl. eu')
    && !plainText(infam.body).includes('f. -éz');
})(), 'formes fléchies ou coordination incorrectes');
check('méz : les formes après l’expression restent dans le corps', (() => {
  const e = entryByName('méz');
  return e && plainText(e.headHtml) === 'méz, m. :'
    && plainText(e.body).startsWith('ér méz, dehors')
    && plainText(e.body).includes('pl. mézeu, champs, campagne')
    && !plainText(e.headHtml).includes('mézeu');
})(), entryByName('méz') ? plainText(entryByName('méz').headHtml) + ' | ' + plainText(entryByName('méz').body) : 'article absent');

// 63. corrections de la passe d'audit
check('-ous : la notice de catégorie précède la définition, les formes suivent', (() => {
  const e = entryByName('-ous');
  return e && plainText(e.headHtml) === '-ous, adj. et subst.'
    && plainText(e.body).startsWith('indiquant d’ordinaire une mauvaise qualité')
    && plainText(e.body).includes('pl. ed, f. -el, pl. -elled.')
    && !plainText(e.headHtml).includes('pl. ed');
})(), entryByName('-ous') ? plainText(entryByName('-ous').headHtml) + ' | ' + plainText(entryByName('-ous').body) : 'article absent');
check('suff. reste dans le corps des articles de suffixe', (() => {
  const expected = new Map([[56, '-ad'], [58, '-ad'], [5501, '-iad'], [8426, '-oh'], [8427, '-oh'],
    [8441, '-on'], [8443, '-oni'], [11366, '-vet'], [11424, '-zont']]);
  return [...expected].every(([id, name]) => {
    const e = run.entries.find(x => x.id === id);
    return e && e.vedette === name && plainText(e.body).startsWith('suff.')
      && !plainText(e.headHtml).includes('suff.');
  });
})(), 'une notice suff. a été déplacée dans le titre');
check('aucun titre ne se termine par une virgule orpheline', (() => {
  const bad = run.entries.filter(e => /<i>[^<]*,\s*<\/i>(?:<\/span>)+\s*$/.test(e.headHtml));
  return bad.length === 0;
})(), run.entries.filter(e => /<i>[^<]*,\s*<\/i>(?:<\/span>)+\s*$/.test(e.headHtml)).map(e => e.vedette).join(','));
check('guerhid : la cible du lien est celle de son libellé', (() => {
  const e = entryByName('gourhed');
  return e && /data-q="guerhid"[^>]*>guerhid<\/a>/.test(e.body)
    && !/data-q="gourhed"[^>]*>guerhid<\/a>/.test(e.body);
})(), entryByName('gourhed') ? entryByName('gourhed').body.slice(-250) : 'article absent');

// 64. mentions linguistiques déplacées en en-tête
check('mentions de mutation en en-tête, definitions au corps', (() => {
  const ids = [0, 2114, 2329, 3090, 3396, 3459, 5061, 5089, 5090, 5195, 5302, 5475, 8679, 9405, 9406, 9408, 10250];
  return ids.every(id => {
    const e = run.entries.find(x => x.id === id);
    return e && /adoucit|aspire|renforce|affaiblit|adoucissant/.test(plainText(e.headHtml))
      && !/^(?:particule\s+)?(?:qui\s+|adoucissant)/.test(plainText(e.body));
  });
})(), 'une mention de mutation est restée au corps');
check('mentions de temps en en-tête après une notice verbale', (() => {
  const ids = [1010, 2212, 3289, 6143, 8397, 8403, 10190, 10227];
  return ids.every(id => {
    const e = run.entries.find(x => x.id === id);
    return e && /à l[’']/.test(plainText(e.headHtml)) && !/^à l[’']/.test(plainText(e.body));
  });
})(), 'une mention de temps est restée au corps');
check('notices de rôle de pronom en en-tête', (() => {
  const ids = [3540, 5196, 5360, 5384, 5513, 7727, 7728, 8437, 8439, 10698, 10699];
  return ids.every(id => {
    const e = run.entries.find(x => x.id === id);
    return e && /pron\./.test(plainText(e.headHtml))
      && !/^(?:compl[ée]ment|r[ée]gime de pr[ée]p\.|sujet|expl[ée]tif|emphatique)/.test(plainText(e.body));
  });
})(), 'une notice de rôle est restée au corps');

// 66. Les mentions grammaticales de la ligne de vedette alimentent l'index
// des annotations, y compris lorsqu'elles sont rattachées à une variante.
check('index : mentions grammaticales recherchables en zone annotation', (() => {
  const cases = [
    ['dremad', 'devant voyelle'],
    ['ha', 'devant voyelle ou h muet'],
    ['ha', 'devant voyelles'],
    ['marsé', 'ordinairement devant voyelle'],
    ['bizour', 'pl. ieu'],
    ['kouskadel', 'f. pl. -lleu'],
    ['-éz', 'quelquefois']
  ];
  return cases.every(([name, term]) => q(term).results.some(s =>
    s.e.vedette === name && s.zone === 'anno'));
})(), 'mention absente de l’index des annotations');
check('index : « part. eit » est recherchable dans ankoéhat', (() => {
  return q('part. eit').results.some(s => s.e.vedette === 'ankoéhat' && s.zone === 'anno');
})(), 'mention de participe absente de l’index');

console.log(fails ? '\n' + fails + ' ÉCHEC(S)' : '\nTOUS LES TESTS PASSENT');
process.exit(fails ? 1 : 0);
