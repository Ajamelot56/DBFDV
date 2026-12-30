#!/usr/bin/env node
/**
 * Extraction 003 — analyse par structure :
 *   <b>vedette</b> [, <b>variante HV</b> | <i>variante BV</i>]* , <i>notice</i>  [formes fléchies]  définition
 *
 * Règles :
 *  - Un candidat <b> est une vedette s'il est suivi (après d'éventuelles variantes
 *    séparées par des virgules) d'une notice grammaticale en <i>.
 *  - Un <b> précédé de « pl. », « m. », « f. », « sg. », « fém. » est une forme
 *    fléchie, jamais une vedette ni une variante.
 *  - Le balayage candidat -> notice s'arrête en cas de phrase terminée («. », «; »).
 *  - Les annotations entre parenthèses sont traversées sans être prises pour des variantes.
 *  - La sentinelle \u0001 (posée par clean_002 à chaque frontière de paragraphe) :
 *    un token en gras/italique en début de paragraphe n'est jamais une variante,
 *    mais un groupe vedette → notice peut traverser une frontière de paragraphe
 *    (définitions en paragraphes indentés de continuation).
 *  - Dérivés élidés (« -ein », « -ig »…) : un article dont la vedette est un suffixe
 *    est fusionné dans l'article précédent lorsque le texte qui précède se termine
 *    par « , » ou « ; » (énumération inachevée) ou par « id. » ; un vrai article de
 *    suffixe (« -adur, m. pl. eu ») suit une phrase finie et garde son entrée.
 *  - Cas particulier : article entièrement en italique (<i><b>abiet </b>ged er guin, part. ...</i>).
 */

const fs = require('fs');
const path = require('path');

// Usage : node extract.js [fichier-source-nettoyé]
const SOURCE = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(__dirname, 'DBFV-cleaned.html');
const OUT_JSON = path.join(__dirname, 'dictionnaire-vannetais.json');
const OUT_HTML = path.join(__dirname, 'dictionnaire-vannetais.html');

// ---------------------------------------------------------------- utilities

// ancre de note de bas de page, posée par clean_odt.py à la position exacte :
// « s’abattre\u00021\u0002, diminuer… » — transparente pour le parsing, convertie
// en appel de note dans l'application
const MARK_RE = /\u0002[^\u0002]*\u0002/g;
// passage masqué de l'ODT (étiquette « Littré », [sic]…) : transparent pour le
// parsing, rendu en bulle-astérisque dans l'application
const MSK_RE = /\u0006[^\u0006]*\u0006/g;

// Les comparaisons de structure traitent U+00A0 comme une espace ordinaire,
// sans modifier le texte visible qui est conservé dans les articles.
function normalizeSpaces(value) {
    return String(value || '').replace(/\u00a0/g, ' ');
}

function extractBody(html) {
    const m = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (!m) throw new Error('<body> introuvable');
    // conserver la sentinelle \u0001 (frontières de paragraphe posées par clean_002)
    return m[1].replace(/<\/?p[^>]*>/gi, '').replace(/[^\S\u00a0]+/g, ' ').trim();
}

// Le caractère qui précède (hors espaces) est-il la sentinelle de paragraphe ?
function atParaStart(content, idx) {
    let j = idx - 1;
    for (;;) {
        while (j >= 0 && /\s/.test(content[j])) j--;
        // une ancre de note ou un passage masqué entre la sentinelle et la
        // vedette est transparent
        if (j >= 0 && (content[j] === '\u0002' || content[j] === '\u0006')) {
            const open = content.lastIndexOf(content[j], j - 1);
            if (open !== -1) { j = open - 1; continue; }
        }
        break;
    }
    return j >= 0 && content[j] === '\u0001';
}

function makeTextToken(raw, start, end) {
    const text = raw.replace(/<\/?sup>/g, '');
    if (!text) return null;
    const token = { type: 'text', text, start, end };
    if (text !== raw) {
        token.rawText = raw;
        token.positions = [];
        const re = /<\/?sup>/g;
        let last = 0, m;
        while ((m = re.exec(raw)) !== null) {
            for (let i = last; i < m.index; i++) token.positions.push(start + i);
            last = re.lastIndex;
        }
        for (let i = last; i < raw.length; i++) token.positions.push(start + i);
    }
    return token;
}

function tokenOffset(token, index) {
    if (!token.positions) return token.start + index;
    return index >= token.text.length ? token.end : token.positions[index];
}

function tokenize(content) {
    const tokens = [];
    const pushText = (raw, start, end) => {
        const token = makeTextToken(raw, start, end);
        if (token) tokens.push(token);
    };
    const re = /<b>([^<]*)<\/b>|<i>([^<]*)<\/i>/g;
    let last = 0, m;
    while ((m = re.exec(content)) !== null) {
        if (m.index > last) pushText(content.slice(last, m.index), last, m.index);
        const paraStart = atParaStart(content, m.index);
        if (m[1] !== undefined) tokens.push({ type: 'b', text: m[1], start: m.index, end: re.lastIndex, paraStart });
        else tokens.push({ type: 'i', text: m[2], start: m.index, end: re.lastIndex, paraStart });
        last = re.lastIndex;
    }
    if (last < content.length) pushText(content.slice(last), last, content.length);
    return tokens;
}

// Notice grammaticale ? (« v. a. », « m. », « f. pl. », « suff. d'adj. », « v. au prés. », ...)
const CONNECTORS = new Set(['et', 'ou', 'au', 'de', 'en', 'réfl', 'pron', 'prés', 'pl', 'sg']);

function isNotice(text) {
    const s = text.replace(/\s+/g, ' ').trim();
    if (!s || s.length > 40) return false;
    if (/^expression\s+adv\.$/i.test(s)) return true;
    if (/^pronom\s+pers\.?$/i.test(s)) return true;
    // labels de métalangage sans point final : « -a, infinitifs, marquant… »,
    // « -a, radical de verbes… » (articles de suffixes)
    if (/^(infinitifs?|radical)$/i.test(s)) return true;
    // étiquettes à mot plein sans point final : « n. de nombre », « n. de lieu »,
    // « n. pr. de lieu », « pron. indéfini », « v. défectif », « n. abstraits »,
    // « pers. sing. indic. prés. : karan »… Une forme bretonne (vedette ou
    // variante) ne contient jamais de point suivi d'une espace, donc un token
    // stylé qui commence par une abréviation et continue par autre chose est
    // une étiquette, jamais une forme fléchie ni une variante
    if (/^\p{L}+\./u.test(s) && !/^[\p{L}’'-]+\.$/u.test(s)) return true;
    const toks = s.split(' ');
    for (const tok of toks) {
        if (/[.,;]$/.test(tok)) continue;
        if (CONNECTORS.has(tok.toLowerCase())) continue;
        // étiquettes coupées par le style dans l'ODT : « <i>int</i>. », « <i>pron</i>. »
        if (/^(int|interj|pron|adj|adv|part|conj|pr[ée]p|prep|subst|r[ée]fl|superl|interrog|impers)$/i.test(tok)) continue;
        return false;
    }
    // « n. », « pr. », « géo. » : noms propres (« Roehon, Roahon, n. pr. géo. Rennes ») ;
    // étiquette nue isolée par le style (« <i>pron</i>. » découpé en deux tokens)
    return /[vmfsn]\.|adj\.|adv\.|prép\.|prep\.|part\.|pron\.|pr\.|conj\.|interj\.|int\.|suff\.|préf\.|fém\.|réfl|géo|comp\.|sup\./i.test(s)
        || /^(int|interj|pron|adj|adv|part|conj|pr[ée]p|prep|subst|r[ée]fl|superl|interrog|impers)$/i.test(s)
        || /^(pl|p|art|loc|geogr|ord|a|plur|interr|relat|rég)\.$/i.test(s);
}

// « pl. <b>eu</b> » ou « pl. <b>ed</b>, <b>eu</b> » : forme fléchie, pas une vedette.
// Le contexte fléchi se propage en chaîne à travers les formes séparées par des virgules.
const MARKER_PL = /(^|[\s>])(pl|plur|sg)\s*\.?,?\s*$/;
const MARKER_G = /(^|[\s>])(f|m|fém|s\.m)\s*\.\s*,?\s*$/;
// temps du présent (« prés. <b>a</b> ») : forme fléchie, pas une vedette
const MARKER_PRES = /(^|[\s>])prés\s*\.?,?\s*$/i;
// comparatif et superlatif (« comp. <b>liproh</b> », « sup. <b>lipran</b> ») :
// formes fléchies de l'article en cours, jamais de nouvelles vedettes
const MARKER_COMP = /(^|[\s>])(comp|sup)\s*\.?,?\s*$/i;
// Diminutif ou singulier d'une forme pleine (« dim. <b>kamuzellig</b> »,
// « sing. <b>artichauden</b> ») : le mot ne doit pas ouvrir un article.
// Les suffixes à tiret (« dim. -ig », « sing. -ñnien ») suivent leur propre
// règle de fusion et ne sont pas concernés par ce marqueur.
const MARKER_DIM = /(^|[\s>])dim\s*\.?,?\s*$/i;
const MARKER_SING = /(^|[\s>])sing\s*\.?,?\s*$/i;

function isInflected(tokens, idx, depth) {
    depth = depth || 0;
    if (depth > 4) return false;
    let s = '';
    for (let i = idx - 1; i >= 0 && s.length < 25; i--) s = tokens[i].text + s;
    // Un marqueur de genre/nombre ne traverse pas une frontière de paragraphe :
    // « … sing. -ñnien, f. ¶ megin… » ne fait pas de megin une forme fléchie.
    const paraCut = s.lastIndexOf('\u0001');
    if (paraCut !== -1) s = s.slice(paraCut + 1);
    let tr = s.replace(/\u0001/g, ' ').replace(MARK_RE, '').replace(MSK_RE, '').trim();
    // une parenthèse en fin de contexte (« pl. (peu usité) <b>eu</b> ») est
    // transparente pour la détection du marqueur fléchi ; les variantes
    // typographiques du marqueur (« pl . », « plur. ») sont gérées par les
    // expressions MARKER_PL / MARKER_G
    let before;
    do { before = tr; tr = tr.replace(/\([^()]*\)\s*$/, '').trim(); } while (tr !== before);
    // Une série fléchie peut se poursuivre par « et/ou -forme » après une
    // notice de genre, de nombre ou de participe. Ne pas confondre ce contexte
    // avec un dérivé verbal élidé (« v. a. … et -ein »).
    const flexSeries = tr.split(';').pop().trim();
    if (/^(?:\([^)]*\)\s*)*(?:f|m|fém|pl|plur|sg|p|part|prés|comp|sup)\./i.test(flexSeries)
        && /(?:et|ou)\s*[-–—]\s*$/i.test(flexSeries)) return true;
    const fullForm = (MARKER_DIM.test(tr) || MARKER_SING.test(tr)) && !/^[-–—]/.test(tokens[idx].text);
    const markerTr = tr.replace(/[-–—]\s*$/, '');
    if (MARKER_PL.test(markerTr) || MARKER_G.test(markerTr) || MARKER_PRES.test(markerTr)
        || MARKER_COMP.test(markerTr) || fullForm) return true;
    const prevTok = tokens[idx - 1];
    if (prevTok && prevTok.type === 'text' && /^[\s(),;:\u0001]+$/.test(prevTok.text.trim()) && /,/.test(prevTok.text)) {
        for (let i = idx - 2; i >= 0; i--) {
            if (tokens[i].type === 'b') return isInflected(tokens, i, depth + 1);
            if (tokens[i].type === 'i') return false;
        }
    }
    return false;
}

// Mentions qui précèdent une forme sans en faire partie : « var. de Y »,
// « b. van. X » ou « bas van. X ». Elles sont conservées comme mention de la
// variante suivante, au lieu d'être traversées puis perdues.
function matchLeadMention(value) {
    const m = /^(?:[,;]\s*)?(var\.\s+de|b\.?[\s.-]*(?:van|vann?|v)\.?)\s*[,;:]?$/i.exec(String(value || '').trim());
    return m ? m[1] : null;
}

// Tranche de texte acceptable entre vedette/variantes et notice : ponctuation,
// abréviations grammaticales connues (« part. », « prés. »…), mots sans point.
function chunkOk(rawSep) {
    // la sentinelle \u0001 (frontière de paragraphe) est transparente ici :
    // un groupe vedette → notice peut traverser un paragraphe de continuation
    const sep = rawSep.replace(/\u0001/g, ' ').replace(MARK_RE, '').replace(MSK_RE, '').trim();
    if (sep === '') return true;
    if (matchLeadMention(sep)) return true;
    // mention de variante dialectale avant une forme : « à Sarzeau Roan-doar », « à Sarz. Roan-mor »
    // (ponctuation initiale admise : la tranche vient après « Roèuon, »)
    if (/^[,;]?\s*à\s+[\p{L}’']+\.?$/u.test(sep)) return true;
    // mention dialectale parenthétisée après une forme : « inojen (Lorient,
    // Hennebont), inorzen (Baud) », « (Ch. ms.) » — traversée, puis rattachée
    // par groupTest à la forme qu'elle décrit (jamais perdue)
    if (/^(?:\([^()]*\))+[,;:]?$/.test(sep)) return true;
    if (sep.length > 100) return false;
    if (/;\s/.test(sep)) return false;
    for (const tok of sep.split(/\s+/)) {
        if (/^[(),;:«»…'’–—.*!-]+$/.test(tok)) continue;
        // coordination entre têtes d'un même groupe : « avé ou avé Maria »
        if (/^(et|ou|et\/ou)$/i.test(tok)) continue;
        const core = tok.replace(/[),;:»«…]+$/, '');
        if (/\.$/.test(core) && ABBR.has(core.toLowerCase())) continue;
        return false;
    }
    return true;
}

// ------------------------------------------------------- analyse d'un candidat

// Abréviations admises dans les tranches de texte entre vedette et notice
const ABBR = new Set(['part.', 'prés.', 'pl.', 'sg.', 'f.', 'm.', 'n.', 's.', 'v.', 'adj.', 'adv.',
    'pron.', 'conj.', 'interj.', 'int.', 'suff.', 'préf.', 'loc.', 'fig.', 'lit.', 't.', 'id.', 'fam.',
    'hum.', 'absol.', 'métaph.', 'réfl.', 'fém.', 'inv.', 'ext.', 'p.', 'syn.', 'var.', 'redupl.',
    'onomat.', 'did.', 'ellipt.', 'pop.', 'subst.', 'pass.', 'impers.', 'interrog.', 'exclam.',
    'affaibl.', 'dér.', 'c.', 'cf.', 'comp.', 'sup.', 'contr.', 'dial.', 'b.', 'a.',
    'van.', 'h.', 'haut.', 'bas.', 'dim.']);
// Marqueurs de forme qui, suivis de deux-points, ouvrent une définition
// (« fém. : kahéz »), et non une notice de tête comme « pl. ».
const FORM_ABBR = new Set(['sg.', 'f.', 'm.', 'fém.', 'p.', 'part.', 'prés.', 'comp.', 'sup.']);

// une tranche de texte réduite à des abréviations grammaticales (« p. »,
// « v. a. p. ») : fragment de notice, jamais une fin de phrase
function allAbbr(s) {
    const toks = s.replace(/\u0002[^\u0002]*\u0002/g, ' ').replace(/\u0006[^\u0006]*\u0006/g, ' ')
        .trim().split(/\s+/).filter(Boolean);
    return toks.length > 0 && toks.every(w => ABBR.has(w.toLowerCase()));
}

// Notice en texte simple qui clôt nettement une ligne de vedette :
// abréviation suivie de deux-points, « id. » seul ou marque de réflexivité.
function abbreviationClosure(value) {
    const words = String(value || '').replace(/^[\s,;]+/, '').split(/\s+/)
        .filter(w => /[\p{L}]/u.test(w));
    const core = w => w.replace(/^[(:]+|[):]+$/g, '')
        .replace(/[,;:]+$/, '').toLowerCase();
    if (!words.length || !words.every(w => ABBR.has(core(w)))) return null;
    const idOnly = words.length === 1 && core(words[0]) === 'id.';
    const reflexive = words.some(w => core(w) === 'réfl.');
    const bodyLead = /:/.test(value) && words.every(w => FORM_ABBR.has(core(w)));
    if (!/:/.test(value) && !idOnly && !reflexive) return null;
    return { idOnly, reflexive, bodyLead };
}

// Tiret de suffixe en texte simple (« -<b>ig</b> », le tiret hors du gras) :
// position du tiret si le jeton texte qui précède le gras se TERMINE par un
// tiret précédé d'une phrase close ou d'un paragraphe ; -1 sinon. Sont exclus :
// les formes fléchies (« pl. -<b>terion</b> », abréviation avant le tiret) et
// les énumérations de dérivés élidés (« ; -<b>ein</b> », « , -<b>ig</b> »).
function suffixHyphenPos(tokens, bi) {
    const t = tokens[bi - 1];
    if (!t || t.type !== 'text') return -1;
    const hm = /([-–—])\s*$/.exec(t.text);
    if (!hm) return -1;
    const clean = s => s.replace(/\u0002[^\u0002]*\u0002/g, '').replace(/\u0006[^\u0006]*\u0006/g, '');
    let before = clean(t.text.slice(0, hm.index));
    if (!before.trim()) {   // jeton réduit au tiret : regarder le jeton précédent
        const p = tokens[bi - 2];
        if (!p || p.type !== 'text') return -1;
        before = clean(p.text);
    }   // jeton réduit au tiret : regarder le jeton précédent
    // abréviation avant le tiret (« pl. -<b>terion</b> », « , p. -<b>seit</b> ») :
    // forme fléchie, pas un article de suffixe (la ponctuation est ignorée)
    const words = before.trim().split(/\s+/).filter(w => /[\p{L}]/u.test(w));
    if (words.length && words.every(w => ABBR.has(w.toLowerCase()))) return -1;
    if (!/(?:\u0001|\.)\s*$/.test(before)) return -1;
    return tokenOffset(t, hm.index);
}

// position du tiret si le jeton texte qui précède le gras se TERMINE par un
// tiret dans une énumération de dérivés élidés (« ; -<b>en</b> », « , -<b>ig</b> ») :
// la vedette doit reprendre le tiret (« -en »), comme si le tiret était dans
// le gras, pour être fusionnée avec son article de base par mergeSuffixEntries.
// Le corps de l'article précédent s'arrête au tiret.
function elidedDerivedHyphenPos(tokens, bi) {
    const t = tokens[bi - 1];
    if (!t || t.type !== 'text') return -1;
    const hm = /([-–—])\s*$/.exec(t.text);
    if (!hm) return -1;
    const clean = s => s.replace(/\u0002[^\u0002]*\u0002/g, '').replace(/\u0006[^\u0006]*\u0006/g, '');
    let before = clean(t.text.slice(0, hm.index));
    if (!before.trim()) {   // jeton réduit au tiret : regarder le jeton précédent
        const p = tokens[bi - 2];
        if (!p || p.type !== 'text') return -1;
        before = clean(p.text);
    }
    // énumération inachevée : « ; », « , » ou une coordination avant le tiret
    // (« … et -<b>el</b> »)
    if (!/(?:[;,]|\b(?:et|ou))\s*$/i.test(before)) return -1;
    return tokenOffset(t, hm.index);
}

// Une balise stylée peut contenir à la fois une ou plusieurs variantes et
// leur notice (« Angroéz, n. pr. m. »). Renvoie les formes et le suffixe
// grammatical sans modifier le flux ni les indices des jetons.
function compoundHeadToken(text) {
    if (!text.includes(',') || /^\s*\(/.test(text)) return null;
    const parts = text.split(',');
    for (let k = parts.length - 1; k >= 1; k--) {
        const notice = parts.slice(k).join(',').trim();
        const forms = parts.slice(0, k).map(x => x.trim());
        if (!(isNotice(notice) || /^[smf]\.?$/i.test(notice))
            || forms.some(x => !x || isNotice(x) || /[.;:!?()]/.test(x))) continue;
        return { forms, notice };
    }
    return null;
}

function groupTest(content, tokens, bi) {
    // Conserver d'abord l'analyse historique : la gestion des parenthèses
    // multiblocs ne sert qu'en dernier recours, lorsqu'elle échoue.
    const original = groupTestImpl(content, tokens, bi, false);
    return original || groupTestImpl(content, tokens, bi, true);
}

// « mieux X, notice » : la mention accompagne la variante suivante. La
// notice immédiate évite d'absorber « mieux » dans une définition ou un
// article de suffixe dont le texte suit directement la forme.
function isMieuxVariantLead(tokens, i) {
    if (!/^(?:[,;:]\s*)?mieux\s*$/i.test(tokens[i].text)) return false;
    const variant = tokens[i + 1];
    const separator = tokens[i + 2];
    const notice = tokens[i + 3];
    return variant && (variant.type === 'b' || variant.type === 'i')
        && separator && separator.type === 'text' && /^[,\s]*$/.test(separator.text)
        && notice && (notice.type === 'i' || notice.type === 'b') && isNotice(notice.text);
}

// Une lettre seule peut être une notice lorsqu’elle est suivie de la
// ponctuation qui introduit la définition (« raug, <i>s</i> : … »).
function isShortNoticeInContext(tokens, i) {
    const token = tokens[i], next = tokens[i + 1];
    return token && token.type === 'i' && /^[smf]$/i.test(token.text.trim())
        && next && next.type === 'text' && /^\s*[.:]/.test(next.text);
}

function groupTestImpl(content, tokens, bi, allowMultitokenMention) {
    const variants = [];
    // article de suffixe à tiret hors du gras (« -<b>ig</b> ») : la vedette est
    // le tiret + le gras, sans variantes ; le corps court jusqu'à l'article
    // suivant (le métalangage du suffixe peut être long, au-delà de la fenêtre
    // de rattrapage)
    if (suffixHyphenPos(tokens, bi) >= 0) {
        return { variants, noticeIdx: bi + 1, headEnd: bi, headMention: null, leadLost: null };
    }
    const headPara = tokens[bi].paraStart;
    // Fenêtre de rattrapage élargie pour une vedette en début de paragraphe dont
    // le précédent se termine par une phrase close (« … plante épineuse. ¶
    // <b>un</b> … ») : la notice peut être absente et le ¶ suivant très lointain
    // (l’article « un » fait 151 jetons). Ailleurs, la fenêtre reste courte pour
    // ne pas valider des paragraphes de continuation.
    const wide = headPara && /[.!?;»”"']\s*\u0001\s*$/.test(
        content.slice(Math.max(0, tokens[bi].start - 300), tokens[bi].start).replace(/<[^>]+>/g, ''));
    const LIM = wide ? 200 : 8;
    // Frontière forte avant la vedette (¶, ou ponctuation fermante) : les mêmes
    // rattrapages s'appliquent qu'aux vedettes de début de paragraphe — l'ODT
    // place parfois plusieurs articles dans un même paragraphe (« … lacer ;
    // <b>lasen</b>, pl. <b>-nneu</b>, petit lacet… »)
    const headFree = headPara
        || /[,;:.!?…»)]\s*$/.test((tokens[bi - 1] && tokens[bi - 1].text) || '');
    // Extension de la vedette : la conversion découpe parfois la vedette en
    // plusieurs segments — gras séparés d'une simple espace (« abokan » + « kaer »),
    // ou italique collé au gras (« abiet » + « ged er guin », en italique dans
    // l'original). Ces segments appartiennent à la vedette, ce ne sont ni des
    // variantes ni des définitions.
    let headEnd = bi;
    {
        let k = bi + 1;
        let glued = true;   // pas d'espace entre le dernier segment et le suivant
        while (k < tokens.length) {
            const t = tokens[k];
            if (t.type === 'text' && /^(\s|\u0002[^\u0002]*\u0002|\u0006[^\u0006]*\u0006)*$/.test(t.text)) { glued = false; k++; continue; }
            // un tiret collé entre deux segments stylés appartient à une même
            // vedette composée (« <b>podour</b>-<i>argand</i> »). Ne pas
            // absorber un suffixe ou un dérivé élidé qui suit un tiret.
            if (t.type === 'text' && /^[-–—]$/.test(t.text)
                && tokens[k + 1] && (tokens[k + 1].type === 'b' || tokens[k + 1].type === 'i')
                && !isNotice(tokens[k + 1].text)
                && suffixHyphenPos(tokens, k + 1) < 0 && elidedDerivedHyphenPos(tokens, k + 1) < 0) {
                headEnd = k + 1; glued = true; k += 2; continue;
            }
            // point d'exclamation solidaire du mot qu'il suit : « <b>ah</b> ! <i>interj.</i> »
            if (t.type === 'text' && /^\s+!\s*$/.test(t.text)) { headEnd = k; glued = false; k++; continue; }
            if (t.type === 'b' && !t.paraStart) { headEnd = k; glued = true; k++; continue; }
            if (t.type === 'i' && headEnd >= bi
                && (glued || (tokens[k + 1] && tokens[k + 1].type === 'text' && /^\s*,/.test(tokens[k + 1].text)))
                && !/^[,;:.!?()[\]»]/.test(t.text)
                && !compoundHeadToken(t.text)
                && !isNotice(t.text)
                && !/\b(?:adv|adj|v|n|a|m|f|s|pl|prép|part|pron|conj|interj|int|cf|id|fig|suff|subst)\.\s/i.test(t.text)) {
                headEnd = k; glued = true; k++; continue;
            }
            break;
        }
    }
    let parenDepth = 0;
    let mentionStart = -1;
    let mentionToken = -1;
    let mentionEndToken = -1;
    let i = headEnd + 1;
    let scan = 0;
    let coordSep = false;   // un préambule « et plus souvent » précède la forme suivante
    // mentions dialectales traversées : une parenthèse décrit la forme qui la
    // précède (tête ou dernière variante), « à X » précède la forme suivante
    let headTrail = null;
    let pendingLead = null;
    let headMentionPending = false;
    while (i < tokens.length) {
        if (scan > 500) return null;
        const t = tokens[i];
        if (allowMultitokenMention && t.type !== 'text' && parenDepth > 0) {
            scan += t.text.length;
            i++;
            continue;
        }
        if (t.type === 'text') {
            let closedMultitokenMention = false;
            let lastClose = -1;
            if (allowMultitokenMention) {
                for (let ci = 0; ci < t.text.length; ci++) {
                    const ch = t.text[ci];
                    if (ch === '(') {
                        parenDepth++;
                        if (parenDepth === 1 && variants.length) {
                            mentionStart = tokenOffset(t, ci);
                            mentionToken = i;
                        }
                    } else if (ch === ')' && parenDepth > 0) {
                        parenDepth--;
                        if (parenDepth === 0 && mentionStart >= 0) {
                            const end = tokenOffset(t, ci + 1);
                            const mentionHtml = content.slice(mentionStart, end);
                            const mention = headText(mentionHtml).replace(/\s+,/g, ',');
                            if (variants.length) {
                                const v = variants[variants.length - 1];
                                v.mention = mention;
                                if (mentionHtml !== mention) v.mentionHtml = mentionHtml;
                                if (mentionToken !== i) {
                                    // La mention multiblocs est consommée avec la
                                    // variante : le corps reprendra après sa fermeture.
                                    v.lastTokIdx = i;
                                    mentionEndToken = i;
                                    closedMultitokenMention = true;
                                }
                            }
                            mentionStart = -1;
                            mentionToken = -1;
                        }
                        lastClose = ci;
                    }
                }
            } else {
                for (const ch of t.text) {
                    if (ch === '(') parenDepth++;
                    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
                }
            }
            const tr = t.text.trim();
            if (/^(?:\s|\u0002[^\u0002]*\u0002|\u0006[^\u0006]*\u0006)*$/.test(t.text)) { scan += t.text.length; i++; continue; }
            const leadMention = matchLeadMention(tr);
            if (leadMention) {
                pendingLead = leadMention;
                scan += t.text.length;
                i++;
                continue;
            }
            // Une notice en texte simple doit fermer le groupe pour rester au
            // début du corps. On ne retient que les cas structurels confirmés :
            // « id. » seul, « réfl. », ou une notice suivie de deux-points.
            const closure = abbreviationClosure(tr);
            if (closure) {
                return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead,
                    idLead: closure.idOnly, bodyLead: closure.bodyLead };
            }
            const headMentionMatch = !allowMultitokenMention && variants.length === 0 && headEnd === bi
                ? /^[,;]\s*(\([^()]*\))[,;:]?$/.exec(tr) : null;
            if (headMentionMatch && tokens[i + 1] && tokens[i + 1].type !== 'text') {
                headTrail = headMentionMatch[1];
                headMentionPending = true;
                scan += t.text.length;
                i++;
                continue;
            }
            // Notice grammaticale parenthésée juste après la vedette, suivie
            // d'une variante italique (« bizour (m., pl. ieu) lér… »). Les
            // autres parenthèses ne doivent pas fusionner les articles suivants.
            if (variants.length === 0 && headEnd === bi && t.text.includes('(')) {
                let depth = 0, closeToken = -1, closeInToken = -1;
                for (let j = i; j < tokens.length; j++) {
                    if (tokens[j].type === 'text') {
                        for (let k = 0; k < tokens[j].text.length; k++) {
                            const ch = tokens[j].text[k];
                            if (ch === '(') depth++;
                            else if (ch === ')' && depth > 0) {
                                depth--;
                                if (depth === 0) { closeToken = j; closeInToken = k; break; }
                            }
                        }
                    }
                    if (closeToken >= 0 || (j > i && tokens[j].paraStart)) break;
                }
                if (closeToken >= 0 && tokens[closeToken + 1]
                    && tokens[closeToken + 1].type === 'i') {
                    const openPos = tokenOffset(t, t.text.indexOf('('));
                    const closePos = tokenOffset(tokens[closeToken], closeInToken);
                    const inner = content.slice(openPos + 1, closePos);
                    const split = splitAnnotations(inner);
                    if (split && !split.rest && /<[ib]>/.test(inner)) {
                        headTrail = content.slice(openPos, closePos + 1);
                        headMentionPending = true;
                        parenDepth = 0;
                        i = closeToken + 1;
                        scan += t.text.length;
                        continue;
                    }
                }
            }
            // « mieux X, notice » : « mieux » est la mention de la variante,
            // pas le début de la définition de la vedette précédente.
            if (isMieuxVariantLead(tokens, i)) {
                pendingLead = t.text.trim().replace(/^[,;:]\s*/, '');
                scan += t.text.length;
                i++;
                continue;
            }
            const inMultitokenMention = allowMultitokenMention && parenDepth > 0 && mentionStart >= 0;
            const afterClosedMention = allowMultitokenMention && closedMultitokenMention
                && /^[\s,;:]*$/.test(t.text.slice(lastClose + 1));
            if (tr !== '' && !chunkOk(tr) && !inMultitokenMention && !afterClosedMention) {
                // préambule de coordination d'un article de suffixe :
                // « -a, et plus souvent -at », « -a, et quelquefois infinitif » —
                // transparent si une forme stylée (la coordonnée) suit
                if (/^,?\s*(?:(?:et|ou)(?:\s+[\p{L}’']+){1,3}|quelquefois)\s*$/u.test(tr)
                    && !/\b(?:le|la|les|l’|un|une|du|de|des|au|aux|à|en|dans|par|pour|sur|qui|que|dont|son|sa|ses|ce|cette)\b/i.test(tr)
                    && i + 1 < tokens.length && tokens[i + 1].type !== 'text') {
                    coordSep = true;
                    if (!pendingLead) pendingLead = tr.replace(/^[,;]\s*/, '');
                    scan += t.text.length;
                    i++;
                    continue;
                }
                // article issu d'un <h1> : vedette suivie de texte simple
                // (variantes déstylées) puis de la notice, d'une fin de
                // paragraphe ou d'une autre vedette — le groupe est valide
                if (headFree) {
                    if (/\u0001/.test(t.text)) return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
                    for (let k = i + 1; k <= i + LIM && k < tokens.length; k++) {
                        const tk = tokens[k];
                        if (tk.type === 'text') {
                            if (/\u0001/.test(tk.text)) return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
                        } else {
                            if (isNotice(tk.text)) return { variants, noticeIdx: k, headEnd, headMention: headTrail, leadLost: pendingLead };
                            if (tk.paraStart) return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
                        }
                    }
                }
                return null;
            }
            // capture des mentions traversées (chunkOk les a admises)
            if ((!allowMultitokenMention
                || (!inMultitokenMention && !closedMultitokenMention && parenDepth === 0))
                && /^(?:\([^()]*\))+[,;:]?$/.test(tr)) {
                const mention = tr.replace(/[\s,;:]+$/, '');
                if (variants.length) variants[variants.length - 1].mention = mention;
                else headTrail = mention;
            } else if (/^[(,;]?\s*à\s+[\p{L}’']+\.?$/u.test(tr)) {
                pendingLead = tr.replace(/^[,;]\s*/, '');
            }
            scan += t.text.length;
            i++;
            continue;
        }
        // balise — le séparateur est le token texte précédent du flux
        const prevTok = tokens[i - 1];
        const before = prevTok && prevTok.type === 'text' ? prevTok.text : '';
        const compound = t.type === 'i' ? compoundHeadToken(t.text) : null;
        if (compound && (coordSep || chunkOk(before))) {
            let commaBefore = /[,;]\s*$/.test(before);
            if (!commaBefore) {
                let j = i - 1;
                while (j >= 0 && tokens[j].type === 'text' && /^\s*$/.test(tokens[j].text)) j--;
                const separatorTok = tokens[j];
                commaBefore = !!separatorTok && ((separatorTok.type === 'text' && /[,;]\s*$/.test(separatorTok.text))
                    || (separatorTok.type === 'i' && /^[,;]$/.test(separatorTok.text.trim())));
            }
            // Sans virgule après la vedette, la forme fait partie de celle-ci
            // (« andennadur » + « a sklerdér »), pas d’une variante séparée.
            const headGlue = !commaBefore && variants.length === 0 && compound.forms.length === 1;
            if (!headGlue) {
                for (const form of compound.forms) {
                    variants.push({ text: form, italic: true, tokIdx: i,
                        parts: [{ text: form, italic: true, tokIdx: i }] });
                }
            }
            // La notice fait partie du même jeton que les formes : elle sera
            // réinjectée dans le corps avant splitAnnotations, sans déplacer
            // les indices de jetons du reste du document.
            const nextText = tokens[i + 1] && tokens[i + 1].type === 'text' ? tokens[i + 1].text : '';
            return { variants, noticeIdx: i, headEnd, headMention: headTrail,
                leadLost: pendingLead, headGlueForms: headGlue ? compound.forms : undefined,
                compoundNotice: {
                    text: compound.notice,
                    dot: !/\.$/.test(compound.notice) && /^\s*\.\s/.test(nextText)
                } };
        }
        if (isNotice(t.text) || isShortNoticeInContext(tokens, i)) {
            if (parenDepth > 0) { scan += t.text.length; i++; continue; }
            if (coordSep || chunkOk(before) || mentionEndToken === i - 1) return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
            return null;
        }
        if (parenDepth > 0) { scan += t.text.length; i++; continue; }
        // un token en gras/italique en début de paragraphe ouvre un nouvel article :
        // il ne peut jamais être une variante du groupe courant. Pour une
        // vedette elle-même en début de paragraphe (article <h1> sans notice,
        // ex. « amerh, v. armerh. »), le groupe se clôt ici : les « variantes »
        // accumulées étaient en fait de la définition, on les rend au corps
        // en gardant la fin de groupe juste après la vedette
        if (t.paraStart && !coordSep) {
            if (headFree) return { variants: [], noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
            return null;
        }
        if (isInflected(tokens, i)) {
            // forme fléchée (« pl. <b>eu</b> ») — mais pour une vedette en début
            // de paragraphe (classe <h1> de l'ancienne lignée), la suite reste
            // la définition de l'article : même rattrapage qu'à l'échec de lecture
            let inflectedContinuation = false;
            if (headFree) {
                if (/\u0001/.test((tokens[i - 1] && tokens[i - 1].text) || '')) return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
                for (let k = i + 1; k <= i + LIM && k < tokens.length; k++) {
                    const tk = tokens[k];
                    if (tk.type === 'text') {
                        if (abbreviationClosure(tk.text)) inflectedContinuation = true;
                        if (/\u0001/.test(tk.text)) {
                            if (!inflectedContinuation) return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
                            break;
                        }
                    } else {
                        if (isNotice(tk.text)) return { variants, noticeIdx: k, headEnd, headMention: headTrail, leadLost: pendingLead };
                        if (tk.paraStart) {
                            if (!inflectedContinuation) return { variants, noticeIdx: i, headEnd, headMention: headTrail, leadLost: pendingLead };
                            break;
                        }
                    }
                }
            }
            if (!inflectedContinuation) return null;
        }
        if (coordSep || chunkOk(before) || headMentionPending || (pendingLead && /^mieux$/i.test(pendingLead))) {
            headMentionPending = false;
            // une virgule stylée isolée (comme dans les <h1>) n'est pas une variante
            const cand = t.text.replace(/[^\S\u00a0]+/g, ' ').trim();
            // fragments d'étiquettes coupées par le style (« 3 » + « e » = 3e,
            // « 1 » + « re » = 1re) : jamais des variantes
            if (/^[\p{L}0-9’'-]/u.test(cand) && /[\p{L}0-9]/u.test(cand)
                && !/^(?:\d+|\d*\s*r?e|ers?|es?|èmes?)$/i.test(cand)) {
                // segments d'une même forme séparés par une simple espace
                // (« hum hoal-gonportein » en deux gras) : une seule variante,
                // dont chaque segment garde son style ; une conjonction seule
                // (« ou », « et ») entre deux formes ouvre une nouvelle
                // variante, mais la conjonction est conservée (champ sep) et
                // rendue à la place de la virgule ; tout autre séparateur
                // (virgule, frontière de paragraphe) ou une mention « à X »
                // en attente ouvre une nouvelle forme sans conjonction
                const sepM = /^\s*[,;]?\s*((?:et|ou)(?:\s+bien)?|et\/ou)\s*$/i.exec(before);
                const sameForm = variants.length && !coordSep && !pendingLead
                    && /^\s*$/.test(before);
                if (sameForm) {
                    const pv = variants[variants.length - 1];
                    pv.parts = pv.parts || [{ text: pv.text, italic: pv.italic, tokIdx: pv.tokIdx }];
                    pv.parts.push({ text: cand, italic: t.type === 'i', tokIdx: i });
                    const joiner = /\s/.test(before) ? ' ' : '';
                    pv.joiner = joiner;
                    pv.text = (pv.leadingHyphen || '') + pv.parts.map(p => p.text).join(joiner);
                    pv.lastTokIdx = i;
                    groupTest.mergedParts = (groupTest.mergedParts || 0) + 1;
                } else {
                    const v = { text: cand, italic: t.type === 'i', tokIdx: i,
                        parts: [{ text: cand, italic: t.type === 'i', tokIdx: i }] };
                    // Une parenthèse suivie seulement d'espaces ne prend pas de
                    // virgule inventée avant la variante (« bizour (…) lér »).
                    const parenTail = before.lastIndexOf(')');
                    if (parenTail >= 0 && /^\s*$/.test(before.slice(parenTail + 1))) {
                        v.noSep = before.slice(parenTail + 1);
                    }
                    // Dans une tête en début de paragraphe, une forme fléchie
                    // peut être traversée pour atteindre sa notice. Conserver
                    // alors son marqueur (« pl. ed », « part. lausket ») au
                    // lieu de le faire disparaître avec la tranche de texte.
                    const inflectedMarker = !coordSep && !pendingLead && isInflected(tokens, i)
                        ? /(?:^|[,;])\s*((?:[\p{L}]+\.\s*)+)$/iu.exec(before) : null;
                    if (inflectedMarker) {
                        const marker = inflectedMarker[1].trim();
                        const markerWords = marker.split(/\s+/);
                        if (markerWords.every(w => ABBR.has(w.toLowerCase()))
                            && !markerWords.some(w => w.toLowerCase() === 'id.')) v.mention = marker;
                    }
                    const leadingHyphen = /^[\s,;]*([-–—])\s*$/.exec(before);
                    // Le tiret est souvent hors du gras dans la source. Il
                    // reste dans text pour la recherche, mais renderVariant
                    // le place hors des balises de style.
                    if (leadingHyphen && !sepM && !pendingLead) {
                        v.leadingHyphen = leadingHyphen[1];
                        v.text = leadingHyphen[1] + v.text;
                    }
                    if (sepM && !coordSep && !pendingLead) v.sep = sepM[1];
                    if (pendingLead) v.mention = pendingLead;
                    // Un tiret terminal collé à la forme mais hors de son
                    // balisage (« <b>goè</b>-, ») fait partie de la variante.
                    // Le consommer ici évite un corps commençant par « -, ».
                    const nextText = tokens[i + 1] && tokens[i + 1].type === 'text'
                        ? tokens[i + 1].text : '';
                    const trailingHyphen = /^([-–—])(?=\s*[,;])/.exec(nextText);
                    if (trailingHyphen && !v.sep && !v.mention) {
                        v.text += trailingHyphen[1];
                        v.trailingHyphen = trailingHyphen[1];
                        v.lastTokIdx = i + 1;
                    }
                    variants.push(v);
                    pendingLead = null;
                }
            }
            coordSep = false;
            scan += t.text.length;
            i++;
            continue;
        }
        return null;
    }
    return null;
}

// « <i>v. a. </i>et <i>n. </i> » : absorber les segments de notice en plusieurs balises
function extendNotice(tokens, noticeIdx) {
    let end = noticeIdx;
    let j = noticeIdx + 1;
    while (j + 1 < tokens.length) {
        const a = tokens[j], b = tokens[j + 1];
        if (a.type === 'text' && /^(et|ou)$/i.test(a.text.trim()) && b.type === 'i' && isNotice(b.text)) {
            end = j + 1;
            j += 2;
        } else if (a.type === 'text' && /^\s*\.\s*$/.test(a.text) && end === j - 1) {
            // étiquette coupée par le style : « <i>int</i>. qui… » — le point isolé appartient à la notice
            end = j;
            j++;
        } else break;
    }
    return end;
}

// ------------------------------------------------------------------ formes de la ligne de vedette

// Les annotations reprennent parfois des formes bretonnes sans les baliser
// comme les formes fléchies (« part. anbréet », « b. van. raouein »). On les
// enveloppe dans span.form pour conserver la couleur brun et les rendre
// recherchables comme des mots de la ligne de vedette.
function headText(html) {
    return String(html || '')
        .replace(/\u0002[^\u0002]*\u0002|\u0006[^\u0006]*\u0006|\u0007\d+\u0007/g, ' ')
        .replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
        .replace(/[^\S\u00a0]+/g, ' ').trim();
}

function isHeadFormText(value, explicitForm = false) {
    const text = headText(value).replace(/^[\s,;:]+|[\s,;:]+$/g, '');
    if (!text || text.length <= 1 || isNotice(text)) return false;
    if (/^(?:ed|eu|ieu|on|ion|iou|ez)$/i.test(text)) return false;
    // Les étiquettes de temps sont françaises même après « part. ».
    if (/^(?:passé|present|présent|future|futur|conditionnel|imparfait|participe|participe passé|participe présent|gérondif|supin)$/i.test(text)) return false;
    // Dans une mention dialectale, « et »/« mais » sont des conjonctions ;
    // après « part. », en revanche, « et » peut être une forme bretonne.
    if (!explicitForm && /^(?:mais|et|ou|de|des|du|le|la|les|un|une|loth|lotb)$/i.test(text)) return false;
    return true;
}

function tagWrap(tag, text) {
    return text ? '<' + tag + '>' + text + '</' + tag + '>' : '';
}

function markParticipleSegments(html) {
    return html.replace(/<([ib])>([^<]*)<\/\1>/g, (whole, tag, inner) => {
        const marker = /(part|p)\.\s+([\p{L}’'-]+)(?=\s*[,;]|\s|$)/iu.exec(inner);
        if (!marker || !isHeadFormText(marker[2], true)) return whole;
        const formStart = marker.index + marker[0].length - marker[2].length;
        const before = inner.slice(0, formStart);
        const after = inner.slice(formStart + marker[2].length);
        return tagWrap(tag, before) + '<span class="form">' + tagWrap(tag, marker[2]) + '</span>'
            + tagWrap(tag, after);
    });
}

function isDialectAnnotation(html) {
    return /(?:\bb\.?\s*(?:van|vann?|v)\.?|\bbas[- ]van)/i.test(headText(html));
}

function markDialectSegments(html) {
    return html.replace(/<([ib])>([\s\S]*?)<\/\1>/g, whole => {
        return isHeadFormText(whole) ? '<span class="form">' + whole + '</span>' : whole;
    });
}

function markAllomorphSegments(html) {
    if (!/(?:\bdev\.|\bdevant\b)/i.test(headText(html))) return html;
    return html.replace(/<([ib])>([^<]*)<\/\1>/g, whole => {
        const text = headText(whole);
        if (!/^[\p{L}’'-]+$/u.test(text) || !isHeadFormText(whole)) return whole;
        return '<span class="form">' + whole + '</span>';
    });
}

function normalizeHeadHtml(html) {
    // Protéger les formes déjà balisées : une annotation peut contenir des
    // spans imbriqués, et le balisage nouveau ne doit pas les modifier.
    const forms = [];
    let out = String(html || '').replace(/<span class="form">[\s\S]*?<\/span>/g, whole => {
        forms.push(whole);
        return '\u0007' + (forms.length - 1) + '\u0007';
    });
    out = out.replace(/<span class="anno">([\s\S]*?)<\/span>/g, (whole, inner) => {
        let marked = markParticipleSegments(inner);
        if (isDialectAnnotation(marked)) marked = markDialectSegments(marked);
        else marked = markAllomorphSegments(marked);
        return '<span class="anno">' + marked + '</span>';
    });
    out = out.replace(/<span class="mention">([\s\S]*?)<\/span>/g, (whole, inner) => {
        const marked = isDialectAnnotation(inner) ? markDialectSegments(inner) : inner;
        return '<span class="mention">' + marked + '</span>';
    });
    return out.replace(/\u0007(\d+)\u0007/g, (whole, index) => forms[Number(index)]);
}

function isHeadFormIndexText(value) {
    const text = headText(value).toLowerCase().replace(/^[\s,;:]+|[\s,;:]+$/g, '');
    // Les suffixes et terminaisons ne sont pas des mots de titre autonomes.
    if (!text || /^[-–—]/.test(text) || /^(?:ed|eu|ieu|on|ion|iou|ez|eit|et)$/i.test(text)) return false;
    // Les exemples après « : » et les abréviations pronominales ne sont pas
    // des formes de vedette ; les expressions dialectales « en … » le sont.
    if (/\./.test(text) || (/\s/.test(text) && !/^en\s+\p{L}/u.test(text))) return false;
    return isHeadFormText(text, true);
}

function collectHeadForms(html) {
    const forms = [], seen = new Set();
    for (const match of String(html || '').matchAll(/<span class="form">[\s\S]*?<\/span>/g)) {
        const before = headText(html.slice(0, match.index));
        const dialects = [...before.matchAll(/(?:\bb\.?\s*(?:van|vann?|v)\.?|\bbas[- ]van)/giu)];
        const lastDialect = dialects[dialects.length - 1];
        const markers = [...before.matchAll(/(?:^|[^\p{L}])(pl|plur|sg|f|m)\./giu)];
        const lastMarker = markers[markers.length - 1];
        // Un pluriel antérieur ne masque pas une variante dialectale qui le
        // suit (« f. pl. … (b. vann. zéiaou) »), mais un pluriel ultérieur
        // reste une termination (« … (b. v. …), pl. treu »).
        if (lastMarker && (!lastDialect || lastMarker.index > lastDialect.index)) continue;
        const text = headText(match[0]).toLowerCase().replace(/^[\s,;:]+|[\s,;:]+$/g, '');
        if (isHeadFormIndexText(text) && !seen.has(text)) {
            seen.add(text);
            forms.push(text);
        }
    }
    return forms;
}

// Une balise italique peut contenir à la fois une variante et sa notice
// (« amhéliein ur vuoh, v. a. »). On rétablit la variante dans la ligne de
// vedette, sans déplacer les notices ni les formes de participe qui la suivent.
function restoreMixedHeadVariants(articles) {
    for (const article of articles) {
        const forms = [];
        const restore = value => String(value || '').replace(/\u0007(\d+)\u0007/g,
            (whole, index) => forms[Number(index)] || whole);
        let head = String(article.headHtml || '').replace(/<span class="form">[\s\S]*?<\/span>/g, whole => {
            forms.push(whole);
            return '\u0007' + (forms.length - 1) + '\u0007';
        });
        const moved = [];
        head = head.replace(/<span class="anno">([\s\S]*?)<\/span>/g, (whole, inner) => {
            const match = inner.match(/^(\s*<([ib])>)([^<]+?),\s*([^<]*?)<\/\2>([\s\S]*)$/);
            if (!match) return whole;
            const variant = match[3].trim();
            const notice = match[4];
            if (!variant || /^(?:part|p)\./i.test(variant) || /^[(]/.test(variant)
                || !isHeadFormText(variant, true) || !isNotice(notice)) return whole;
            const tag = match[2];
            const leading = match[1].match(/^\s*/)[0];
            const variantHtml = leading + tagWrap(tag, match[3]);
            const annotationInner = tagWrap(tag, notice) + match[5];
            moved.push({
                text: variant,
                italic: tag === 'i',
                originalInner: restore(inner),
                annotationInner: restore(annotationInner)
            });
            return variantHtml + '<span class="sep">, </span><span class="anno">'
                + annotationInner + '</span>';
        });
        article.headHtml = restore(head);
        if (!moved.length) continue;

        article.variants = article.variants || [];
        let plain = article.annotationsPlain || '';
        for (const item of moved) {
            if (!article.variants.some(v => v.text === item.text)) {
                article.variants.push({ text: item.text, italic: item.italic });
            }
            const variantPlain = headText(item.text).toLowerCase();
            const at = plain.indexOf(variantPlain);
            if (at === 0) plain = plain.slice(variantPlain.length).replace(/^[\s,]+/, '');
            else if (at > 0) {
                plain = (plain.slice(0, at) + plain.slice(at + variantPlain.length))
                    .replace(/\s+([,;.])/g, '$1').replace(/,\s*,/g, ',');
            }
            if (article.annotationsHtml) {
                article.annotationsHtml = article.annotationsHtml.split(item.originalInner).join(item.annotationInner);
            }
        }
        if (!article.annotationsHtml && moved.length === 1) article.annotationsHtml = moved[0].annotationInner;
        article.annotationsPlain = plain.replace(/\s+/g, ' ').replace(/\s+([,;.])/g, '$1').trim().toLowerCase() || undefined;
    }
    return articles;
}

function prepareHeadForms(articles) {
    restoreMixedHeadVariants(articles);
    for (const article of articles) {
        article.headHtml = normalizeHeadHtml(article.headHtml || '');
        const forms = collectHeadForms(article.headHtml + ' ' + (article.vedetteMention || ''));
        if (forms.length) article.headForms = forms;
        else delete article.headForms;
    }
    return articles;
}

// ------------------------------------------------------------------ pipeline

function extract(content) {
    // Défaut de graisse de la source : le tiret est en gras, mais sa
    // terminaison reste en texte simple (« ;<b> -</b>ein »). On rejoue la
    // terminaison dans le gras pour former le dérivé élidé (« ;<b>-ein</b> »),
    // au lieu de créer un article parasite dont la vedette est « - ».
    content = content.replace(/<b>\s*([-–—])\s*<\/b>([\p{L}’']+)/gu, '<b>$1$2</b>');
    const tokens = tokenize(content);
    const boldIdxs = [];
    tokens.forEach((t, i) => { if (t.type === 'b') boldIdxs.push(i); });

    // régions de parenthèses : une position est « inClosed » si elle est dans
    // la région d'une parenthèse bien formée (refermée avant la fin du
    // paragraphe). Les coquilles — parenthèses jamais refermées, ex.
    // « (divergondiz, d'indépendance outrée (l'A.) » — n'y comptent pas : le
    // texte placé sous elles reste du texte ordinaire, frontières comprises.
    // En revanche « (prononcez <b>-oñ</b>, comme toute finale en <b>on</b>) »
    // est une région bien formée : aucune frontière n'y ouvre d'article.
    const inClosed = new Uint8Array(content.length + 1);
    {
        const match = new Int32Array(content.length).fill(-1);
        const st = [];
        for (let i = 0; i < content.length; i++) {
            const ch = content[i];
            if (ch === '\u0001') { st.length = 0; continue; }
            if (ch === '(') st.push(i);
            else if (ch === ')' && st.length) match[st.pop()] = i;
        }
        const st2 = [];
        for (let i = 0; i < content.length; i++) {
            const ch = content[i];
            if (ch === '\u0001') { st2.length = 0; continue; }
            inClosed[i] = st2.length ? st2[st2.length - 1] : 0;
            if (ch === '(') st2.push(match[i] === -1 ? 0 : 1);
            else if (ch === ')' && st2.length) st2.pop();
        }
    }

    const starts = [];
    const consumed = new Set();
    let partChain = false;   // énumération de participes « part. X et Y »
    let prevBoldEnd = 0;

    for (const bi of boldIdxs) {
        if (consumed.has(bi)) continue;
        const tok = tokens[bi];
        const prevEnd = prevBoldEnd;
        prevBoldEnd = tok.end;

        // article entièrement (ou partiellement) en italique : <i><b>abiet </b>ged er guin</i>, part. ...
        const prev = tokens[bi - 1];
        const prevRaw = prev && (prev.rawText || prev.text);
        if (prev && prev.type === 'text' && /<i>\s*$/.test(prevRaw)) {
            const italicClose = content.indexOf('</i>', tok.end);
            if (italicClose !== -1) {
                const li = prevRaw.lastIndexOf('<i>');
                const open = prev.end - (prevRaw.length - li);
                const vedette = content.slice(tok.start, italicClose)
                    .replace(/<\/?b>/g, '').replace(/[^\S\u00a0]+/g, ' ').trim();
                if (vedette) {
                    starts.push({ pos: open, special: true, vedette, italicEnd: italicClose + 4 });
                    consumed.add(bi);
                    continue;
                }
            }
        }

        // Une vedette ne s'ouvre jamais au milieu d'une notice en cours :
        // « part. <b>-oeit</b> » (participe de diskoein) ni « adj. et <b>-lleg</b> »
        // (élément coordonné de bousellek) ne peuvent pas ouvrir un article. En
        // revanche « … bâilleur ; et <b>bahailh</b> » ouvre bien un article : le
        // « ; » referme l'article précédent.
        const beforeRaw = (tokens[bi - 1] ? tokens[bi - 1].text : '').replace(/\u0001/g, ' ');
        // « part. » ou « p. » = marqueur de participe ; mais pas le « part. »
        // français de « d'autre part. », « d'une part. », « de part en part. ».
        // La marque peut être suivi de balises de style et d'une virgule avant
        // la forme en gras (« part. </i><b>eit</b> », « part.</i>, <b>eit</b> »,
        // « p. <b>eit</b> ») : le participe est une forme fléchie de l'entrée en
        // cours, qui garde sa définition — il ne doit pas ouvrir d'article.
        const beforePart = content.slice(Math.max(0, tok.start - 80), tok.start)
            .replace(/<\/?i>/g, '')
            .replace(/[\s,]+$/g, '');
        const skipPart = /(^|[\s>])(?:part|p)\.$/i.test(beforePart)
            && !/d[’'](?:autre|une) part\.$/i.test(beforePart)
            && !/de part en part\.$/i.test(beforePart);
        // énumération de participes coordonnés (« part. <b>eit</b> et
        // <b>et</b> ») : les formes suivantes ne ouvrent pas d'article non
        // plus ; la chaîne s'arrête à toute frontière de phrase ou de
        // paragraphe
        if (skipPart) {
            partChain = true;
        } else if (partChain) {
            const between = content.slice(prevEnd, tok.start).replace(/<[^>]+>/g, '');
            if (/[;.!?\u0001]/.test(between) || !/^[\s,]*(et|ou)?[\s,]*$/i.test(between)) {
                partChain = false;
            }
        }
        // Notice italique « part. » seule avant le gras (« derhel, <i>part.</i>
        // <b>dalhet</b>, <i>v. a.</i> tenir… ») : le gras est le verbe de
        // référence du participe, sa notice et sa définition appartiennent à
        // l'article du participe — il ne doit pas ouvrir d'article. On ne le
        // retire que si une notice verbale le suit (« v. a. », « v. n. »…) ;
        // les formes à gloss propre (« part. <b>alianset</b>, allié… ») gardent
        // leur article.
        let prevIdx = bi - 1;
        while (prevIdx >= 0 && tokens[prevIdx].type === 'text' && /^\s+$/.test(tokens[prevIdx].text)) prevIdx--;
        const prevTok = prevIdx >= 0 ? tokens[prevIdx] : null;
        const italicPart = prevTok && prevTok.type === 'i' && prevTok.text.trim() === 'part.';
        let followsVerbalNotice = false;
        if (italicPart) {
            for (let k = bi + 1; k <= bi + 4 && k < tokens.length; k++) {
                const nt = tokens[k];
                if (nt.type === 'text') {
                    if (/^[\s,;:.]+$/.test(nt.text)) continue;   // espaces, virgule de liste
                    break;                                       // vrai texte : pas de notice juste après
                }
                if (nt.type === 'i' && isNotice(nt.text)) {
                    followsVerbalNotice = /^v\./i.test(nt.text.trim());
                }
                break;
            }
        }
        const skipPartRef = skipPart || (italicPart && followsVerbalNotice);
        // parcours arrière : on saute la vedette si on est encore dans la notice du
        // groupe courant (notice stylée, ou « (et jibé) » entre parenthèses). Sont
        // transparents : les têtes et formes fléchies, les coordinations « et/ou »,
        // les citations entre parenthèses (« (F. V. 17) »), les nombres (« 17) »).
        // Sont des frontières (l'article s'ouvre) : ¶, « ; », « . », « ! », « ? »,
        // « , », et « id. » (« … f. id. ¶ <b>keul</b> » ouvre un article).
        let midNotice = false;
        let depth = 0;
        let inDef = false;   // coordination « , et/ou <b>X</b> » dans une définition en cours
        let styledAdj = true;   // le token stylé est-il « immédiatement » avant (espaces isolées admises) ?
        for (let j = bi - 1; j >= 0; j--) {
            const t = tokens[j];
            if (t.type === 'text' && /^\s+$/.test(t.text)) continue;   // espace isolée : transparente
            if (t.type !== 'text') {
                // token stylé immédiatement avant la vedette : la source y isole
                // parfois la frontière (« <i>, </i><b>askornet</b> », « <i>; en</i>
                // <b>ankoéhenek</b> », « <i>v. a. </i><b>diskourrein</b> »). On y
                // applique la même frontière que pour le texte simple.
                if (styledAdj && t.text.trim().length <= 6
                    && (/[;.:!?,]\s|[,;:!?]\s*$/.test(t.text) || /[.,;:!?]$/.test(t.text.trim()))
                    && !/^[-–—]+$/.test(tok.text.trim())) break;
                styledAdj = false;
                if (depth > 0) continue;
                if (isNotice(t.text)) { midNotice = true; break; }
                continue;
            }
            styledAdj = false;
            // abréviations grammaticales seules (« p. » dans « v. a. p.
            // <b>lausket</b> », le participe) : fragments de la notice, jamais
            // des fins de phrase — transparentes pour le parcours arrière ;
            // « id. » reste une frontière (voir plus bas)
            if (t.text.trim().toLowerCase() !== 'id.' && allAbbr(t.text)) continue;
            // parcours arrière caractère par caractère (indices absolus, pour
            // inClosed) : les frontières (¶, ; . , ! ?) ne referment l'article
            // que hors des régions de parenthèses bien formées —
            // « (prononcez <b>-oñ</b>, … <b>on</b>) » n'ouvre pas d'article sur
            // « on », mais une coquille (« (divergondiz… (l'A.) ; ») ne protège
            // pas ses frontières ; l'ancre de note \u0002N\u0002 est transparente
            let opened = false;
            for (let k = t.text.length - 1; k >= 0; k--) {
                const ch = t.text[k];
                const abs = tokenOffset(t, k);
                if (ch === '\u0001') { if (inDef) continue; opened = true; break; }   // ¶ : l'article s'ouvre
                if (ch === '\u0002' || ch === '\u0006') {   // ancre de note ou masqué : transparent
                    // k > 0 requis : lastIndexOf avec fromIndex négatif est
                    // borné à 0 et se retournerait lui-même (boucle infinie)
                    const open = k > 0 ? t.text.lastIndexOf(ch, k - 1) : -1;
                    k = open >= 0 ? open + 1 : 0;   // le for décrémentera
                    continue;
                }
                if (ch === ')') { depth++; continue; }
                if (ch === '(') {
                    if (depth > 0) { depth--; continue; }   // « (et jibé) » : fermeture devant nous
                    // parenthèse jamais refermée (coquille de la source, ex.
                    // « (Bul 1. », « (on lui a fait… ») : la vedette n'est
                    // absorbée que si rien ne referme la notice entre la
                    // parenthèse et elle (frontière forte, guillemet clos).
                    // « (bas van. <b>fritat</b> » reste absorbé.
                    const rest = t.text.slice(k + 1).replace(/\u0002[^\u0002]*\u0002/g, '').replace(/\u0006[^\u0006]*\u0006/g, '');
                    if (/»\s*[;.:!?]?\s*$/.test(rest.trim())
                        || /(^|[\s»”"'])([\p{L}’]{4,}|\d{2,})\s*[;.:!?]\s/u.test(rest)) {
                        opened = true; break;
                    }
                    midNotice = true; break;
                }
                if (depth === 0 && !inClosed[abs]
                    && /[;.:!?,]/.test(ch)
                    && (k === t.text.length - 1 || /\s/.test(t.text[k + 1]))) {
                    if (ch === ',' && !inDef) {
                        // « … , et <b>X</b> » / « … , ou <b>X</b> » : coordination
                        // à l'intérieur d'une définition, PAS une coordination de
                        // vedettes (« affront, m. pl. eu, et afrontaj »). On ne la
                        // retient que si la virgule suit un exemple stylé en
                        // plusieurs mots (« humbl mat, et humblemant »)
                        const rest = t.text.slice(k + 1).replace(/\u0002[^\u0002]*\u0002/g, '')
                            .replace(/\u0006[^\u0006]*\u0006/g, '').trim();
                        if (/^(et|ou|et\/ou)$/i.test(rest)) {
                            let q = j - 1;
                            while (q >= 0 && tokens[q].type === 'text'
                                && (/^\s+$/.test(tokens[q].text) || allAbbr(tokens[q].text))) q--;
                            const pt = tokens[q];
                            if (pt && pt.type !== 'text' && !isNotice(pt.text)
                                && pt.text.trim().split(/\s+/).length >= 2) {
                                inDef = true; continue;
                            }
                        }
                    }
                    if (inDef) continue;   // dans une définition : les frontières ne coupent pas
                    opened = true; break;
                }
            }
            if (opened) break;
            if (midNotice) break;
            // mots pleins hors des régions bien formées = notice en cours ; le
            // texte placé dans une parenthèse bien formée (inClosed > 0) ne
            // compte pas, celui sous une coquille si
            let tx0 = '';
            for (let k = 0; k < t.text.length; k++) {
                if (!inClosed[tokenOffset(t, k)]) tx0 += t.text[k];
            }
            tx0 = tx0.replace(/\u0002[^\u0002]*\u0002/g, '').replace(/\u0006[^\u0006]*\u0006/g, '').replace(/\u0001/g, ' ');
            if (/\bid\./i.test(tx0)) break;
            const words = tx0.trim().split(/\s+/).filter(Boolean);
            const meaningful = words.filter(w => /[^\s(),;:«»…'’–—.*!?0-9-]/.test(w) && !/^(et|ou|et\/ou)$/i.test(w));
            if (meaningful.length) { midNotice = true; break; }
        }
        // une forme en gras suivie d'une mention entre parenthèses refermée
        // par un point (« <b>ed</b> (Gr.). ciron », « <b>fortifier</b> (une
        // ville). ») appartient à l'entrée en cours : elle ne peut pas ouvrir
        // d'article. Une vedette suivie d'une citation est elle suivie d'une
        // virgule ou d'une notice (« <b>buoh</b> (1 syll.), <b>buh</b> »).
        const nextTok = tokens[bi + 1];
        const followedByCite = nextTok && nextTok.type === 'text'
            && /^\s*\([^()]*\)\s*\./.test(nextTok.text);
        // « id. et X, Y, … » (« … uni ; id. et kanpennein, v. a. … ») : les
        // formes en toutes lettres qui suivent un renvoi « id. et » appartiennent
        // à l'entrée en cours et n'ouvrent pas d'article. La chaîne s'arrête à
        // toute frontière de phrase ou de paragraphe. Les dérivés à tiret
        // (« id. et -ein ») sont exclus : mergeSuffixEntries les fusionne en
        // leur donnant leur alias.
        const idForm = !/^[-–—]/.test(tok.text.trim())
            && /id\.\s*et\s*(?:<[^>]+>|[^.;;:!?\u0001])*$/i.test(
                content.slice(Math.max(0, tok.start - 300), tok.start));
        if (skipPartRef || midNotice || followedByCite || idForm || partChain) {
            extract.midNoticeSkips = extract.midNoticeSkips || [];
            extract.midNoticeSkips.push(tok.text.trim() + '  «…' + beforeRaw.replace(/<[^>]+>/g, '').slice(-40) + '»');
            continue;
        }

        if (isInflected(tokens, bi)) continue;
        const g = groupTest(content, tokens, bi);
        if (!g) continue;
        // vedette composée dont le premier mot est en italique (« ki
        // Spagnolig », le gras ne couvrant que le second mot) : l'italique,
        // s'il est un simple mot non-notice non fléchi, séparé du gras par
        // une espace seule, appartient à la vedette
        let preHead = -1;
        {
            // La balise italique peut contenir elle-même l'espace finale
            // (« <i>hum </i><b>aroaregein</b> »), sans jeton d'espace distinct.
            const attached = tokens[bi - 1];
            const attachedWord = attached && attached.type === 'i' ? attached.text.trim() : '';
            const attachedKey = attachedWord.replace(/\.$/, '');
            if (attached && attached.type === 'i' && attachedKey.toLowerCase() === 'hum'
                && /[ \u00a0]$/.test(attached.text)
                && /^[\p{L}’'-]+$/u.test(attachedWord) && !isNotice(attached.text)
                && !(ABBR.has(attachedKey.toLowerCase() + '.') && attachedKey.toLowerCase() !== 'hum')
                && !isInflected(tokens, bi - 1)) {
                preHead = bi - 1;
                consumed.add(preHead);
            } else {
                const it = tokens[bi - 2], sp = tokens[bi - 1];
                // « hum » n'est pas une abréviation mais le pronom réfléchi
                // vannetais : il fait partie de l'expression (« hum ansoéhein »)
                const itw = it && it.type === 'i' ? it.text.trim().replace(/\.$/, '') : '';
                if (it && it.type === 'i' && sp && sp.type === 'text'
                    && /^[ \u00a0]+$/.test(sp.text) && !/\u0001/.test(sp.text)
                    && /^[\p{L}’'-]+$/u.test(it.text.trim()) && !isNotice(it.text)
                    && !(ABBR.has(itw.toLowerCase() + '.') && itw.toLowerCase() !== 'hum')
                    && !isInflected(tokens, bi - 2)) {
                    preHead = bi - 2;
                    consumed.add(preHead);
                }
            }
        }
        const shPos = suffixHyphenPos(tokens, bi);
        // dérivé élidé à tiret hors du gras dans une énumération (« ; -<b>en</b> ») :
        // le tiret appartient à la vedette (« -en »), le corps précédent s'arrête avant
        const elPos = shPos >= 0 ? -1 : elidedDerivedHyphenPos(tokens, bi);
        const noticeIdx = extendNotice(tokens, g.noticeIdx);
        starts.push({
            pos: shPos >= 0 ? shPos : (elPos >= 0 ? elPos : (preHead >= 0 ? tokens[preHead].start : tok.start)),
            suffixHyphen: shPos >= 0 ? tokens[bi - 1].text.match(/[-–—]/)[0]
                : (elPos >= 0 ? tokens[bi - 1].text.match(/[-–—]/)[0] : ''),
            boldTok: bi,
            preHead,
            headEnd: g.headEnd,
            noticeIdx,
            headMention: g.headMention,
            leadLost: g.leadLost,
            idLead: g.idLead,
            bodyLead: g.bodyLead,
            headGlueForms: g.headGlueForms,
            compoundNotice: g.compoundNotice,
            variants: g.variants.map(function (v) {
                const o = { text: v.text, italic: v.italic, tokIdx: v.tokIdx };
                if (v.lastTokIdx) o.lastTokIdx = v.lastTokIdx;
                if (v.trailingHyphen) o.trailingHyphen = v.trailingHyphen;
                if (v.leadingHyphen) o.leadingHyphen = v.leadingHyphen;
                if (v.parts) o.parts = v.parts.map(p => ({ text: p.text, italic: p.italic }));
                if (v.sep) o.sep = v.sep;
                if (v.noSep !== undefined) o.noSep = v.noSep;
                if (v.joiner !== undefined) o.joiner = v.joiner;
                if (v.mention) o.mention = v.mention;
                if (v.mentionHtml) o.mentionHtml = v.mentionHtml;
                return o;
            })
        });
        // une notice en gras (« <b>m.</b> ») appartient au groupe qui vient
        // d’être ouvert ; elle ne doit pas rouvrir un article parasite
        for (let k = g.noticeIdx; k <= noticeIdx; k++) {
            if (tokens[k].type === 'b' && isNotice(tokens[k].text)) consumed.add(k);
        }
        for (const v of g.variants) for (const p of v.parts) if (!p.italic) consumed.add(p.tokIdx);
        // les segments de la vedette étendue ne peuvent pas rouvrir un article
        for (let k = bi; k <= (g.headEnd || bi); k++) {
            if (tokens[k].type === 'b') consumed.add(k);
        }
    }

    starts.sort((a, b) => a.pos - b.pos);

    // positions des frontières de paragraphe (sentinelles \u0001 posées par
    // clean_002) : chaque article est rattaché au numéro de son paragraphe,
    // pour fondre les renvois « id. »/« etc. » dans la racine de la série
    const paraBreaks = [];
    for (let k = 0; k < content.length; k++) if (content[k] === '\u0001') paraBreaks.push(k);

    const articles = [];
    let paraIdx = 0;
    for (let i = 0; i < starts.length; i++) {
        const s = starts[i];
        while (paraIdx < paraBreaks.length && paraBreaks[paraIdx] < s.pos) paraIdx++;
        const end = i + 1 < starts.length ? starts[i + 1].pos : content.length;
        if (s.special) {
            let body = content.slice(s.italicEnd, end).replace(/\u0001/g, ' ').replace(/[^\S\u00a0]+/g, ' ').trim();
            body = body.replace(/^[\s,;:]+/, '');
            if (!body) continue;
            articles.push({
                vedette: s.vedette,
                vedetteItalic: true,
                variants: [],
                body,
                para: paraIdx
            });
            continue;
        }
        // vedette étendue : concaténation des segments (italique absorbé en
        // tête + gras + italique collé)
        let vedette = '';
        let vedetteHtml = '';
        for (let k = s.preHead >= 0 ? s.preHead : s.boldTok; k <= (s.headEnd || s.boldTok); k++) {
            const t = tokens[k];
            vedette += t.text;
            vedetteHtml += t.type === 'b' ? '<b>' + t.text + '</b>' : t.type === 'i' ? '<i>' + t.text + '</i>' : (t.rawText || t.text);
        }
        vedette = vedette.replace(/[^\S\u00a0]+/g, ' ').trim();
        vedetteHtml = vedetteHtml.replace(/[^\S\u00a0]+/g, ' ').trim();
        if (s.headGlueForms) {
            if (!vedetteHtml) vedetteHtml = '<b>' + vedette + '</b>';
            for (const form of s.headGlueForms) {
                vedette += ' ' + form;
                vedetteHtml += ' <i>' + form + '</i>';
            }
        }
        // article de suffixe à tiret hors du gras (« -<b>ig</b> ») : le tiret,
        // en texte simple dans la source, précède la vedette (en maigre)
        if (s.suffixHyphen) { vedette = s.suffixHyphen + vedette; vedetteHtml = s.suffixHyphen + vedetteHtml; }
        // le corps commence après la dernière variante (ou la vedette) : la notice grammaticale reste dans le corps
        const groupEnd = s.headGlueForms
            ? tokens[s.noticeIdx].end
            : (s.variants.length
                ? tokens[s.variants[s.variants.length - 1].lastTokIdx || s.variants[s.variants.length - 1].tokIdx].end
                : tokens[s.headEnd || s.boldTok].end);
        const rawBody = content.slice(groupEnd, end).replace(/\u0001/g, ' ').replace(/[^\S\u00a0]+/g, ' ');
        const headSeparator = (rawBody.match(/^[\s,;:]*/) || [''])[0];
        let body = rawBody.trim();
        // « X. id. » est un renvoi d'un article autonome, alors que « X, id. »
        // peut absorber une forme dans l'entrée précédente.
        const headPeriod = /^\s*\./.test(body);
        body = body.replace(/^[\s,;:]+/, '');
        body = body.replace(/^\.\s+/, '');   // point résiduel d'une étiquette coupée (« <i>int</i>. qui… »)
        body = body.replace(/^(<i>)\s*[,;:]\s*/, '$1');   // « <i>, interj. </i> » : virgule avalée par l'étiquette
        // mention « à X » traversée juste avant la notice : elle fait déjà
        // partie de la tranche de corps (leadLost sert de garantie de
        // non-perte) — la retirer pour ne pas la dupliquer
        if (s.leadLost) {
            const esc = s.leadLost.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const rx = new RegExp('^' + esc + '[\\s,;:]*');
            if (rx.test(body)) body = body.replace(rx, '');
            else body = s.leadLost + ' ' + body;
        }
        // mention parenthétique rattachée à la dernière forme (ou à la
        // vedette s'il n'y a pas de variante) : retirer celle du corps,
        // elle est désormais rendue dans la ligne de vedette
        const lastV = s.variants.length ? s.variants[s.variants.length - 1] : null;
        const trailMention = lastV && lastV.mention ? lastV.mention
            : (!s.variants.length && s.headMention ? s.headMention : null);
        let trailMentionSeparator;
        if (trailMention && /^[(]/.test(trailMention)) {
            const esc2 = trailMention.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const separatorMatch = new RegExp('^' + esc2 + '([\\s,;:]+)').exec(body);
            if (separatorMatch) trailMentionSeparator = separatorMatch[1];
            const rx2 = new RegExp('^' + esc2 + '[\\s,;:]*');
            if (rx2.test(body)) body = body.replace(rx2, '');
        }
        if (!vedette || !body) continue;
        const rec = { vedette, variants: s.variants, body, sourceBody: body, startPos: s.pos, para: paraIdx,
            headPeriod, headSeparator, compoundNotice: s.compoundNotice, idLead: s.idLead, bodyLead: s.bodyLead };
        const exclamationHead = /!\s*$/u.test(vedette);
        if (trailMentionSeparator !== undefined) {
            // La mention et sa ponctuation peuvent appartenir au même jeton
            // source : conserver le séparateur réellement rencontré après elle.
            rec.headAnnotationSeparator = trailMentionSeparator;
        } else if (exclamationHead && !headSeparator.includes(',')) {
            rec.headAnnotationSeparator = headSeparator;
            rec.exclamationHead = exclamationHead;
        }
        // conserver le style d'origine de la vedette : segments multiples
        // (gras+italique) ou premier mot italique absorbé (« ki Spagnolig ») —
        // l'italique distingue les formes bas-vannetaises
        if (s.headEnd > s.boldTok || s.preHead >= 0 || s.suffixHyphen || s.headGlueForms) rec.vedetteHtml = vedetteHtml;
        if (s.headMention) rec.vedetteMention = s.headMention;
        articles.push(rec);
    }
    const coordinated = mergeCoordinatedEntries(articles);
    const merged = mergeSuffixEntries(coordinated, content);
    const elidedIdMerged = mergeElidedIdContinuations(merged);
    const fragMerged = mergePageBreakFragments(elidedIdMerged);
    const idMerged = mergeIdEntries(fragMerged);
    const final = mergeBareAdjectiveEntries(idMerged);
    // Scission annotations / définition, puis construction de la ligne de
    // vedette (ordre du texte original conservé)
    let nbSplit = 0, nbKeptWhole = 0;
    for (const a of final) {
        // une notice isolée en gras en tête de corps (« <b>m.</b> pl. … »)
        // suit la même règle que les notices italiques
        a.body = a.body.replace(/^<b>([^<]+)<\/b>/, (whole, label) =>
            isNotice(label.trim()) && !label.includes(',') ? '<i>' + label + '</i>' : whole);
        if (a.compoundNotice) {
            const notice = a.compoundNotice;
            a.body = '<i>' + notice.text + '</i>' + (notice.dot ? '.' : '') + ' ' + a.body;
            delete a.compoundNotice;
        }
        const sourceBodyPlain = a.body.replace(/<[^>]+>/g, '').replace(MARK_RE, '').replace(MSK_RE, '')
            .replace(/\s+/g, ' ').trim();
        const sourceEndsPeriod = /\.$/.test(sourceBodyPlain);
        // « pl. : ér … » ou « <i>pl.</i> : a … » : la notice plurielle
        // reste dans l'en-tête, mais l'expression qui suit en est la définition.
        const pluralNotice = !a.bodyLead
            ? /^(<i>(?:pl|plur)\.<\/i>|(?:pl|plur)\.)\s*:\s*/i.exec(a.body) : null;
        const split = a.bodyLead || pluralNotice ? null : splitAnnotations(a.body);
        let annotationsHtml = '';
        if (pluralNotice) {
            annotationsHtml = pluralNotice[1];
            a.body = a.body.slice(pluralNotice[0].length);
        } else if (split && (split.rest || split.hasCite)) {
            // une citation seule (« (Ch. ms.) ») peut laisser un corps vide :
            // elle appartient à la ligne de vedette, pas à la définition
            annotationsHtml = split.annotationsHtml;
            a.body = split.rest;
            nbSplit++;
        } else if (split) {
            nbKeptWhole++;   // pas de définition restante : on ne scinde pas
        }
        if (!a.vedetteMention && annotationsHtml && (!a.variants || !a.variants.length)
            && !(a.headSeparator || '').includes(',')) {
            const headMention = takeLeadingHeadMention(annotationsHtml);
            if (headMention) {
                a.vedetteMention = headMention.mention;
                a.vedetteMentionSeparator = a.headSeparator !== undefined ? a.headSeparator : ' ';
                a.headAnnotationSeparator = headMention.separator;
                annotationsHtml = headMention.annotationsHtml;
            }
        }
        const pluralForm = a.bodyLead || pluralNotice ? null : takeLeadingPluralForm(a.body, annotationsHtml);
        if (pluralForm) {
            annotationsHtml += (annotationsHtml ? ' ' : '') + pluralForm.annotation;
            a.body = pluralForm.rest;
            nbSplit++;
        }
        a.sourceEndsPeriod = sourceEndsPeriod;
        // ligne de vedette : vedette, [notice de l'adjectif fusionné], variantes,
        // annotations ; les séparateurs sont ceux du rendu actuel
        let head = renderVedette(a);
        if (a.preVariantAnno) {
            head += '<span class="sep">, </span><span class="anno">' + a.preVariantAnno.replace(/[\s,;:]+$/, '') + '</span>';
        }
        if (a.variants && a.variants.length) head += renderVariants(a.variants);
        if (annotationsHtml) {
            let annotationSeparator = a.headAnnotationSeparator !== undefined
                ? a.headAnnotationSeparator : ', ';
            if (a.exclamationHead && !(a.headSeparator || '').includes(',')) {
                const innerLeadingSpace = /^<(?:i|b)>\s/.test(annotationsHtml) || /^\s/.test(annotationsHtml);
                annotationSeparator = innerLeadingSpace ? '' : (a.headSeparator || ' ');
            }
            head += '<span class="sep">' + annotationSeparator + '</span><span class="anno">' + annotationsHtml + '</span>';
        }
        a.headHtml = head;
        a.annotationsHtml = annotationsHtml || undefined;
        const annoPlain = ((a.preVariantAnno ? a.preVariantAnno.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ') + ' ' : '')
            + (annotationsHtml ? annotationsHtml.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ') : ''))
            .replace(/\s+/g, ' ').replace(/\s+([,;.])/g, '$1').trim().toLowerCase() || undefined;
        a.annotationsPlain = annoPlain;
        delete a.preVariantAnno;
        delete a.headPeriod;
    }
    mergeParagraphContinuations(final, content);
    for (const a of final) { delete a.startPos; delete a.sourceBody; delete a.idLead; }
    extract.nbSplit = nbSplit;
    extract.nbKeptWhole = nbKeptWhole;
    // corrections ciblées de segmentation, harmonisation des participes,
    // règles générales de renvois, puis nettoyage des « etc. » en tête de corps
    const repaired = applyManualFixes(final);
    moveAnnotationOnlyBodies(repaired);
    // Exception de la source : dans « arm, m. pl. eu, arme ; armaj… »,
    // « arme » est la définition française, pas une forme fléchie. Le gras
    // de la source la faisait remonter dans les annotations ; on le remet au
    // corps sans toucher aux autres entrées d'annotations seulement.
    const arm = repaired.find(a => a.vedette === 'arm' && !a.body
        && /<span class="form"><b>arme<\/b><\/span>/.test(a.headHtml || ''));
    if (arm) {
        arm.headHtml = arm.headHtml.replace(/, <span class="form"><b>arme<\/b><\/span>/, '');
        arm.annotationsPlain = (arm.annotationsPlain || '').replace(/,\s*arme\.?$/, '').trim();
        if (arm.annotationsHtml) {
            arm.annotationsHtml = arm.annotationsHtml.replace(/,?\s*<span class="form"><b>arme<\/b><\/span>\.?/, '');
        }
        arm.body = '<b>arme</b>.';
    }
    // betraven/boetraben : deux formes d'un même lexème dans le même
    // paragraphe. La première n'a pas de définition propre ; on conserve
    // l'ordre de la source et les deux notices dans la ligne de vedette.
    const iBetraven = repaired.findIndex(a => a.vedette === 'betraven' && !a.body
        && /betrav/.test(a.headHtml || ''));
    if (iBetraven >= 0 && repaired[iBetraven + 1]
        && repaired[iBetraven + 1].vedette === 'boetraben') {
        const betraven = repaired[iBetraven];
        const boetraben = repaired[iBetraven + 1];
        betraven.headHtml = (betraven.headHtml || '') + ' <span class="sep">; </span>'
            + (boetraben.headHtml || '');
        betraven.variants = (betraven.variants || []).concat([
            { text: boetraben.vedette, italic: !!boetraben.vedetteItalic },
            ...(boetraben.variants || [])
        ]);
        betraven.annotationsPlain = [betraven.annotationsPlain, boetraben.annotationsPlain]
            .filter(Boolean).join(' ; ');
        if (betraven.annotationsHtml || boetraben.annotationsHtml) {
            betraven.annotationsHtml = [betraven.annotationsHtml, boetraben.annotationsHtml]
                .filter(Boolean).join(' ; ');
        }
        betraven.body = boetraben.body;
        if (boetraben.aliases && boetraben.aliases.length) {
            betraven.aliases = (betraven.aliases || []).concat(
                boetraben.aliases.filter(x => !(betraven.aliases || []).includes(x)));
        }
        repaired.splice(iBetraven + 1, 1);
    }
    const referenced = cleanupEtcBodies(annotateRefs(harmonizeParticiples(repaired)));
    moveBodySeriesAnnotations(referenced);
    // Le point final peut avoir été absorbé par une annotation déplacée dans
    // une passe ultérieure. Le rendre au corps si la définition en est privée.
    for (const a of referenced) {
        if (!a.sourceEndsPeriod || !a.body) continue;
        const bodyPlain = a.body.replace(/<[^>]+>/g, '').replace(MARK_RE, '').replace(MSK_RE, '')
            .replace(/\s+/g, ' ').trim();
        if (bodyPlain && !/[.!?;:,]$/.test(bodyPlain)) a.body = a.body.replace(/\s+$/, '') + '.';
        delete a.sourceEndsPeriod;
    }
    for (const a of referenced) delete a.bodyLead;
    return prepareHeadForms(normalizeFinalPunctuation(referenced));
}

// Une entrée ne contenant qu'une notice et une citation entre parenthèses
// peut être continuée par une forme complète dans le même paragraphe.
function isCitationOnlyBody(html) {
    const plain = String(html || '').replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
        .replace(/\u0002[^\u0002]*\u0002/g, ' ').replace(/\s+/g, ' ').trim();
    if (!plain || !/\(/.test(plain) || /etc\.|\bid\./i.test(plain)) return false;
    const label = /^(?:f|m|fém|pl|plur|sg|p|part|prés|comp|sup|v|n|a|adj|adv|pron|conj|interj|int|suff|prép|prep)\./i;
    if (!label.test(plain)) return false;
    const rest = plain.replace(/\([^()]*\)/g, ' ')
        .replace(/(?:^|\s)(?:f|m|fém|pl|plur|sg|p|part|prés|comp|sup|v|n|a|adj|adv|pron|conj|interj|int|suff|prép|prep)\./gi, ' ');
    return !/[^\s,;:.!]/.test(rest);
}

function isFormContinuation(a, b) {
    const an = normVedette(a.vedette), bn = normVedette(b.vedette);
    if (!an || !bn || an === bn || !bn.startsWith(an)) return false;
    const suffix = bn.slice(an.length);
    return /^(?:e|en|ein|ez|ed|eu|ieu|on|ion|iou|aj|el|ig)$/i.test(suffix)
        && /(?:f|m|pl|sg)\./i.test(b.annotationsPlain || '');
}

// La continuation exige une citation-only dans le corps source, une définition
// propre à la forme suivante, une virgule et une relation de forme. Les
// homonymes, les séparateurs forts et les continuations chaînées sont exclus.
function mergeParagraphContinuations(articles, content) {
    for (let i = 0; i < articles.length - 1; i++) {
        const a = articles[i], b = articles[i + 1];
        if (a.para !== b.para || !isCitationOnlyBody(a.sourceBody)
            || !b.body || !b.annotationsPlain || !isFormContinuation(a, b)) continue;
        const between = content.slice(a.startPos, b.startPos)
            .replace(/<[^>]+>/g, '').replace(/\([^()]*\)/g, ' ')
            .replace(/\u0002[^\u0002]*\u0002/g, ' ');
        if (!/,\s*$/.test(between) || /,\s*,\s*$/.test(between)) continue;
        const structural = between.replace(/(?:^|\s)(?:f|m|fém|pl|plur|sg|p|part|prés|comp|sup|v|n|a|adj|adv|pron|conj|interj|int|suff|prép|prep)\./gi, ' ');
        if (/(?:^|\s)\d+\s*[.)]\s*[,;]?\s*$/.test(structural) || /\bhomonym/i.test(structural)) continue;
        a.headHtml += '<span class="sep">, </span>' + b.headHtml;
        a.body = b.body;
        a.variants = (a.variants || []).concat([
            { text: b.vedette, italic: !!b.vedetteItalic },
            ...(b.variants || [])
        ]);
        a.annotationsPlain = [a.annotationsPlain, b.annotationsPlain].filter(Boolean).join(' ');
        a.annotationsHtml = [a.annotationsHtml, b.annotationsHtml].filter(Boolean).join(' ');
        articles.splice(i + 1, 1);
    }
    return articles;
}

// Un corps réduit à une notice et à ses formes est une annotation de vedette,
// pas une définition. Cette passe suit les réparations ciblées, qui ont besoin
// du corps brut pour reconnaître leur contexte.
function moveAnnotationOnlyBodies(articles) {
    for (const a of articles) {
        if (!a.body || a.bodyLead) continue;
        const split = splitAnnotations(a.body);
        if (!split || split.rest) continue;
        const annotation = split.annotationsHtml.trim();
        if (!annotation) continue;
        const plain = annotation.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ').replace(/\s+([,;.])/g, '$1').trim().toLowerCase();
        if (!/^(?:f|m|fém|pl|plur|sg|p|part|prés|comp|sup|v|n|a|adj|adv|pron|conj|interj|int|suff|prép|prep|s\.m|s)\./i.test(plain)) continue;
        a.headHtml += '<span class="sep">, </span><span class="anno">' + annotation + '</span>';
        a.annotationsPlain = ((a.annotationsPlain ? a.annotationsPlain + ' ' : '') + plain).trim();
        a.annotationsHtml = (a.annotationsHtml ? a.annotationsHtml + ' ' : '') + annotation;
        a.body = '';
    }
    return articles;
}

// Découpe un corps aux points-virgules hors balises, parenthèses et ancres.
function splitBodySegments(html) {
    const out = [];
    let start = 0, depth = 0;
    for (let i = 0; i < html.length; i++) {
        const ch = html[i];
        if (ch === '<') {
            const close = html.indexOf('>', i);
            if (close !== -1) { i = close; continue; }
        }
        if (ch === '\u0002' || ch === '\u0006' || ch === '\u0003') {
            const close = html.indexOf(ch, i + 1);
            if (close !== -1) { i = close; continue; }
        }
        if (ch === '(') depth++;
        else if (ch === ')' && depth > 0) depth--;
        else if (ch === ';' && depth === 0) {
            out.push(html.slice(start, i));
            start = i + 1;
        }
    }
    out.push(html.slice(start));
    return out;
}

// Scission d'un segment dont la première étiquette grammaticale est en texte
// simple. La balise temporaire ne sert qu'à l'analyse ; le style d'origine
// est rétabli dans le HTML de l'annotation.
function splitBodyAnnotation(core) {
    const direct = splitAnnotations(core);
    if (direct) return direct;
    const label = core.match(/^((?:f|m|fém|pl|plur|sg|p|part|prés|comp|sup|v|n|a|adj|adv|pron|conj|interj|int|suff|prép|prep)\.)\s*/i);
    if (!label) return null;
    const tagged = '<i>' + label[1] + '</i>' + core.slice(label[1].length);
    const split = splitAnnotations(tagged);
    if (!split) return null;
    const open = '<i>' + label[1] + '</i>';
    if (split.annotationsHtml.startsWith(open)) {
        split.annotationsHtml = label[1] + split.annotationsHtml.slice(open.length);
    }
    return split;
}

// Trouve la fin d'une annotation linguiste en début de corps. Les points
// suivis d'une minuscule sont des abréviations ; une majuscule, « || » ou la
// fin du texte marquent la définition qui suit.
function leadingDelimiterEnd(html, colon) {
    for (let i = 0; i < html.length; i++) {
        if (html[i] === '<') {
            const close = html.indexOf('>', i);
            if (close >= 0) { i = close; continue; }
        }
        const ch = html[i];
        if (colon && ch === ':') return i + 1;
        if (!colon && /[.!?]/.test(ch)
            && /^\s*(?:\|\||\p{Lu}|$)/u.test(html.slice(i + 1))) return i + 1;
    }
    return -1;
}

function takeLeadingLanguageMention(a) {
    const body = String(a.body || '');
    const head = headText(a.headHtml || '');
    let m, end;
    // Mutations : la phrase entière est une annotation, pas la définition.
    if (/^(?:particule\s+)?(?:qui\s+(?:adoucit|aspire|renforce|affaiblit)|qui\s+se\s+met\s+avant\s+le\s+nom|adoucissant)\b/i.test(body)) {
        const sentenceEnd = leadingDelimiterEnd(body, false);
        const colonEnd = leadingDelimiterEnd(body, true);
        end = colonEnd > 0 && (sentenceEnd < 0 || colonEnd < sentenceEnd) ? colonEnd : sentenceEnd;
        if (end > 0) {
            const rest = body.slice(end).replace(/^\s+/, '').replace(/^\|\|\s*/, '');
            const mention = colonEnd > 0 && (sentenceEnd < 0 || colonEnd < sentenceEnd)
                ? body.slice(0, end)
                : body.slice(0, end).replace(/[.!?]$/, '');
            return { mention, rest };
        }
    }
    // Temps grammaticaux après une notice verbale (« v. à l’ind. prés. »).
    if (/\bv\./i.test(head)) {
        m = body.match(/^à\s+l[’'](?:ind\.\s+prés\.|impér\.|imparf\.|impf\.|aoriste)(?=\s|[,;:])/i);
        if (m) {
            end = m[0].length;
            const tail = body.slice(end).match(/^\s*[,;:]/);
            if (tail) end += tail[0].length;
            return { mention: body.slice(0, end), rest: body.slice(end).replace(/^\s+/, '') };
        }
    }
    if (!/\bpron\./i.test(head)) return null;
    // Qualificatifs de pronoms (« pron. pers. emphatique », « explétif… »).
    if (/^(?:expl[ée]tif|emphatique)\b/i.test(body)) {
        const sentenceEnd = leadingDelimiterEnd(body, false);
        const colonEnd = leadingDelimiterEnd(body, true);
        end = colonEnd > 0 && (sentenceEnd < 0 || colonEnd < sentenceEnd) ? colonEnd : sentenceEnd;
        if (end > 0) {
            const rest = body.slice(end).replace(/^\s+/, '');
            const mention = colonEnd > 0 && (sentenceEnd < 0 || colonEnd < sentenceEnd)
                ? body.slice(0, end)
                : body.slice(0, end).replace(/[.!?]$/, '');
            return { mention, rest };
        }
    }
    if (/^compl[ée]ment,/i.test(body)) {
        end = leadingDelimiterEnd(body, true);
        if (end > 0) return { mention: body.slice(0, end), rest: body.slice(end).replace(/^\s+/, '') };
    }
    m = body.match(/^compl[ée]ment de pr[ée]p(?:os)?\./i)
        || body.match(/^r[ée]gime de pr[ée]p(?:<[^>]+>)*\.(?:\s*<[^>]+>)*/i)
        || body.match(/^sujet\s*[,;]/i);
    if (m) return { mention: m[0], rest: body.slice(m[0].length).replace(/^\s+/, '') };
    return null;
}

function appendLanguageMention(a, mention) {
    const plain = referencePlain(mention).replace(/\s+([,;.])/g, '$1').trim().toLowerCase();
    if (!a.annotationsHtml) {
        a.headHtml = (a.headHtml || '') + '<span class="sep">, </span><span class="anno">' + mention + '</span>';
        a.annotationsHtml = mention;
        a.annotationsPlain = plain;
        return;
    }
    const htmlJoiner = /\s$/.test(headText(a.annotationsHtml)) ? '' : ' ';
    const plainJoiner = a.annotationsPlain && !/\s$/.test(a.annotationsPlain) ? ' ' : '';
    a.annotationsHtml += htmlJoiner + mention;
    a.annotationsPlain = ((a.annotationsPlain || '') + plainJoiner + plain).trim();
    const close = a.headHtml.lastIndexOf('</span>');
    if (close >= 0) a.headHtml = a.headHtml.slice(0, close) + htmlJoiner + mention + a.headHtml.slice(close);
    else a.headHtml += htmlJoiner + mention;
}

// Remonte les notices de genre et de nombre et leurs formes en gras qui
// commencent un segment de corps. Les participes, notices verbales, formes
// lexicales en italique et annotations incertaines restent au corps.
function moveBodySeriesAnnotations(articles) {
    for (const a of articles) {
        // Le métalangage du suffixe reste intact avec sa définition.
        if (/^(?:<i>)?suff\./i.test(a.body || '')) continue;
        const languageMention = takeLeadingLanguageMention(a);
        if (languageMention) {
            appendLanguageMention(a, languageMention.mention);
            a.body = languageMention.rest;
            continue;
        }
        // Une notice de catégorie en texte simple (« adj. et subst. ») suit
        // directement la vedette. La déplacer avec sa coordination, sans
        // remonter les formes qui apparaissent plus loin dans la source.
        const leadingCategory = a.body && a.body.match(/^(adj\.\s+et\s+subst\.)\s*/i);
        if (leadingCategory) {
            const label = leadingCategory[1]
                .replace(/adj\./i, '<i>adj.</i>')
                .replace(/subst\./i, '<i>subst.</i>');
            a.headHtml = (a.headHtml || '') + '<span class="sep">, </span><span class="anno">' + label + '</span>';
            a.annotationsHtml = (a.annotationsHtml ? a.annotationsHtml + ' ' : '') + label;
            a.annotationsPlain = ((a.annotationsPlain ? a.annotationsPlain + ' ' : '')
                + leadingCategory[1]).trim().toLowerCase();
            a.body = a.body.slice(leadingCategory[0].length).replace(/^[\s,;:]+/, '');
            continue;
        }
        // Une tête coordonnée avec une forme lexicale (« adj. et barùeg »)
        // est déjà dans l'ordre de la source : ne pas remonter ensuite des
        // formes placées après sa définition. Une simple coordination de
        // catégories (« adj. et adv. ») ne bloque pas ce rattachement.
        if (/<i>adj\.<\/i>\s+et\s+<span class="form">/.test(a.headHtml || '')) continue;
        // Après une expression introduite par deux-points, les formes qui
        // suivent la définition restent au corps pour conserver l'ordre source.
        if (/:\s*$/.test(headText(a.headHtml || '')) && a.body) continue;
        if (!a.body || a.bodyLead) continue;
        const segments = splitBodySegments(a.body);
        const kept = [];
        const moved = [];
        const seenForms = new Set();
        for (const match of String(a.headHtml || '').matchAll(/<span class="form">([\s\S]*?)<\/span>/g)) {
            const form = headText(match[1]).toLowerCase();
            if (form) seenForms.add(form);
        }
        let definitionSeen = false;
        let stopped = false;
        for (const raw of segments) {
            if (stopped) {
                kept.push(raw);
                continue;
            }
            const core = raw.trim();
            const split = core ? splitBodyAnnotation(core) : null;
            if (!split || !split.annotationsHtml
                || !/<span class="form"/.test(split.annotationsHtml)
                || /<span class="form"><i>/.test(split.annotationsHtml)) {
                kept.push(raw);
                if (core) definitionSeen = true;
                continue;
            }
            const annotation = split.annotationsHtml.trim();
            const plain = annotation.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
                .replace(/\s+/g, ' ').trim();
            if (!/^(?:f|m|fém|pl|plur|sg)\./i.test(plain)) {
                kept.push(raw);
                definitionSeen = true;
                continue;
            }
            const forms = [...annotation.matchAll(/<span class="form">([\s\S]*?)<\/span>/g)]
                .map(m => headText(m[1]).toLowerCase()).filter(Boolean);
            const repeated = definitionSeen && seenForms.size > 0 && forms.length > 0
                && forms.every(form => seenForms.has(form));
            if (repeated) {
                // Une notice qui répète une forme déjà vue introduce un nouveau
                // sens ; elle reste avec sa définition au corps.
                kept.push(raw);
                stopped = true;
                continue;
            }
            moved.push(annotation);
            for (const form of forms) seenForms.add(form);
            if (split.rest && split.rest.trim()) {
                const leading = raw.match(/^\s*/)[0];
                const trailing = raw.match(/\s*$/)[0];
                kept.push(leading + split.rest.trim() + trailing);
                definitionSeen = true;
            }
        }
        if (!moved.length) continue;
        for (const annotation of moved) {
            a.headHtml += '<span class="sep">, </span><span class="anno">' + annotation + '</span>';
            const plain = annotation.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
                .replace(/\s+/g, ' ').replace(/\s+([,;.])/g, '$1').trim().toLowerCase();
            a.annotationsPlain = ((a.annotationsPlain ? a.annotationsPlain + ' ' : '') + plain).trim();
            a.annotationsHtml = (a.annotationsHtml ? a.annotationsHtml + ' ' : '') + annotation;
        }
        a.body = kept.join(';').trim().replace(/;(?=\S)/g, '; ');
    }
    return articles;
}

// ------------------------------------------------------- nettoyage « etc. » en tête de corps
// Un corps d'article ne doit pas commencer par « etc. » : dans la source, cet
// « etc. » énumère les formes et précède la notice et la définition — il
// rejoint la ligne de vedette avec la notice (comme pour trepé, chasplouzen,
// bouitat), et le corps ne garde que la glose (ou « id. » pour les renvois).
// Les redirections déjà établies sont conservées.
function cleanupEtcBodies(articles) {
    let nb = 0;
    for (const a of articles) {
        const m = a.body.match(/^etc\.,?(?:\s+|$)/i);
        if (!m) continue;
        const rest = a.body.slice(m[0].length);
        let annotationsHtml = 'etc.';
        let restHtml = rest;
        let extraPlain = '';
        if (rest) {
            // l'« etc. » peut être suivi de notices et de formes fléchies ;
            // on réutilise l'analyse normale pour conserver leur ordre et le
            // balisage des formes, y compris le participe de bouitat
            const split = splitAnnotations(rest);
            if (split && (split.rest || split.hasCite || split.annotationsHtml)) {
                annotationsHtml += ', ' + split.annotationsHtml;
                restHtml = split.rest;
                extraPlain = split.annotationsHtml.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
                    .replace(/\s+/g, ' ').trim();
            }
        }
        a.headHtml += '<span class="sep">, </span><span class="anno">' + annotationsHtml + '</span>';
        a.annotationsPlain = ((a.annotationsPlain ? a.annotationsPlain + ' ' : '')
            + 'etc.' + (extraPlain ? ' ' + extraPlain : '')).trim();
        a.body = restHtml;
        nb++;
    }
    cleanupEtcBodies.nb = nb;
    return articles;
}

// ---------------------------------------------------------- ponctuation finale
// En fin de corps seulement, les points-virgules, virgules et deux-points
// non terminaux deviennent un point. Les balises, appels de notes et passages
// masqués sont transparents. Si le texte visible se termine déjà par « . »,
// « ! » ou « ? », on supprime la ponctuation non terminale sans la doubler.
const FINAL_NONTERMINAL_RE = /[;:,]+((?:\s|<\/?[a-z][^>]*>|\u0002[^\u0002]*\u0002|\u0006[^\u0006]*\u0006|\u0003\d+\u0003)*)$/i;

function normalizeFinalPunctuation(articles) {
    let nb = 0;
    for (const a of articles) {
        if (typeof a.body !== 'string') continue;
        const match = a.body.match(FINAL_NONTERMINAL_RE);
        if (!match) continue;
        const rawPrefix = a.body.slice(0, match.index);
        const prefix = rawPrefix.replace(/\s+$/, '')
            .replace(/\s+(?=(?:<\/?[a-z][^>]*>\s*)*$)/gi, '');
        const visiblePrefix = prefix
            .replace(/<\/?[a-z][^>]*>/gi, '')
            .replace(/\u0002[^\u0002]*\u0002/g, '')
            .replace(/\u0006[^\u0006]*\u0006/g, '')
            .replace(/\u0003\d+\u0003/g, '')
            .replace(/\s+$/, '');
        const terminal = /[.!?]$/.test(visiblePrefix) ? '' : '.';
        const body = prefix + terminal + match[1];
        if (body !== a.body) {
            a.body = body;
            nb++;
        }
    }
    normalizeFinalPunctuation.nb = nb;
    return articles;
}

// ------------------------------------------------------- harmonisation des participes
// La mention du participe et sa forme doivent figurer ensemble dans la ligne
// de vedette (comme « p. gorteit » de gortoz) : quand la marque « part. »/« p. »
// est en tête mais que la forme est restée au corps, on la replace dans la
// vedette, dans le span d'annotation, et on la garde cherchable (variantes).
// ("kir" n'est pas concerné : son « p. eit » appartient à des entrées
// dérivées (-at, -ein), pas à l'article kir lui-même.)
function harmonizeParticiples(articles) {
    for (const a of articles) {
        const plainHead = a.headHtml.replace(/<[^>]+>/g, '');
        if (!/(?:part|p)\.\s*$/.test(plainHead)) continue;
        const m = a.body.match(/^(<b>[^<]+<\/b>)(?:<span class="sep">, <\/span>)?,?\s*/);
        if (!m) continue;
        const formText = m[1].replace(/<[^>]+>/g, '');
        const formHtml = '<span class="form">' + m[1] + '</span>';
        const headBeforeClose = a.headHtml.slice(0, -'</span>'.length);
        const trailing = headBeforeClose.match(/(<\/(?:i|b|em|strong)>)?(\s*)$/);
        const before = headBeforeClose.slice(0, trailing.index);
        const separator = /\s$/.test(before) ? '' : (trailing[2] || ' ');
        a.headHtml = before + separator + (trailing[1] || '') + formHtml + '</span>';
        a.body = a.body.slice(m[0].length);
        a.variants = a.variants || [];
        if (!a.variants.some(v => v.text === formText)) {
            a.variants.push({ text: formText, italic: false });
        }
        a.annotationsPlain = ((a.annotationsPlain ? a.annotationsPlain + ' ' : '')
            + formText).trim();
    }
    return articles;
}

// ------------------------------------------------------- helpers de liens
function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function decodeHtmlEntities(value) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
    return String(value).replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
        if (code.charAt(0) === '#') {
            const hex = code.charAt(1).toLowerCase() === 'x';
            const number = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
            return Number.isFinite(number) && number >= 0 && number <= 0x10ffff
                ? String.fromCodePoint(number) : whole;
        }
        return Object.prototype.hasOwnProperty.call(named, code.toLowerCase())
            ? named[code.toLowerCase()] : whole;
    });
}

// Texte utilisé uniquement pour l'index : les passages masqués, les URLs et
// les balises ne doivent pas produire de faux résultats. Le HTML affiché est
// construit séparément et conserve les infobulles et les liens cliquables.
function isDialectMentionIndex(value) {
    return /(?:^|\s)b\.?[\s.-]*(?:van|vann?|v)\.?/i.test(headText(value));
}

function indexPlainText(value) {
    return decodeHtmlEntities(String(value || '')
        .replace(/\u0002[^\u0002]*\u0002/g, ' ')
        .replace(/\u0006[^\u0006]*\u0006/g, ' ')
        .replace(/\u0005/g, ' ')
        .replace(/<\/?sup>/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/(?:https?:\/\/|www\.)[^\s<>"']+/g, ' ')
        .replace(/tlfi|littré/gi, ' ')
        .replace(/\s+/g, ' ')).trim().toLowerCase();
}
// Extrait les mentions de titre, y compris celles qui contiennent des
// balises imbriquées (formes dialectales ou fléchies).
function headMentionSpans(html) {
    const value = String(html || '');
    const out = [];
    const re = /<span\b[^>]*>|<\/span>/g;
    let depth = 0, start = -1, m;
    while ((m = re.exec(value)) !== null) {
        if (m[0].startsWith('<span')) {
            if (depth === 0 && m[0] === '<span class="mention">') {
                depth = 1;
                start = re.lastIndex;
            } else if (depth > 0) depth++;
        } else if (depth > 0) {
            depth--;
            if (depth === 0) out.push(value.slice(start, m.index));
        }
    }
    return out;
}

function canonicalSearchText(value) {
    return indexPlainText(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
}

// Les mentions grammaticales sont rattachées à la ligne de vedette, mais pas
// aux définitions. Les mentions dialectales et les citations gardent leur
// index historique.
function isGrammaticalMention(value) {
    if (!value || isDialectAnnotation(value)) return false;
    const text = indexPlainText(value);
    if (!text) return false;
    if (/^quelquefois$/.test(text)) return true;
    return /(?:^|\b)(?:pronom|prép|prep|adj|adv|part|verbe|nom|subst|loc|conj|interj|int|suff|plur|sing|fém|masc|comp|sup|réfl|ind|imp|cond|fut|prétérit|prés|pers|art|num|geo|anat|bot|zool|med|phys|math|gram|dial)\b\.?/.test(text)
        || /(?:^|\b)[vmfsnp]\./.test(text)
        || /\b(?:pl|sg)\./.test(text)
        || /\b(?:devant|initiale|consonne|muable|voyelle|adoucit|aspire|renforce|affaiblit|adoucissant|compl[ée]ment|sujet|r[ée]gime|expl[ée]tif|emphatique)\b/.test(text);
}

// Construit les deux index sans modifier le HTML affiché. Les mentions
// grammaticales sont indexées avec les annotations ; les autres restent dans
// le corps, y compris les mentions postérieures à une variante.
function searchIndexFields(a) {
    const mentions = headMentionSpans(a.headHtml).map(html => ({
        html,
        text: indexPlainText(html)
    }));
    const annotationParts = [a.annotationsPlain || ''];
    for (const mention of mentions) {
        if (!isGrammaticalMention(mention.html) || !mention.text) continue;
        const key = canonicalSearchText(mention.text);
        if (key && !canonicalSearchText(annotationParts.join(' ')).includes(key)) {
            annotationParts.push(mention.text);
        }
    }
    const annotationsPlain = indexPlainText(annotationParts.join(' '));
    const plainMention = value => {
        if (!value || isDialectMentionIndex(value) || isGrammaticalMention(value)) return '';
        return value;
    };
    let plain = indexPlainText(
        plainMention(a.vedetteMention) + ' '
        + (a.variants || []).map(v => plainMention(v.mention) + ' ' + plainMention(v.postMention)).join(' ')
        + ' ' + a.body
    );
    // Une mention présente seulement dans le HTML ne doit pas disparaître de
    // la recherche si elle n'est ni grammaticale ni dialectale.
    for (const mention of mentions) {
        if (!mention.text || isDialectMentionIndex(mention.html) || isGrammaticalMention(mention.html)) continue;
        const key = canonicalSearchText(mention.text);
        if (key && !canonicalSearchText(plain).includes(key)
            && !canonicalSearchText(annotationsPlain).includes(key)) {
            plain = indexPlainText(plain + ' ' + mention.html);
        }
    }
    return { annotationsPlain, plain };
}

function linkTo(v, label) {
    return '<a href="?q=' + encodeURIComponent(v) + '" data-q="' + escHtml(v) + '">'
        + escHtml(label === undefined ? v : label) + '</a>';
}

// ------------------------------------------------------- cas particuliers
// Là où la segmentation a dispersé les formes d'une même entrée de la source
// ou volé sa définition, on réunit les articles et on reconstruit la ligne de
// vedette avec le style d'origine (gras/italique des formes et notices).
function repairHeadContinuations(articles) {
    const sep = '<span class="sep">, </span>';
    const anno = html => '<span class="anno">' + html + '</span>';
    const plain = html => String(html || '').replace(/<\/?sup>/g, '')
        .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
        .replace(/\s+([,.;])/g, '$1').trim().toLowerCase();
    const v = (text, italic = false, extra = {}) => ({ text, italic, ...extra });
    const find = predicate => articles.findIndex(predicate);
    const merge = (i, data) => {
        const a = articles[i], b = articles[i + 1];
        a.headHtml = data.headHtml;
        a.variants = data.variants || a.variants || [];
        a.body = data.body === undefined ? b.body : data.body;
        a.annotationsHtml = data.annotationsHtml;
        a.annotationsPlain = data.annotationsPlain;
        if (b.aliases && b.aliases.length) {
            a.aliases = (a.aliases || []).concat(b.aliases.filter(x => !(a.aliases || []).includes(x)));
        }
        articles.splice(i + 1, 1);
    };

    // Fragments de formes et de variantes scindés avant la définition.
    let i = find(a => a.vedette === 'añnoér'
        && normalizeSpaces(a.body) === '<i>f.</i> pl. <b>ed</b> et <b>-ézed</b>,');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'añnoérzi') {
        const a = articles[i], b = articles[i + 1];
        const forms = '<i>f.</i> pl. <span class="form"><b>ed</b></span> et <span class="form"><b>-ézed</b></span>';
        merge(i, {
            headHtml: a.headHtml + sep + anno(forms) + sep + '<b>añnoérzi</b>',
            variants: a.variants.concat(v('añnoérzi')),
            annotationsHtml: forms,
            annotationsPlain: 'f. pl. ed et -ézed'
        });
    }

    i = find(a => a.vedette === 'dorn'
        && normalizeSpaces(a.body) === '<i>m.</i> pl. <b>eu</b> et <b>deu</b> <b>zorn</b>,');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'dehorn'
        && /^main\s*;/.test(articles[i + 1].body)) {
        const a = articles[i];
        const forms = '<i>m.</i> pl. <span class="form"><b>eu</b></span>';
        merge(i, {
            headHtml: a.headHtml + sep + anno(forms)
                + '<span class="sep"> et </span><b>deu</b> <b>zorn</b>'
                + sep + '<b>dehorn</b>' + sep + '<i>deuhorn</i>' + sep + '<i>deourn</i>',
            variants: a.variants.concat([
                v('deu zorn', false, { parts: [{ text: 'deu', italic: false }, { text: 'zorn', italic: false }] }),
                v('dehorn'), v('deuhorn', true), v('deourn', true)
            ]),
            annotationsHtml: forms,
            annotationsPlain: 'm. pl. eu'
        });
    }

    i = find(a => a.vedette === 'guéren'
        && normalizeSpaces(a.body) === '<i>f.</i> pl. <b>-nneu</b>, et <b>guér</b>,');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'guir'
        && normalizeSpaces(articles[i + 1].body) === 'verre, vitre.') {
        const a = articles[i];
        const forms = '<i>f.</i> pl. <span class="form"><b>-nneu</b></span>';
        merge(i, {
            headHtml: a.headHtml + sep + anno(forms)
                + '<span class="sep"> et </span><b>guér</b>' + sep + '<b>guir</b>',
            variants: a.variants.concat([v('guér'), v('guir')]),
            annotationsHtml: forms,
            annotationsPlain: 'f. pl. -nneu'
        });
    }

    i = find(a => a.vedette === 'krogen' && normalizeSpaces(a.body) === '<i>f.</i> Pl. -<b>nneu</b>,');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'kergad') {
        const a = articles[i];
        const forms = '<i>f.</i> Pl. -<span class="form"><b>nneu</b></span>';
        merge(i, {
            headHtml: a.headHtml + sep + anno(forms) + sep + '<b>kergad</b>',
            variants: [v('kergad')],
            annotationsHtml: forms,
            annotationsPlain: 'f. pl. -nneu'
        });
    }

    i = find(a => a.vedette === 'bilien' && normalizeSpaces(a.body) === 'pl ;');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'bili'
        && (articles[i + 1].variants || []).length === 2) {
        const a = articles[i], b = articles[i + 1];
        merge(i, {
            headHtml: '<b>bilien</b>' + sep + anno('<i>f.</i> pl.')
                + '<span class="sep">; </span><b>bili</b><span class="sep">; </span>'
                + '<i>biliad</i>' + sep + '<i>bilied</i>',
            variants: [v('bili'), ...b.variants],
            annotationsHtml: '<i>f.</i> pl.',
            annotationsPlain: 'f. pl.'
        });
    }

    i = find(a => a.vedette === 'fachemant'
        && normalizeSpaces(a.body) === '<i>m.</i>, <b>facheris</b>, <i>s.</i>,');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'fachoni') {
        const a = articles[i], b = articles[i + 1];
        merge(i, {
            headHtml: '<b>fachemant</b>' + sep + anno('<i>m.</i>') + sep
                + '<b>facheris</b>' + sep + anno('<i>s.</i>') + sep
                + '<b>fachoni</b>' + sep + anno(b.annotationsHtml),
            variants: [v('facheris'), v('fachoni')],
            annotationsHtml: '<i>m.</i> <i>s.</i> ' + b.annotationsHtml,
            annotationsPlain: 'm. s. ' + (b.annotationsPlain || '')
        });
    }

    // Mentions dialectales placées avant une variante.
    i = find(a => a.vedette === 'kouifet' && normalizeSpaces(a.body) === 'bas van.');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'koupian') {
        const a = articles[i];
        merge(i, {
            headHtml: a.headHtml + sep + '<span class="mention">bas van.</span> <b>koupian</b>',
            variants: [v('koupian', false, { mention: 'bas van.', mentionBefore: true })],
            annotationsHtml: a.annotationsHtml,
            annotationsPlain: a.annotationsPlain
        });
    }

    i = find(a => a.vedette === 'kuh' && normalizeSpaces(a.body) === 'bas-van,');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'kuhet') {
        const a = articles[i], b = articles[i + 1];
        merge(i, {
            headHtml: a.headHtml + sep + '<span class="mention">bas-van</span> ' + b.headHtml,
            variants: a.variants.concat([v('kuhet', false, { mention: 'bas-van', mentionBefore: true })]),
            annotationsHtml: b.annotationsHtml,
            annotationsPlain: b.annotationsPlain
        });
    }

    i = find(a => a.vedette === 'ledein' && normalizeSpaces(a.body) === 'bas van.');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'ledek') {
        const a = articles[i], b = articles[i + 1];
        merge(i, {
            headHtml: a.headHtml + sep + '<span class="mention">bas van.</span> ' + b.headHtml,
            variants: [v('ledek', false, { mention: 'bas van.', mentionBefore: true }), ...b.variants],
            annotationsHtml: b.annotationsHtml,
            annotationsPlain: b.annotationsPlain
        });
    }

    i = find(a => a.vedette === 'na' && normalizeSpaces(a.body) === 'devant voy.');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'nag') {
        const a = articles[i], b = articles[i + 1];
        merge(i, {
            headHtml: a.headHtml + sep + '<span class="mention">devant voy.</span> ' + b.headHtml,
            variants: [v('nag', false, { mention: 'devant voy.', mentionBefore: true }), ...b.variants],
            annotationsHtml: b.annotationsHtml,
            annotationsPlain: b.annotationsPlain
        });
    }

    i = find(a => a.vedette === 'vureh' && normalizeSpaces(a.body) === '<i>s.</i> :');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'er vureh') {
        merge(i, {
            headHtml: '<b>vureh</b>' + sep + anno('<i>s.</i>')
                + '<span class="sep">: </span><b>er vureh</b>',
            variants: [v('er vureh')],
            annotationsHtml: '<i>s.</i>',
            annotationsPlain: 's.'
        });
    }

    // « ken » : les deux allomorphes et la mention « toujours ken » restent
    // dans la notice, seule la définition commence après « adv. ».
    i = find(a => a.vedette === 'ken' && normalizeSpaces(a.body) === 'devant <i>t</i>, <i>d</i> et les voyelles ;');
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'ker'
        && articles[i + 1].body.includes('<i>adv.</i> si, tellement')) {
        const a = articles[i], b = articles[i + 1];
        const at = b.body.indexOf('<i>adv.</i>');
        const beforeAdv = b.body.slice(0, at);
        const definition = b.body.slice(at + '<i>adv.</i>'.length).replace(/^\s+/, '');
        const notice = a.body + ' ' + b.headHtml + ' ' + beforeAdv + '<i>adv.</i>';
        merge(i, {
            headHtml: '<b>ken</b>' + sep + anno(notice),
            variants: [v('ker')],
            annotationsHtml: notice,
            annotationsPlain: plain(notice),
            body: definition
        });
    }

    // « hun, hur, hul » : une seule entrée possessive, avec ses trois
    // allomorphes et leurs notices dans l’ordre de la source.
    i = find(a => a.vedette === 'hun' && /^<b>hur<\/b>, devant cons\./.test(a.body));
    if (i >= 0 && articles[i + 1] && articles[i + 1].vedette === 'hul') {
        const a = articles[i], b = articles[i + 1];
        const hurNotice = a.body.replace(/^<b>hur<\/b>,\s*/, '').replace(/;\s*$/, '');
        const adjAt = b.body.indexOf('<i>adj. poss.</i>');
        const notreAt = normalizeSpaces(b.body).indexOf(' notre ;', adjAt);
        if (adjAt >= 0 && notreAt >= 0) {
            const hulNotice = b.body.slice(0, adjAt).trim();
            const labels = b.body.slice(adjAt, notreAt).trim();
            const definition = b.body.slice(notreAt).replace(/^\s+/, '');
            const notice = '(devant voy. et consonnes) ; ' + hurNotice + ' ; '
                + hulNotice + ' ' + labels;
            merge(i, {
                headHtml: a.headHtml + '<span class="sep">; </span><b>hur</b>' + sep
                    + anno(hurNotice) + '<span class="sep">; </span><b>hul</b> '
                    + anno(hulNotice + ' ' + labels),
                variants: [v('hur'), v('hul')],
                annotationsHtml: notice,
                annotationsPlain: plain(notice),
                body: definition
            });
        }
    }

    // « m’ » appartient à l’article « me » déjà défini, pas à un article
    // autonome : on conserve le passage à sa place dans le corps.
    i = find(a => a.vedette === 'm’' && /^devant voyelle\s*:/.test(a.body));
    if (i > 0 && articles[i - 1].vedette === 'me'
        && /^sujet, je\s*:/.test(articles[i - 1].body)) {
        articles[i - 1].body += ' <b>m’</b> ' + articles[i].body;
        articles.splice(i, 1);
    }

    // Restaurations des allomorphes dont la fusion de saut de page avait
    // inversé la tête et la variante.
    i = find(a => a.vedette === 'hous' && (a.variants || []).some(x => x.text === 'hou')
        && /^devant voyelle/.test(a.body));
    if (i >= 0) {
        const a = articles[i];
        const labels = '<i>adj. poss.</i> et <i>pron. pers.</i>';
        const at = a.body.indexOf(labels);
        if (at >= 0) {
            a.vedette = 'hou';
            a.vedetteHtml = '<b>hou</b>';
            a.headHtml = '<b>hou</b>' + sep + '<span class="mention">devant voyelle</span> '
                + '<b>hous</b>' + sep + anno(labels);
            a.variants = [v('hous', false, { mention: 'devant voyelle', mentionBefore: true })];
            a.annotationsHtml = labels;
            a.annotationsPlain = plain(labels);
            a.body = a.body.slice(at + labels.length).replace(/^[\s,;:]+/, '');
        }
    }

    i = find(a => a.vedette === 'dremehad' && (a.variants || []).some(x => x.text === 'dremad')
        && /^devant voyelle/.test(a.body));
    if (i >= 0) {
        const a = articles[i];
        const label = '<i>prép. </i>';
        const at = a.body.indexOf(label);
        if (at >= 0) {
            a.vedette = 'dremad';
            a.vedetteHtml = '<b>dremad</b>';
            a.headHtml = '<b>dremad</b>' + sep + '<b>dremeha</b>' + sep
                + '<span class="mention">devant voyelle</span> <b>dremehad</b>' + sep + anno(label);
            a.variants = [v('dremeha'), v('dremehad')];
            a.annotationsHtml = label;
            a.annotationsPlain = 'prép.';
            a.body = a.body.slice(at + label.length).replace(/^[\s,;:]+/, '');
        }
    }

    i = find(a => a.vedette === 'marsen' && /^et \(ordinairement devant voyelle\)/.test(a.body));
    if (i >= 0) {
        const a = articles[i];
        a.vedette = 'marsé';
        a.vedetteHtml = '<b>marsé</b>';
        a.headHtml = '<b>marsé</b>' + sep + '<b>martezé</b>' + sep
            + '<span class="mention">et (ordinairement devant voyelle)</span> <b>marsen</b>'
            + sep + anno('<i>adv.</i>');
        a.variants = [v('martezé'), v('marsen')];
        a.annotationsHtml = '<i>adv.</i>';
        a.annotationsPlain = 'adv.';
        a.body = a.body.replace(/^et \(ordinairement devant voyelle\)\s*<i>adv\.<\/i>\s*/, '');
    }

    // La mention « et devant voyelle » d’avazé avait été absorbée par la
    // coordination sans être conservée dans la tête.
    i = find(a => a.vedette === 'avazé' && (a.variants || []).some(x => x.text === 'avazen'));
    if (i >= 0) {
        const a = articles[i];
        a.headHtml = '<b>avazé</b>' + sep + '<span class="mention">et devant voyelle</span> '
            + '<b>avazen</b><span class="sep">; </span><b>ava-zé</b>' + sep + anno('<i>adv.</i>');
        a.variants = [
            v('avazen', false, { mention: 'et devant voyelle', mentionBefore: true }),
            v('ava-zé', false, { sep: ';' })
        ];
    }

    // « ha » : la mention allomorphe suit la forme et précède la notice.
    i = find(a => a.vedette === 'ha' && /^devant voyelle ou h muet, <i>adj\. poss\.<\/i>/.test(a.body));
    if (i >= 0) {
        const a = articles[i];
        const label = '<i>adj. poss.</i>';
        const at = a.body.indexOf(label);
        a.headHtml += sep + '<span class="mention">devant voyelle ou h muet</span>' + sep + anno(label);
        const has = a.variants.find(x => x.text === 'has');
        if (has) has.postMention = 'devant voyelle ou h muet';
        a.annotationsHtml = label;
        a.annotationsPlain = 'adj. poss.';
        a.body = a.body.slice(at + label.length).replace(/^[\s,;:]+/, '');
    }

    i = find(a => a.vedette === 'ha' && /^devant consonnes, ordinairement <b>hag<\/b>/.test(a.body));
    if (i >= 0) {
        const a = articles[i];
        const label = 'conj.';
        const at = a.body.indexOf(label);
        if (at >= 0) {
            a.headHtml = '<b>ha</b>' + sep + '<span class="mention">devant consonnes, ordinairement</span> '
                + '<b>hag</b>' + sep + '<span class="mention">devant voyelles</span>' + sep + anno(label);
            a.variants = [v('hag', false, {
                mention: 'devant consonnes, ordinairement', mentionBefore: true,
                postMention: 'devant voyelles'
            })];
            a.annotationsHtml = label;
            a.annotationsPlain = 'conj.';
            a.body = a.body.slice(at + label.length).replace(/^[\s,;:]+/, '');
        }
    }

    return articles;
}


function applyManualFixes(articles) {
    // aheurtis : « aheurtans, f. pl. eu ; aheurtaj, aheurtemant, m., aheurtereh,
    // m., pl. eu ; aheurtis, et ahurtans, etc., entêtement… » est UNE entrée :
    // les fragments aheurtans/aheurtaj n'ont pas de définition propre
    const iAheurtis = articles.findIndex(x => x.vedette === 'aheurtis');
    if (iAheurtis >= 2) {
        const a1 = articles[iAheurtis - 2], a2 = articles[iAheurtis - 1], a3 = articles[iAheurtis];
        if (a1.vedette === 'aheurtans' && a2.vedette === 'aheurtaj') {
            a3.headHtml = a1.headHtml + '<span class="sep">, </span>' + a1.body + ' '
                + a2.headHtml + '<span class="sep">, </span>' + a2.body + ' '
                + '<b>aheurtis</b><span class="sep">, </span><span class="sep">et</span> <i>ahurtans</i>'
                + '<span class="sep">, </span><span class="anno">etc.</span>';
            a3.body = a3.body.replace(/^etc.,\s*/, '');
            a3.variants = [
                { text: 'aheurtans', italic: false },
                { text: 'aheurtaj', italic: false },
                { text: 'aheurtemant', italic: false },
                { text: 'aheurtereh', italic: false },
                { text: 'ahurtans', italic: true, sep: 'et' }
            ];
            a3.annotationsPlain = 'f. pl. eu ; m. ; m. pl. eu ; etc.';
            articles = articles.filter(x => x !== a1 && x !== a2);
        }
    }
    // brehonen : les formes « brehoneu, berhoneu » et les deux « etc. »
    // rejoignent la vedette ; le corps ne garde que la définition
    const h = articles.find(x => x.vedette === 'brehonen');
    if (h && /^etc\.\s+et <i>brehoneu<\/i>/.test(h.body)) {
        h.headHtml += '<span class="sep">, </span><span class="anno">etc.</span>'
            + '<span class="sep"> et </span><i>brehoneu</i><span class="sep">, </span><i>berhoneu</i>'
            + '<span class="sep">, </span><span class="anno">etc.</span>';
        h.body = h.body.replace(/^etc\.\s+et <i>brehoneu<\/i>, <i>berhoneu<\/i>, etc\.\s*/, '');
        h.variants.push({ text: 'brehoneu', italic: true }, { text: 'berhoneu', italic: true });
        h.annotationsPlain = (h.annotationsPlain ? h.annotationsPlain + ' ' : '')
            + 'et brehoneu, berhoneu etc.';
    }
    // Marques de participe perdues dans la vedette, restaurées d'après la
    // source (pattern de derhel « part. dalhet ») : amhéliat « p. -et »,
    // kanderhel « p. -dalhet », liénein « part. et ». (« degemér » et
    // « hoarhein » n'ont pas de marque dans leur source : variantes simples.)
    const am = articles.find(x => x.vedette === 'amhéliat');
    if (am && am.headHtml === '<b>amhéliat</b><span class="sep">, </span><b>-et</b>') {
        am.headHtml = '<b>amhéliat</b><span class="sep">, </span><span class="anno">'
            + '<i>amhéliein ur vuoh, v. a. p.</i> <span class="form"><b>-et</b></span></span>';
        am.body = am.body.replace(/^<i><\/i>/, '');
        am.variants = [
            { text: 'amhéliein ur vuoh', italic: true },
            { text: '-et', italic: false }
        ];
        am.annotationsPlain = 'amhéliein ur vuoh, v. a. p. -et';
    }
    const ka = articles.find(x => x.vedette === 'kanderhel');
    if (ka && ka.headHtml.includes('<b>-dalhet</b>') && !/p\.<\/i>/.test(ka.headHtml)) {
        ka.headHtml = ka.headHtml.replace('<b>-dalhet</b>',
            '<span class="anno"><i>p.</i> <span class="form"><b>-dalhet</b></span></span>');
        ka.annotationsPlain = 'p. -dalhet, ' + (ka.annotationsPlain || '');
    }
    const li = articles.find(x => x.vedette === 'liénein');
    if (li && li.headHtml.includes('<b>et</b>') && !/part\.<\/i>/.test(li.headHtml)) {
        li.headHtml = li.headHtml.replace('<b>et</b>',
            '<span class="anno"><i>part.</i> <span class="form"><b>et</b></span></span>');
        li.annotationsPlain = 'part. et, ' + (li.annotationsPlain || '');
    }
    // benùeg : la source porte une seule entrée jusqu'à « instrument, outil, ».
    // Les formes qui suivaient ont été scindées dans un second article.
    const iBen = articles.findIndex(x => x.vedette === 'benùeg');
    if (iBen >= 0 && iBen + 1 < articles.length) {
        const a = articles[iBen], b = articles[iBen + 1];
        if (normalizeSpaces(a.headHtml) === '<b>benùeg</b>'
            && normalizeSpaces(a.body) === '<i>m.</i>, pl. <b>ér</b> et <b>benùigér</b>,'
            && b.vedette === 'benùiér' && normalizeSpaces(b.body) === 'instrument, outil,') {
            a.headHtml = '<b>benùeg</b><span class="sep">, </span>'
                + '<span class="anno"><i>m.</i></span><span class="sep">, </span>'
                + '<span class="anno">pl. </span><span class="form"><b>ér</b></span>'
                + '<span class="sep"> et </span><b>benùigér</b>'
                + '<span class="sep">, </span><b>benùiér</b>'
                + '<span class="sep">, </span><b>benùieu</b>';
            a.body = b.body;
            a.variants = [
                { text: 'benùigér', italic: false, sep: 'et' },
                { text: 'benùiér', italic: false },
                { text: 'benùieu', italic: false }
            ];
            a.annotationsHtml = '<i>m.</i> pl. <span class="form"><b>ér</b></span>';
            a.annotationsPlain = 'm. pl. ér';
            articles.splice(iBen + 1, 1);
        }
    }
    repairHeadContinuations(articles);

    // Mentions italique initiales détachées de la vedette suivante. On ne
    // fusionne pas les vedettes : on déplace seulement la mention, en
    // conservant son style et l'ordre du texte source.
    const anko = articles.find(a => a.vedette === 'ankoéheh'
        && /<i>en <\/i>\s*$/.test(a.body));
    const ankoNext = articles.find(a => a.vedette === 'ankoéhenek');
    if (anko && ankoNext) {
        anko.body = anko.body.replace(/\s*<i>en <\/i>\s*$/, '');
        ankoNext.headHtml = '<i>en </i>' + ankoNext.headHtml;
        ankoNext.aliases = (ankoNext.aliases || []).concat(
            ['en ankoéhenek'].filter(x => !(ankoNext.aliases || []).includes(x)));
    }
    const arvor = articles.find(a => a.vedette === 'arvor'
        && /<i>Arvor, en Arvor, en <\/i>\s*$/.test(a.body));
    const arvorig = articles.find(a => a.vedette === 'Arvorig');
    if (arvor && arvorig) {
        arvor.body = arvor.body.replace(/\s*<i>Arvor, en Arvor, en <\/i>\s*$/, '');
        arvorig.headHtml = '<i>Arvor, en Arvor, en </i>' + arvorig.headHtml;
        arvorig.aliases = (arvorig.aliases || []).concat([
            'Arvor, en Arvor, en Arvorig', 'en Arvorig'
        ].filter(x => !(arvorig.aliases || []).includes(x)));
    }
    // « en t., en tinéran » appartient au paragraphe de tinér : l'abréviation
    // t. ne doit pas rester dans une vedette autonome. On réinjecte l'expression
    // et sa définition dans le corps de tinér, tout en conservant tinéran dans
    // les formes recherchables.
    const tiner = articles.find(a => a.vedette === 'tinér'
        && /<i>en t., en <\/i>\s*$/.test(a.body));
    const tineran = articles.find(a => a.vedette === 'tinéran');
    if (tiner && tineran) {
        const tineranBody = tineran.body || '';
        tiner.body = tiner.body.replace(/\s*<i>en t., en <\/i>\s*$/, () =>
            ' <i>en t., en </i><b>tinéran</b>, <i>m.</i> ' + tineranBody);
        tiner.aliases = (tiner.aliases || []).concat([
            'tinéran', 'en t., en tinéran', 'en tinéran'
        ].filter(x => !(tiner.aliases || []).includes(x)));
        articles = articles.filter(a => a !== tineran);
    }

    // ant et and : la source place la notice de ant entre les deux formes.
    // La fusion de clean_odt.py réunit les articles ; on rétablit ici cet
    // ordre dans le titre plutôt que de regrouper toutes les notices à la fin.
    const ant = articles.find(a => a.vedette === 'ant'
        && (a.variants || []).some(v => v.text === 'and'));
    if (ant) {
        const antNotice = '<i>m.</i> pl.<span class="form"><b> eu</b></span>';
        const andNotice = 'pl. <span class="form"><b>andeu</b></span>';
        ant.headHtml = '<b>ant</b><span class="sep">, </span><span class="anno">'
            + antNotice + '</span> <span class="sep">; </span><b>and</b>'
            + '<span class="sep">, </span><span class="anno">' + andNotice + '</span>';
        ant.annotationsHtml = antNotice + ' ; ' + andNotice;
        ant.annotationsPlain = 'm. pl. eu ; pl. andeu';
    }

    // bauzér et bauzet : comme pour ant, on rétablit l’ordre des notices
    // après la fusion de clean_odt.py.
    const bauzer = articles.find(a => a.vedette === 'bauzér'
        && (a.variants || []).some(v => v.text === 'bauzet'));
    if (bauzer) {
        const bauzerNotice = '<i>m.</i> pl. <span class="form"><b>ieu</b></span>';
        const bauzetNotice = '<i>m.</i> pl. <span class="form"><b>eu</b></span>';
        bauzer.headHtml = '<b>bauzér</b><span class="sep">, </span><span class="anno">'
            + bauzerNotice + '</span> <span class="sep">; </span><b>bauzet</b>'
            + '<span class="sep">, </span><span class="anno">' + bauzetNotice + '</span>';
        bauzer.annotationsHtml = bauzerNotice + ' ; ' + bauzetNotice;
        bauzer.annotationsPlain = 'm. pl. ieu ; m. pl. eu';
    }

    // devéhatat se termine par « De même deùéhat, -han, etc. ». On sépare
    // la variante en son propre article ; annotateRefs lui donnera la
    // redirection vers toute la série du paragraphe.
    const dev = articles.find(a => a.vedette === 'devéhatat');
    if (dev && /De même <b>deùéhat<\/b>/.test(dev.body)
        && !articles.some(a => a.vedette === 'deùéhat')) {
        articles.splice(articles.indexOf(dev) + 1, 0, {
            vedette: 'deùéhat',
            variants: [{ text: '-han', italic: false }],
            body: 'etc.',
            headHtml: '<b>deùéhat</b><span class="sep">, </span><b>-han</b>',
            para: dev.para
        });
    }

    // un : la notice qui accompagne directement la vedette reste dans le
    // titre ; seule la définition (« un, une ; avec adj. … ») reste au corps.
    const u = articles.find(x => x.vedette === 'un' && x.headHtml === '<b>un</b>'
        && /^dev\. voyelles/.test(x.body));
    if (u) {
        const marker = 'Article indéf.';
        const at = u.body.indexOf(marker);
        if (at >= 0) {
            const notice = u.body.slice(0, at + marker.length).trim();
            u.headHtml += ' <span class="anno">' + notice + '</span>';
            u.body = u.body.slice(at + marker.length).replace(/^\s+/, '');
            u.annotationsHtml = notice;
            u.annotationsPlain = referencePlain(notice).toLowerCase();
        }
    }
    return articles;
}
// Utilitaires de résolution des renvois « id. » : normalisation du texte,
// validation lexicale de la cible et recherche dans le même paragraphe.
function referencePlain(value) {
    return String(value || '').replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
        .replace(MARK_RE, ' ').replace(MSK_RE, ' ')
        .replace(/\s+/g, ' ').trim();
}

function referenceKey(value) {
    return referencePlain(value).normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

function referenceCategory(entry) {
    const text = referencePlain((entry.annotationsPlain || '') + ' ' + (entry.headHtml || '')).toLowerCase();
    if (/(?:^|\s)v\./.test(text)) return 'v';
    if (/(?:^|\s)adj\./.test(text)) return 'adj';
    if (/(?:^|\s)(?:m|f|n|s)\./.test(text)) return 'n';
    return '';
}

// Une cible de « id. » doit être plausible dans le paragraphe : mention
// explicite de la forme, racine commune suffisamment longue, ou racine courte
// avec la même catégorie grammaticale ou une forme plurielle explicite. Cela
// évite les renvois absurdes vers un voisin sans rapport.
function referenceRelation(entry, target) {
    const currentKey = referenceKey(entry.vedette);
    const targetKey = referenceKey(target.vedette);
    if (!currentKey || !targetKey) return false;
    const targetText = referencePlain([
        target.vedette, target.headHtml, target.body,
        ...(target.variants || []).map(v => v.text), ...(target.aliases || [])
    ].join(' '));
    const escaped = entry.vedette.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp('(^|[^\\p{L}])' + escaped + '([^\\p{L}]|$)', 'iu').test(targetText)) return true;
    let prefix = 0;
    while (prefix < currentKey.length && prefix < targetKey.length
        && currentKey[prefix] === targetKey[prefix]) prefix++;
    if (prefix >= 4) return true;
    const category = referenceCategory(entry);
    const explicitPluralForm = /class="form"/.test(entry.headHtml || '') && /pl\./.test(entry.headHtml || '');
    return prefix >= 3 && (explicitPluralForm || (!!category && category === referenceCategory(target)));
}

function findIdReferenceTarget(list, index) {
    const currentKey = referenceKey(list[index].vedette);
    for (let j = index - 1; j >= 0; j--) {
        const target = list[j];
        // Deux homonymes ne sont pas distinguables par la seule requête ?q=… :
        // ne pas produire une redirection vers la même recherche.
        if (currentKey === referenceKey(target.vedette)) return null;
        const body = referencePlain(target.body);
        const withoutCites = body.replace(/\([^)]*\)/g, ' ');
        if (!withoutCites || /^(?:id|etc)\.?[.,\s]*$/i.test(withoutCites)) continue;
        // Ne pas sauter un voisin réel sans rapport pour aller chercher une
        // cible plus lointaine : seul un article vide ou un renvoi est transparent.
        return referenceRelation(list[index], target) ? target : null;
    }
    return null;
}

// Lorsque deux articles homonymes se succèdent et que le second se réduit à
// « id. », la redirection vers la même recherche ?q=… ne permet pas de les
// distinguer. Si le premier article atteste un composé dont le préfixe est
// lui-même une vedette du dictionnaire, ce composé donne une cible explicite
// (« Sauz (2) » → « bro-Sauz »). Sans composé identifiable, on ne redirige pas.
function findHomonymIdReference(entry, previous, articles) {
    if (!previous || referenceKey(entry.vedette) !== referenceKey(previous.vedette)) return null;
    const knownVedettes = new Set(articles.map(a => referenceKey(a.vedette)));
    const plain = referencePlain(previous.body);
    for (const match of plain.matchAll(/[\p{L}’]+(?:-[\p{L}’]+)+/gu)) {
        const parts = match[0].split('-');
        const suffix = parts.pop();
        const prefix = parts.join('-');
        if (referenceKey(suffix) === referenceKey(entry.vedette)
            && knownVedettes.has(referenceKey(prefix))) return match[0];
    }
    return null;
}

function startsWithIdReference(text) {
    if (/^etc\.?/i.test(text)) return false;
    let rest = String(text || '');
    // Parcours borné plutôt qu'une expression imbriquée : les longs corps
    // d'articles ne doivent pas provoquer de backtracking exponentiel.
    for (let guard = 0; guard < 20; guard++) {
        rest = rest.replace(/^\s+/, '');
        if (/^id\.?(?=\s|[,;.()]|$)/i.test(rest)) return true;
        const paren = rest.match(/^\([^)]*\)\s*/);
        if (paren) { rest = rest.slice(paren[0].length); continue; }
        const label = rest.match(/^[a-zà-ÿ]+\.\s*/i);
        if (label) { rest = rest.slice(label[0].length); continue; }
        const punctuation = rest.match(/^[,;:.\-–—]+\s*/);
        if (punctuation) { rest = rest.slice(punctuation[0].length); continue; }
        return false;
    }
    return false;
}

// Un « etc. » terminal peut renvoyer aux différents sens du radical lorsque
// toute la définition tient en une seule phrase. Les exemples entre
// parenthèses, les énumérations précédées d'une autre phrase (« De même … »)
// et les définitions qui continuent après « etc. » ne sont pas assimilées
// par cette règle terminale (les cas « De même » et continués sont traités
// séparément ci-dessous).
function terminalEtcReference(text) {
    const plain = referencePlain(text);
    let depth = 0, last = -1;
    for (let i = 0; i < plain.length; i++) {
        if (plain[i] === '(') depth++;
        else if (plain[i] === ')' && depth > 0) depth--;
        else if (depth === 0 && plain.slice(i, i + 4).toLowerCase() === 'etc.') {
            last = i;
            i += 3;
        }
    }
    if (last < 0) return false;
    const before = plain.slice(0, last);
    const after = plain.slice(last + 4).trim();
    // Seule la ponctuation finale est tolérée après « etc. ». Une phrase ou
    // une définition précédente exclut le cas (« se faire tard. De même … »).
    return /^[;.]?$/.test(after) && !/[.!?;]\s+/.test(before);
}

// Cas borné d'une definition qui continue après « etc. » : « action de
// vider, etc. ; raffinage ». On ne retient que la première definition, sans
// phrase ou definition précédente, et un « etc. » hors parenthèses.
function continuedEtcReference(text) {
    const plain = referencePlain(text);
    let depth = 0;
    for (let i = 0; i < plain.length; i++) {
        if (plain[i] === '(') depth++;
        else if (plain[i] === ')' && depth > 0) depth--;
        else if (depth === 0 && plain.slice(i, i + 4).toLowerCase() === 'etc.') {
            const before = plain.slice(0, i);
            const after = plain.slice(i + 4).trim();
            if (before.trim() && /^;\s*\S/.test(after) && !/[.!?;]\s+/.test(before)) {
                return { before };
            }
            return null;
        }
    }
    return null;
}

// « … De même X, Y, etc. » en fin de corps : la mention ouvre toute la
// série du paragraphe, pas seulement les deux formes explicitement citées.
function sameSeriesEtcReference(text) {
    const plain = referencePlain(text);
    let depth = 0, last = -1;
    for (let i = 0; i < plain.length; i++) {
        if (plain[i] === '(') depth++;
        else if (plain[i] === ')' && depth > 0) depth--;
        else if (depth === 0 && plain.slice(i, i + 4).toLowerCase() === 'etc.') {
            last = i;
            i += 3;
        }
    }
    if (last < 0 || !/^[;.]?$/.test(plain.slice(last + 4).trim())) return false;
    const before = plain.slice(0, last);
    return /(?:^|[.!?;]\s+)de même\s+[^.!?]*$/i.test(before);
}

function referenceWords(value) {
    const normalized = referencePlain(value).normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return normalized.match(/[a-z0-9]+/g) || [];
}

function findTerminalEtcTarget(list, index) {
    const currentKey = referenceKey(list[index].vedette);
    for (let j = index - 1; j >= 0; j--) {
        const targetKey = referenceKey(list[j].vedette);
        // Le radical est une vedette antérieure du même paragraphe, avec un
        // préfixe strict et suffisamment long pour éviter les faux voisins.
        if (targetKey.length >= 4 && targetKey !== currentKey
            && currentKey.startsWith(targetKey)) return list[j];
    }
    return null;
}

// Règles générales, sans exception vedette par vedette. Le texte d'origine
// est toujours conservé (un « etc. » déplacé en ligne de vedette y est
// réinjecté ; un mot rendu cliquable garde son balisage d'origine) :
// - « X. Voir Y. » : le mot Y est rendu cliquable dans le corps ; la mention
//   « → voir Y » n'apparaît que si un « etc. » indique que toute la série est
//   concernée (« gouri. Voir groui, etc. ») ;
// - corps commençant par « etc. » : l'« etc. » énumère des formes ou des
//   variantes. S'il suit des formes fléchies au pluriel dans la ligne de
//   vedette, ou si l'article est la racine de son paragraphe, il rejoint cette
//   ligne (« trepé », « chasplouzen », « boiaj ») ; sinon il renvoie au radical
//   du paragraphe, qui mentionne les variantes (« anouidek » → « anouid »,
//   « dibluchér » → « dibluchadur », « bregasour » → « bregas ») ;
// - corps réduit à « id. »/« etc. » : « id. » seul → article précédent du
//   paragraphe (« breinanté » → « breinadur ») ; « etc. » → chacun des dérivés
//   de la famille est nommé (« bahailh » → « voir badailh, badailhal… »).
// Un article qui commence par « id. » suit la même règle, citations et glose
// comprises, mais seulement si la cible du paragraphe est lexicalement sûre.
// Les connecteurs terminaux sont retirés après avoir produit les redirections :
// ils ne doivent pas rester dans le corps, mais l'article de la variante doit
// continuer à renvoyer vers l'ensemble de la série du paragraphe.
function cleanupTerminalSeriesMentions(articles) {
    const badailhour = articles.find(a => a.vedette === 'badailhour');
    if (badailhour) badailhour.body = badailhour.body.replace(/\s+et\s*$/i, '');

    const dornig = articles.find(a => a.vedette === 'dornig');
    if (dornig) dornig.body = dornig.body.replace(/\s+De même,\s*$/i, '');

    const dev = articles.find(a => a.vedette === 'devéhatat');
    if (dev) {
        dev.body = dev.body.replace(/\s+De même\s+<b>deùéhat<\/b>,\s*<b>-han<\/b>,\s*etc\.\s*$/i, '');
        // La redirection de série appartient à deùéhat, pas à devéhatat.
        dev.redirectHtml = '';
    }
}

function annotateRefs(articles) {
    let nbRefs = 0, nbEtcHead = 0;
    const log = s => { annotateRefs.log = annotateRefs.log || []; annotateRefs.log.push(s); };
    // « Voir X » où X est une vedette du dictionnaire : le mot breton est
    // rendu cliquable, où que se trouve la mention dans le corps (pas seulement
    // quand elle en est la totalité). Le balisage d'origine est conservé
    // (« Voir <i>groui</i> » → lien à l'intérieur du <i>). Une expression
    // balisée de plusieurs mots est liée en entier si son premier mot est une
    // vedette connue ; le libellé d'origine est conservé (« Bro Sauz »), tandis
    // que la requête utilise la vedette canonique (« bro Sauz »).
    const vedetteMap = new Map();
    const formMap = new Map();
    const foldedMap = new Map();
    // Pour les liens, replier les accents ne doit pas confondre les lettres
    // bretonnes comme ñ et n. Les tirets et apostrophes sont ignorés.
    const linkKey = value => String(value || '').toLowerCase().replace(/ñ/g, '\u0001')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0001/g, 'ñ')
        .replace(/[‐‑‒–—−]/g, '-').replace(/-/g, '').replace(/['’]/g, '')
        .replace(/\s+/g, ' ').trim();
    // Si la forme résolue désigne l'article courant sous une autre graphie,
    // la requête doit rester celle du libellé visible, pas le titre canonique.
    const bodyLink = (article, target, label) => {
        const query = target.toLowerCase() === article.vedette.toLowerCase()
            && linkKey(target) !== linkKey(label) ? label : target;
        return linkTo(query, label);
    };
    const registerForm = (form, target) => {
        if (!form) return;
        const exact = form.toLowerCase();
        if (!formMap.has(exact)) formMap.set(exact, target);
        const key = linkKey(form);
        const previous = foldedMap.get(key);
        if (!previous) foldedMap.set(key, { target, ambiguous: false });
        else if (previous.target !== target) previous.ambiguous = true;
    };
    for (const a of articles) {
        const key = a.vedette.toLowerCase();
        if (!vedetteMap.has(key)) vedetteMap.set(key, a.vedette);
        registerForm(a.vedette, a.vedette);
        for (const variant of a.variants || []) registerForm(variant.text, a.vedette);
        for (const alias of a.aliases || []) registerForm(alias, a.vedette);
    }
    const resolveForm = word => {
        const exact = vedetteMap.get(word.toLowerCase()) || formMap.get(word.toLowerCase());
        if (exact) return exact;
        const folded = foldedMap.get(linkKey(word));
        return folded && !folded.ambiguous ? folded.target : null;
    };
    const expressionTarget = phrase => {
        const normalized = phrase.replace(/\s+/g, ' ').trim();
        const exact = vedetteMap.get(normalized.toLowerCase()) || formMap.get(normalized.toLowerCase());
        if (exact) return exact;
        const first = normalized.match(/^-?\p{L}[\p{L}'’\-]*/u);
        if (!first) return null;
        const target = resolveForm(first[0]);
        return target ? target + normalized.slice(first[0].length) : null;
    };
    const wordPattern = String.raw`-?\p{L}[\p{L}'’\-]*`;
    const coordinationPattern = new RegExp(
        '(\\b[Vv]oir\\s+(?:aussi\\s+)?)(<i>|<b>)(' + wordPattern + ')(<\\/[ib]>)'
        + '(\\s+(?:et|ou)\\s+|\\s*,\\s*)(<i>|<b>)(' + wordPattern + ')(<\\/[ib]>)', 'gu');
    const multiWordPattern = new RegExp(
        '(\\b[Vv]oir\\s+(?:aussi\\s+)?)(<i>|<b>)(' + wordPattern + '(?:\\s+' + wordPattern + ')+)', 'gu');
    for (const a of articles) {
        a.body = a.body.replace(coordinationPattern,
            (m, voir, open1, word1, close1, conjunction, open2, word2, close2) => {
                const target1 = resolveForm(word1), target2 = resolveForm(word2);
                return voir + open1 + (target1 ? bodyLink(a, target1, word1) : word1) + close1
                    + conjunction + open2 + (target2 ? bodyLink(a, target2, word2) : word2) + close2;
            });
        a.body = a.body.replace(multiWordPattern, (m, voir, openTag, phrase) => {
            // « Voir X et Y » : la coordination a été traitée séparément.
            if (/\s+(?:et|ou)\s+/i.test(phrase)) return m;
            const target = expressionTarget(phrase);
            if (!target) return m;
            return voir + openTag + bodyLink(a, target, phrase);
        });
        a.body = a.body.replace(/(\b[Vv]oir\s+(?:aussi\s+)?)((?:<[^>]+>)*)(-?\p{L}[\p{L}'’\-]*)((?:<\/[^>]+>)*)/gu,
            (m, voir, openTags, word, closeTags) => {
                // La passe multi-mots a éventuellement déjà créé ce lien.
                if (/<a\b/.test(openTags)) return m;
                const target = resolveForm(word);
                if (!target) return m;
                return voir + openTags + bodyLink(a, target, word) + closeTags;
            });
    }
    // articles par paragraphe, dans l'ordre du document
    const paras = new Map();
    for (const a of articles) {
        if (typeof a.para !== 'number') continue;
        if (!paras.has(a.para)) paras.set(a.para, []);
        paras.get(a.para).push(a);
    }
    for (const list of paras.values()) {
        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            const plain = referencePlain(a.body);
            // 1. entrée de renvoi « Voir Y. » / « Voir Y, etc. » : le mot est
            // déjà cliquable (passage général ci-dessus) ; la mention
            // « → voir Y » n'apparaît que si un « etc. » indique que toute la
            // série est concernée (« gouri. Voir groui, etc. »)
            const voir = plain.match(/^voir\s+([a-zà-ÿ’'\- ]+?)[,.]?\s*(etc\.?)?$/i);
            if (voir) {
                const name = voir[1].trim().toLowerCase();
                const target = articles.find(x => x.vedette.toLowerCase() === name);
                const alreadyLinked = target && a.body.includes('data-q="' + target.vedette + '"');
                // si le même renvoi est déjà cliquable dans le corps, ne pas
                // ajouter une seconde mention « → voir » redondante
                if (target && target !== a && voir[2] && !alreadyLinked) {
                    a.redirectHtml = '→ voir ' + linkTo(target.vedette);
                    nbRefs++; log(a.vedette + ' → ' + target.vedette + '  ::  ' + plain);
                }
                continue;
            }
            // 2. corps réduit à « id. » / « etc. » / « de même »
            const idOnly = /(etc|id|de même)/i.test(plain)
                && /^(?:(?:etc|id|de même)\.?,?\s*)*$/i.test(plain);
            // Un article qui commence par « id. » renvoie à un article réel du
            // même paragraphe, même si une citation ou une glose suit. Les
            // articles qui ont une définition avant « id. » ne sont pas concernés.
            const leadingId = startsWithIdReference(plain);
            if (!idOnly && leadingId) {
                const target = findIdReferenceTarget(list, i);
                const homonymTarget = target ? null : findHomonymIdReference(a, list[i - 1], articles);
                const targetName = target ? target.vedette : homonymTarget;
                if (targetName) {
                    a.redirectHtml = '→ voir ' + linkTo(targetName);
                    nbRefs++; log(a.vedette + ' → ' + targetName + '  ::  ' + plain);
                }
                continue;
            }
            if (idOnly) {
                if (/etc|de même/i.test(plain)) {
                    // série de dérivés : chacun des autres articles du
                    // paragraphe est nommé, pour garder le lien avec la famille
                    const others = list.filter(x => x !== a);
                    if (others.length) {
                        a.redirectHtml = '→ voir ' + others.map(x => linkTo(x.vedette)).join(', ');
                        nbRefs++; log(a.vedette + ' → ' + others.map(x => x.vedette).join(', ')
                            + '  ::  ' + plain);
                    }
                } else if (i > 0) {
                    // « id. » seul : l'article qui précède dans le paragraphe,
                    // sauf entre homonymes où il faut une cible explicite.
                    const previous = list[i - 1];
                    const sameHomonym = previous
                        && referenceKey(previous.vedette) === referenceKey(a.vedette);
                    const targetName = sameHomonym
                        ? findHomonymIdReference(a, previous, articles)
                        : previous && previous.vedette;
                    if (targetName) {
                        a.redirectHtml = '→ voir ' + linkTo(targetName);
                        nbRefs++; log(a.vedette + ' → ' + targetName + '  ::  ' + plain);
                    }
                }
                continue;
            }
            // 3. « De même X, Y, etc. » terminal : renvoi à toute la série
            // apparentée du paragraphe, dans l’ordre de la source
            if (sameSeriesEtcReference(plain)) {
                const others = list.filter(x => x !== a
                    && referenceKey(x.vedette) !== referenceKey(a.vedette)
                    && referenceRelation(a, x));
                if (others.length && !a.redirectHtml) {
                    a.redirectHtml = '→ voir ' + others.map(x => linkTo(x.vedette)).join(', ');
                    nbRefs++; log(a.vedette + ' → ' + others.map(x => x.vedette).join(', ')
                        + '  ::  ' + plain);
                }
                continue;
            }
            // 4. définition unique terminée par « etc. » : le renvoi vise le
            // radical antérieur du paragraphe, qui en rappelle les autres sens
            const terminalEtc = terminalEtcReference(plain);
            if (terminalEtc) {
                const target = findTerminalEtcTarget(list, i);
                if (target && !a.redirectHtml) {
                    a.redirectHtml = '→ voir ' + linkTo(target.vedette);
                    nbRefs++; log(a.vedette + ' → ' + target.vedette + '  ::  ' + plain);
                }
                continue;
            }
            // 5. « etc. » qui clôt la première definition et est suivi d'une
            // autre definition : le voisin lexicalement proche peut donner le
            // contexte (« action de vider, etc. ; » → skarhein).
            const continuedEtc = continuedEtcReference(plain);
            if (continuedEtc) {
                const target = findIdReferenceTarget(list, i);
                const targetWord = target && referenceWords(target.body)[0];
                const beforeWords = referenceWords(continuedEtc.before);
                if (target && targetWord && beforeWords.includes(targetWord) && !a.redirectHtml) {
                    a.redirectHtml = '→ voir ' + linkTo(target.vedette);
                    nbRefs++; log(a.vedette + ' → ' + target.vedette + '  ::  ' + plain);
                }
                continue;
            }
            // 6. corps commençant par « etc. » : énumération de formes ou de
            // variantes
            if (/^etc\.,?\s+/i.test(plain)) {
                // une série qui contient un participe et sa forme sera déplacée
                // en ligne de vedette par cleanupEtcBodies ; elle ne doit pas
                // être transformée en renvoi vers le radical du paragraphe
                const etcRest = a.body.replace(/^etc\.,?\s+/i, '');
                const etcSplit = etcRest !== a.body ? splitAnnotations(etcRest) : null;
                if (etcSplit && /class="form"/.test(etcSplit.annotationsHtml)
                    && /(?:^|\s)part\./.test(etcSplit.annotationsHtml.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' '))) {
                    continue;
                }
                const root = list[0];
                const pluralForm = /class="form"/.test(a.headHtml || '') && /pl\./.test(a.headHtml || '');
                if (pluralForm || a === root) {
                    // l'« etc. » énumère les formes : il rejoint la ligne de
                    // vedette, à la place qu'il occupe dans la source
                    const trimmed = a.body.replace(/^etc\.,?\s+/i, '');
                    if (trimmed !== a.body) {
                        a.body = trimmed;
                        a.headHtml += '<span class="sep">, </span><span class="anno">etc.</span>';
                        a.annotationsPlain = ((a.annotationsPlain ? a.annotationsPlain + ' ' : '') + 'etc.').trim();
                        nbEtcHead++; log(a.vedette + ' :: etc. → ligne de vedette');
                    }
                } else if (root && root !== a) {
                    // l'« etc. » renvoie aux variantes mentionnées dans le
                    // radical du paragraphe
                    a.redirectHtml = '→ voir ' + linkTo(root.vedette);
                    nbRefs++; log(a.vedette + ' → ' + root.vedette + '  ::  ' + plain);
                }
            }
        }
    }
    cleanupTerminalSeriesMentions(articles);
    for (const a of articles) delete a.para;
    annotateRefs.nbRefs = nbRefs;
    annotateRefs.nbEtcHead = nbEtcHead;
    return articles;
}

// ------------------------------------------------------- adjectifs nus accolés à leur nom
// « bronnek, adj., bronneg, m. pl. ed, … mamelu » : l'adjectif et le nom sont
// deux catégories du même lexème (consonne sourde pour l'adjectif, voisée pour
// le nom), sans hiérarchie : on garde l'ordre de la source. L'article adjectif,
// réduit à la notice « adj., » sans gloss, est fusionné avec l'article du nom
// qui suit : l'adjectif reste la vedette, le nom devient sa variante (les deux
// sont cherchables), et la notice de l'adjectif précède le corps du nom.
function mergeBareAdjectiveEntries(articles) {
    const out = [];
    let nbMerged = 0;
    for (let i = 0; i < articles.length; i++) {
        const a = articles[i];
        const plain = a.body.replace(/<[^>]+>/g, '').trim();
        const next = articles[i + 1];
        if (next && /^adj\.,?$/i.test(plain) && !a.vedetteItalic
            && (!a.variants || !a.variants.length) && !a.aliases) {
            // la notice de l'adjectif (« adj., ») précède le nom dans la
            // source : elle est mémorisée pour être rendue ENTRE la vedette
            // et la variante, afin de conserver l'ordre original
            a.preVariantAnno = a.body;
            a.variants = [{ text: next.vedette, italic: !!next.vedetteItalic }]
                .concat(next.variants || []);
            a.body = next.body;
            if (!a.aliases) a.aliases = [];
            for (const al of [next.vedette].concat(next.aliases || [])) {
                if (!a.aliases.includes(al)) a.aliases.push(al);
            }
            mergeBareAdjectiveEntries.log = mergeBareAdjectiveEntries.log || [];
            mergeBareAdjectiveEntries.log.push(a.vedette + ' + ' + next.vedette);
            nbMerged++;
            out.push(a);
            i++;   // l'article du nom est absorbé
            continue;
        }
        out.push(a);
    }
    mergeBareAdjectiveEntries.nbMerged = nbMerged;
    return out;
}

// ------------------------------------------------------- annotations de la ligne de vedette
// Sépare le corps d'un article en annotations (notice grammaticale, formes
// fléchies qui accompagnent directement la vedette) et définition. Seules les
// séquences nettes sont déplacées ; les citations entre parenthèses avec
// point (« (Ch. ms.) », « (Gr.) ») rejoignent les annotations — elles se
// rattachent au champ qui les précède —, les glosses sans point (« (tonneau)
// aviné ») restent dans le corps. Renvoie null si le corps ne commence pas
// par des annotations.
const ANNO_MARKER = /^(pl|plur|sg|f|m|fém|p|part|prés|comp|sup|v|n|a|ord|interr|relat|rég)\s*\.?$/i;
const FORM_NOTICE = /^(pl|plur|sg|f|m|fém|p|part|prés|comp|sup|s\.m)\s*\.?$/i;

// Dans les noms propres et les noms de nombre, la notice peut se poursuivre
// en texte simple après le segment italique : « n. pr. de lieu », « n. f. de
// ville », « n. de n. ». La virgule ou les deux-points qui suit marque la
// fin de l'étiquette ; on déplace cette continuation sans avaler la définition.
function extendNounNotice(annotationsHtml, restHtml) {
    const plain = annotationsHtml.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const nounNotice = /(?:^|\s)(?:[mf]\.\s+)?n\.\s*(?:[\p{L}]+\.\s*)*$/u.test(plain)
        && !/\b(?:v|adj|adv)\.\s+n\.$/i.test(plain);
    const regimeNotice = /(?:^|\s)rég\.$/.test(plain);
    if ((!nounNotice && !regimeNotice) || !/^de\s+/i.test(restHtml)) return null;
    if (regimeNotice) {
        const m = restHtml.match(/^de\s+(?:<i>)?prép\.\s*(?:<\/i>)?/i);
        if (!m) return null;
        return {
            annotationsHtml: annotationsHtml + ' ' + m[0].trim(),
            restHtml: restHtml.slice(m[0].length)
        };
    }
    // « n. de n. » est une étiquette complète : dans « n. de n. neuf »,
    // « neuf » est la définition, pas une continuation de la notice
    const numberLabel = restHtml.match(/^de\s+(?:<i>)?n\.\s*(?:<\/i>)?/i);
    if (numberLabel) {
        const after = restHtml.slice(numberLabel[0].length);
        if (!/^\s*(?:et|ou)(?=\s|$|[,.;:])/i.test(after)) {
            return {
                annotationsHtml: annotationsHtml + ' ' + numberLabel[0].trim(),
                restHtml: after
            };
        }
    }
    // les deux-points terminent explicitement l'étiquette (« de lieu : ») ;
    // sinon on s'arrête avant la virgule ou le point-virgule de séparateur
    const m = restHtml.match(/^de\s+[^:]*?:/i)
        || restHtml.match(/^(de\s+[^,;]+?)(?=[,;])/i);
    if (!m) return null;
    const prefix = m[0].trim();
    return {
        annotationsHtml: annotationsHtml + ' ' + prefix,
        restHtml: restHtml.slice(m[0].length)
    };
}

// Retire une forme plurielle en tête de corps (« pl. <b>ed</b> »,
// « pl. -zerion », « pl. eu »). Les définitions commençant par « pl. »
// suivi d'un mot plein ne sont pas touchées. Si splitAnnotations a déjà
// consommé « pl. » en texte simple, la forme peut rester seule au début du
// corps : on la rattache alors à la notice existante.
function takeLeadingPluralForm(body, annotationsHtml) {
    const form = String.raw`(?:<b>(?:<i>)?[^<]+(?:</i>)?</b>|<i>[^<]+</i>|-[\p{L}][\p{L}’'-]*|ed|eu|ieu|on|ion|iou|ez)`;
    const separator = String.raw`\s*(?:<i>)?\s*[,;.](?:\s*<\/i>)?`;
    let m = body.match(new RegExp('^pl\\.\\s*(' + form + ')' + separator, 'iu'));
    let prefix = 'pl. ';
    const annotationPlain = (annotationsHtml || '').replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ').trim();
    if (!m && /(?:^|\s)pl\.$/i.test(annotationPlain)) {
        m = body.match(new RegExp('^(' + form + ')' + separator, 'iu'));
        prefix = '';
    }
    if (!m) return null;
    return {
        annotation: prefix + '<span class="form">' + m[1] + '</span>',
        rest: body.slice(m[0].length).replace(/^[\s,;:]+/, '')
    };
}

function wrapPlainNoticeStart(html) {
    let out = String(html || '');
    const patterns = [
        /^(\s*)((?:f|m)(?=\s))/i,
        /^(\s*)((?:f|m)\.)(?=\s)/i,
        /^(\s*)(part\.)(?=\s)/i,
        /^(\s*)(pron\.\s+[\p{L}]+\.?)(?=\s|,)/iu,
        /^(\s*)(s\.m\.)(?=\s|$)/i
    ];
    for (const pattern of patterns) {
        const match = out.match(pattern);
        if (!match) continue;
        return out.slice(0, match.index) + match[1] + '<i>' + match[2] + '</i>'
            + out.slice(match.index + match[0].length);
    }
    return out;
}

function splitAnnotations(html) {
    html = wrapPlainNoticeStart(html);
    const tokens = [];
    const pushPlainText = (raw, start, end) => {
        const token = makeTextToken(raw, start, end);
        if (token) tokens.push(token);
    };
    // un texte est découpé aux groupes de parenthèses et aux références en
    // texte simple (« Loth ») pour les consommer sans avaler la glose qui suit
    const pushText = (text, start) => {
        const pr = /(\([^()]*\)|\bLoth\b|\b(?:pl|plur|v|n|a|ord|interr|relat|rég|p)\.(?!\s*[-–—])\s*)/g;
        let p = 0, pm;
        while ((pm = pr.exec(text)) !== null) {
            if (pm.index > p) pushPlainText(text.slice(p, pm.index), start + p, start + pm.index);
            const type = pm[1].charAt(0) === '(' ? 'paren' : (pm[1] === 'Loth' ? 'reference' : 'text');
            tokens.push({ type, text: pm[1], start: start + pm.index, end: start + pr.lastIndex });
            p = pr.lastIndex;
        }
        if (p < text.length) pushPlainText(text.slice(p), start + p, start + text.length);
    };
    // les corrections « […] so » et les passages masqués (\u0006…\u0006)
    // sont des jetons à part : ils peuvent contenir des balises et ne doivent
    // pas interrompre la série d'annotations de la ligne de vedette
    const re = /\u0006[\s\S]*?\u0006|\[[^\[\]]*?\s*so\s*\]|\([^()]*\)|<b>([^<]*)<\/b>|<i>([^<]*)<\/i>/g;
    let last = 0, m;
    while ((m = re.exec(html)) !== null) {
        if (m.index > last) pushText(html.slice(last, m.index), last);
        const first = m[0].charAt(0);
        if (first === '\u0006') tokens.push({ type: 'masked', text: m[0], start: m.index, end: re.lastIndex });
        else if (first === '[') tokens.push({ type: 'correction', text: m[0], start: m.index, end: re.lastIndex });
        else if (first === '(') tokens.push({ type: 'paren', text: m[0], start: m.index, end: re.lastIndex });
        else if (m[1] !== undefined) tokens.push({ type: 'b', text: m[1], start: m.index, end: re.lastIndex });
        else tokens.push({ type: 'i', text: m[2], start: m.index, end: re.lastIndex });
        last = re.lastIndex;
    }
    if (last < html.length) pushText(html.slice(last), last);
    const n = tokens.length;
    if (!n) return null;

    let i = 0;
    let inForms = false;      // dans une série de formes fléchies
    let lastNotice = '';      // dernière notice grammaticale consumée
    let consumedEnd = -1;     // fin du dernier élément d'annotation consommé
    let hasCite = false;      // une citation entre parenthèses a été consumée
    const formRanges = [];    // formes fléchies (à colorer en brun dans le titre)
    const isWhitespace = t => t.type === 'text' && /^\s*$/.test(t.text);
    const nextSignificant = from => {
        let j = from;
        while (j < n && isWhitespace(tokens[j])) j++;
        return j;
    };
    // après une parenthèse, une virgule ou un point-virgule peut précéder la
    // notice ; ils sont transparents pour cette recherche
    const nextAnnoCandidate = from => {
        let j = from;
        while (j < n && (isWhitespace(tokens[j])
            || (tokens[j].type === 'text' && /^[\s,;]+$/.test(tokens[j].text)))) j++;
        return j;
    };
    const sepCore = t => t.text.replace(/^[(),;:\s]+/, '').replace(/[(),;:\s]+$/, '');
    const isFormNotice = s => FORM_NOTICE.test(s);
    // « hum r. » est une forme pronominale bretonne, pas une étiquette française.
    const isHumForm = s => /^hum\s+[a-z]\.$/i.test(s.trim());
    // étiquette grammaticale, y compris les labels coupés en plusieurs balises
    // (« <i>v.</i> <i>a.</i> »)
    const isAnnoLabel = s => isNotice(s) || FORM_NOTICE.test(s.trim()) || isHumForm(s)
        || /^[smf]\.?$/i.test(s.trim())
        || /^([a-z]|prép|prep|adj|adv|part|pron|conj|interj|int|suff|subst|fém|n)\.$/i.test(s.trim());
    const isEditorMark = t => t.type === 'correction' || t.type === 'masked';
    const isAnnotationStart = j => {
        if (j >= n) return false;
        const nt = tokens[j];
        if (nt.type === 'reference') return true;
        if (nt.type === 'i' && isAnnoLabel(nt.text)) return true;
        if (nt.type === 'text' && ANNO_MARKER.test(sepCore(nt).replace(/\s*[-–—]\s*$/, ''))) return true;
        return (nt.type === 'b' || nt.type === 'i') && (inForms || isFormNotice(lastNotice));
    };
    // une correction en tête de corps ne rejoint le titre que si une notice
    // ou une forme fléchie la suit immédiatement
    const startsAnnotation = from => isAnnotationStart(nextSignificant(from));

    while (i < n) {
        const t = tokens[i];
        // correction « […] so » ou passage masqué : il reste dans la ligne de
        // vedette s'il interrompt une série d'annotations déjà commencée, ou
        // s'il précède une notice/forme ; sinon il appartient à la définition
        if (isEditorMark(t)) {
            if (consumedEnd > 0 || startsAnnotation(i + 1)) {
                consumedEnd = t.end;
                i++;
                continue;
            }
            break;
        }
        // référence en texte simple (« Loth ») : elle rejoint les annotations
        // si une notice ou une forme suit, sans absorber une glose ordinaire
        if (t.type === 'reference') {
            const j = nextAnnoCandidate(i + 1);
            if (consumedEnd > 0 || isAnnotationStart(j)) {
                consumedEnd = t.end;
                hasCite = true;
                i++;
                continue;
            }
            break;
        }
        // citation entre parenthèses (« (Ch. ms.) », « (Gr.) », « (l'A.) ») :
        // elle se rattache au champ qui la précède et rejoint la ligne de
        // vedette ; une glose sans point (« (tonneau) ») reste au corps
        if (t.type === 'paren') {
            if (t.text.includes('.')) { consumedEnd = t.end; hasCite = true; i++; continue; }
            // parenthèse entre une notice et sa forme (« pl. (peu usité)
            // <b>eu</b> »), ou mention qui précède une notice (« (par a long),
            // adj. ») : elle rejoint les annotations si une annotation suit ;
            // une glose sans point reste au corps
            const j = nextAnnoCandidate(i + 1);
            if (isAnnotationStart(j)) {
                consumedEnd = t.end; i++; continue;
            }
            break;
        }
        // Un « suff. » seul est le début du métalangage du suffixe, pas une
        // notice autonome : son complément reste avec lui dans le corps.
        if (t.type === 'i' && t.text.trim().toLowerCase() === 'suff.') break;
        if (t.type === 'i' && isAnnoLabel(t.text) && !isHumForm(t.text)) {
            consumedEnd = t.end; i++; inForms = FORM_NOTICE.test(t.text.trim()); lastNotice = t.text.trim();
            continue;
        }
        if (t.type === 'text') {
            // Une notice plain-text peut suivre une notice déjà consumée :
            // « <i>n. pr. géogr.</i> m. Malestroit ». La terminer ici laisse
            // la définition dans le corps, sans la réinjecter dans le titre.
            if (consumedEnd > 0) {
                const plainContinuation = t.text.match(/^(\s*)((?:f|m)\.?)(?=\s)/i);
                if (plainContinuation) {
                    consumedEnd = tokenOffset(t, plainContinuation[0].length);
                    break;
                }
            }
            const core = sepCore(t);
            const markerCoreForNotice = core.replace(/\s*[-–—]\s*$/, '');
            const plainLabels = core ? core.split(/\s+/).map(word =>
                word.replace(/^[(),;:\s]+|[(),;:\s]+$/g, '')) : [];
            const plainNotice = plainLabels.length > 0
                && plainLabels.some(label => label.toLowerCase() === 'réfl.')
                && plainLabels.every(label => ABBR.has(label.toLowerCase())
                    || /^(?:et|ou|et\/ou)$/i.test(label));
            // Les notices en texte simple (« v. réfl. », « adj. et pron. »)
            // sont reconnues par leur vocabulaire, pas par leur balisage.
            if (!ANNO_MARKER.test(markerCoreForNotice) && plainNotice) {
                consumedEnd = t.end;
                lastNotice = core;
                inForms = false;
                i++;
                continue;
            }
            // Après une notice, les deux-points introduisent l'expression qui
            // appartient au corps. Pour les notices de genre/nombre, ne pas
            // laisser inForms absorber cette expression dans le titre.
            if (consumedEnd > 0 && /^[\s:]*:[\s:]*$/.test(t.text) && lastNotice) {
                const j = nextSignificant(i + 1);
                if (j < n && (tokens[j].type === 'b' || tokens[j].type === 'i')) {
                    if (FORM_NOTICE.test(lastNotice) || inForms) {
                        consumedEnd = t.end;
                        break;
                    }
                    if (!isAnnoLabel(tokens[j].text)) {
                        consumedEnd = t.end;
                        i++;
                        continue;
                    }
                }
            }
            // Dans une série de formes, un tiret seul (éventuellement après
            // une virgule) est le séparateur de la forme suivante :
            // « pl. -<b>lherion</b>, -<b>lerion</b> ». Le consommer ici
            // empêche la deuxième forme de rester dans la définition.
            if (/^[\s,;]*[-–—][\s,;]*$/.test(t.text) && (inForms || isFormNotice(lastNotice))) {
                const j = nextSignificant(i + 1);
                if (j < n && (tokens[j].type === 'b' || tokens[j].type === 'i')
                    && /[\p{L}\p{N}]/u.test(tokens[j].text) && !isNotice(tokens[j].text)) {
                    i++;
                    continue;
                }
            }
            // « pl. id. » sans forme explicite signifie que le pluriel est
            // identique à la vedette. En revanche, « pl. <b>eu</b>, id. »
            // conserve un véritable renvoi : inForms est alors vrai.
            const identicalPlural = consumedEnd > 0 && !inForms
                && /^(pl|plur)\.?$/i.test(lastNotice)
                && t.text.match(/^[\s,;]*id\.?(?=\s*[,;:]|\s|$)/i);
            if (identicalPlural) {
                consumedEnd = tokenOffset(t, identicalPlural[0].length);
                lastNotice = 'id.';
                break;   // la définition qui suit reste intégralement dans le corps
            }
            // le tiret solidaire d'une forme (« p. -<b>seit</b> ») suit le marqueur
            const markerCore = core.replace(/\s*[-–—]\s*$/, '');
            if (ANNO_MARKER.test(markerCore)) {
                // marqueur de forme fléchie : une forme stylée le suit
                // (« pl. <b>eu</b> », « pl. (peu usité) <b>eu</b> ») ; le cas
                // d'une définition en texte simple est traité juste après
                // Les étiquettes non fléchies (v., n., a., plur., ord., etc.)
                // ne sont pas des marqueurs de forme fléchie.
                if (/^(v|n|a|plur|ord|interr|relat|rég)\.?$/i.test(markerCore)) {
                    consumedEnd = t.end;
                    lastNotice = markerCore;
                    inForms = false;
                    i++;
                    continue;
                }
                let j = nextSignificant(i + 1);
                if (j < n && tokens[j].type === 'paren') j = nextSignificant(j + 1);
                if (j < n && (tokens[j].type === 'b' || tokens[j].type === 'i')) {
                    i++; inForms = true; continue;
                }
                // « pl. » ou « p. » suivi d'une définition en texte simple :
                // le marqueur rejoint les annotations sans forme typographiée.
                if (/^(pl|p)\.$/i.test(markerCore)) {
                    consumedEnd = t.end;
                    lastNotice = markerCore;
                    inForms = false;
                    i++;
                    continue;
                }
                break;
            }
            // Dans une série fléchie, « et -forme » ou « ou -forme » est un
            // séparateur de forme, pas le début d'une définition.
            if (/^(et|ou)\s*[-–—]$/i.test(core) && (inForms || isFormNotice(lastNotice))) {
                const j = nextSignificant(i + 1);
                if (j < n && (tokens[j].type === 'b' || tokens[j].type === 'i')) {
                    i++;
                    continue;
                }
            }
            if (core === '' || /^(et|ou|et\/ou)$/i.test(core)) {
                // séparateur : consommé seulement si un élément d'annotation suit
                const j = nextSignificant(i + 1);
                if (j >= n) break;
                const nt = tokens[j];
                let ok = false;
                if (nt.type === 'i' && isAnnoLabel(nt.text)) ok = true;
                else if (nt.type === 'paren' && nt.text.includes('.')) ok = true;
                else if (nt.type === 'text' && ANNO_MARKER.test(sepCore(nt).replace(/\s*[-–—]\s*$/, ''))) ok = true;
                else if ((nt.type === 'b' || nt.type === 'i') && (inForms || isFormNotice(lastNotice)
                    || (lastNotice === 'adj.' && nt.type === 'b'))) ok = true;
                else if (isEditorMark(nt) && (consumedEnd > 0 || startsAnnotation(j + 1))) ok = true;
                if (ok) { i++; continue; }
                break;
            }
            // étiquette coupée par le style (« <i>v.</i> a. et <i>n.</i> ») :
            // un texte réduit à des abréviations grammaticales et des
            // conjonctions, suivi d'une notice, appartient aux annotations
            if (consumedEnd > 0
                && /^(?:(?:(?:a|v|n|m|f|adj|adv|prép|prep|part|pron|conj|interj|int|suff|subst|pl|sg|p|fém)\.|et|ou|et\/ou)[\s.,]*)+$/i.test(core)) {
                const j = nextSignificant(i + 1);
                if (j < n && tokens[j].type === 'i' && isAnnoLabel(tokens[j].text)) { i++; continue; }
            }
            break;   // texte de définition
        }
        // token stylé : forme fléchie si on est dans une série de formes ou
        // après une notice de genre/nombre (« f. -éz », « part. dalhet »)
        if ((t.type === 'b' || t.type === 'i') && (inForms || isFormNotice(lastNotice) || isHumForm(t.text)
            || (lastNotice === 'adj.' && t.type === 'b'))) {
            const hasFormChar = /[\p{L}\p{N}]/u.test(t.text);
            const hyphenOnly = /^[-–—]+$/.test(t.text.trim());
            // Un point, une espace ou une virgule isolés dans une balise ne
            // sont pas une forme : les conserver sans span.form vide.
            if (!hasFormChar && !hyphenOnly) {
                consumedEnd = t.end;
                i++;
                inForms = true;
                continue;
            }
            const prev = tokens[i - 1];
            const previousRange = formRanges[formRanges.length - 1];
            // « <b>poderion</b>-<i>argand</i> » et « <b>-</b><i>añneu</i> » :
            // les segments adjacents forment une seule forme.
            const directHyphen = prev && prev.type === 'text'
                && /^\s*[-–—]\s*$/.test(prev.text)
                && previousRange && previousRange.lastToken === i - 2;
            const adjacentHyphen = previousRange && previousRange.lastToken === i - 1
                && tokens[i - 1] && /^[-–—]+$/.test(tokens[i - 1].text.trim());
            if (directHyphen || adjacentHyphen) {
                previousRange.end = t.end;
                previousRange.lastToken = i;
            } else {
                // Le tiret qui précède la forme reste dans le texte d'annotation,
                // hors du span : les formes de participe conservent ainsi leur
                // indexation (« p. -<b>seit</b> »).
                formRanges.push({ start: t.start, end: t.end, lastToken: i });
            }
            consumedEnd = t.end; i++; inForms = true; continue;
        }
        break;
    }
    if (consumedEnd <= 0) return null;
    // les formes fléchies sont enveloppées d'un span.form pour pouvoir être
    // colorées en brun dans la ligne de vedette (elles sont bretonnes)
    let annotationsHtml = '';
    let pos = 0;
    for (const r of formRanges) {
        if (r.start >= consumedEnd) break;
        annotationsHtml += html.slice(pos, r.start)
            + '<span class="form">' + html.slice(r.start, r.end) + '</span>';
        pos = r.end;
    }
    annotationsHtml = (annotationsHtml + html.slice(pos, consumedEnd)).trim();
    let restHtml = html.slice(consumedEnd);
    // point résiduel d'une étiquette ou d'une citation coupée (« <i>int</i>. qui… »,
    // « (Gr.). ciron ») : il appartient à l'annotation
    if (restHtml.startsWith('.') && /(<\/i>|<\/span>|\))$/.test(annotationsHtml)) {
        annotationsHtml += '.';
        restHtml = restHtml.slice(1);
    }
    restHtml = restHtml.replace(/^[\s,;:]+/, '');
    const nounContinuation = extendNounNotice(annotationsHtml, restHtml);
    if (nounContinuation) {
        annotationsHtml = nounContinuation.annotationsHtml;
        restHtml = nounContinuation.restHtml.replace(/^[\s,;:]+/, '');
    }
    // si la définition restante commence par une coordination (« … v. n. et
    // a. p. gañnet, naître »), on ne scinde pas : un « et » orphelin en tête
    // de corps serait trompeur
    const orphanCoord = /^(?:et|ou)\s+(?:<\/?[ib]>|(?:v|n|a|adj|adv|part|pron|conj|pl|sg|p)\.)/i.test(restHtml);
    if (orphanCoord || /^(?:et|ou)\s*$/i.test(restHtml)) return null;
    return { annotationsHtml, rest: restHtml, hasCite };
}

function takeLeadingHeadMention(html) {
    const value = String(html || '');
    const start = value.search(/\S/);
    if (start < 0 || value[start] !== '(') return null;
    let depth = 0;
    for (let i = start; i < value.length; i++) {
        if (value[i] === '<') {
            const close = value.indexOf('>', i);
            if (close !== -1) { i = close; continue; }
        }
        if (value[i] === '(') depth++;
        else if (value[i] === ')' && depth > 0) {
            depth--;
            if (depth !== 0) continue;
            const mention = value.slice(start, i + 1);
            const rest = value.slice(i + 1);
            const separator = (rest.match(/^[\s,;:]*/) || [''])[0];
            const after = rest.slice(separator.length);
            const label = after.match(/^(?:<i>|<b>)([^<]+)/);
            if (label && isNotice(label[1].trim())) {
                return { mention, separator, annotationsHtml: after };
            }
            return null;
        }
    }
    return null;
}

// Rendu de la vedette et des variantes, à l'identique de l'affichage
function renderVedette(a) {
    let out = a.vedetteHtml ? a.vedetteHtml : '<b>' + a.vedette + '</b>';
    if (a.vedetteItalic) out = '<i>' + out + '</i>';
    if (a.vedetteMention) {
        const separator = a.vedetteMentionSeparator !== undefined ? a.vedetteMentionSeparator : ' ';
        out += separator + '<span class="mention">' + a.vedetteMention + '</span>';
    }
    return out;
}
function renderVariant(v) {
    const leading = v.leadingHyphen && v.parts ? v.leadingHyphen : '';
    const st = leading + (v.parts
        ? v.parts.map(p => p.italic ? '<i>' + p.text + '</i>' : '<b>' + p.text + '</b>').join(v.joiner === '' ? '' : ' ')
        : (v.italic ? '<i>' + v.text + '</i>' : '<b>' + v.text + '</b>'))
        + (v.trailingHyphen || '');
    return st;
}
function renderVariants(variants) {
    let out = '';
    variants.forEach(function (v, idx) {
        out += (v.noSep !== undefined ? v.noSep
            : (v.sep ? ' <span class="sep">' + v.sep + '</span> ' : '<span class="sep">, </span>'));
        const st = renderVariant(v);
        if (!v.mention) { out += st; return; }
        const men = '<span class="mention">' + (v.mentionHtml || v.mention) + '</span>';
        out += /^[(]/.test(v.mention) ? st + ' ' + men : men + ' ' + st;
    });
    return out;
}

// ------------------------------------------------------- fragments de saut de page
// Un article dont le corps n'est qu'une amorce pendante (« var. de », « et dev.
// voy. », « bas.-van. »…) est le début d'une entrée coupée par un saut de page :
// on le fond dans l'article qui le suit ; sa vedette devient variante, son texte
// est conservé en tête du corps de l'article d'accueil.
const FRAGMENT_BODY = /^(?:var\. de|et dev\. voy\.|b(?:as)?\.-?van\.|devant voyelle|et \(ordinairement[^)]*\)|plus souvent|m\. pl\. eu, et)\.?$/i;

function mergePageBreakFragments(articles) {
    mergePageBreakFragments.log = [];
    for (let i = articles.length - 2; i >= 0; i--) {
        const a = articles[i];
        const plain = a.body.replace(/<[^>]+>/g, '').replace(MARK_RE, '').replace(/\s+/g, ' ').trim();
        if (!FRAGMENT_BODY.test(plain)) continue;
        const next = articles[i + 1];
        if (!next) continue;
        // « var. de » à nu : nommer explicitement la cible dans le corps
        const addition = /^var\. de$/i.test(a.body.trim())
            ? a.body + ' <b>' + next.vedette + '</b>'
            : a.body;
        next.body = (addition + ' ' + next.body).replace(/^[\s,;:]+/, '');
        if (!next.variants.some(v => v.text.toLowerCase() === a.vedette.toLowerCase())) {
            next.variants.unshift({ text: a.vedette, italic: !!a.vedetteItalic });
        }
        mergePageBreakFragments.log.push(a.vedette + ' -> ' + next.vedette);
        articles.splice(i, 1);
    }
    return articles;
}

// ------------------------------------------------------- formes coordonnées
// Certains paragraphes coordonnent deux têtes sans les séparer en articles :
// « penneg, … -niged et pennek, adj. … ». L'analyse ouvre alors une vedette
// parasite et laisse le corps précédent se terminer par « et »/« ou ». On
// réunifie ces têtes avant les autres fusions, en conservant leur balisage.
function mergeCoordinatedEntries(articles) {
    const out = [];
    for (const a of articles) {
        const prev = out[out.length - 1];
        const previousPlain = prev && (prev.sourceBody || prev.body || '')
            .replace(/<[^>]+>/g, '').replace(/\u0002[^\u0002]*\u0002/g, '')
            .replace(/\s+/g, ' ').trim();
        const dangling = previousPlain && /(?:^|\s)(?:et|ou)$/i.test(previousPlain)
            && !/[;]\s*(?:et|ou)$/i.test(previousPlain)
            && !/\bid\.\s*(?:et|ou)$/i.test(previousPlain);
        // Exception explicitement validée : « mus, m. odorat, -at -ein,
        // munsat, … » ne forme pas un article de suffixe autonome.
        const musAtEin = prev && prev.vedette === 'mus' && a.vedette === '-at -ein';
        if (prev && (dangling || musAtEin) && prev.para === a.para && !SUFFIX_RE.test(a.vedette)) {
            const head = a.vedetteHtml || '<b>' + escHtml(a.vedette) + '</b>';
            const variants = a.variants && a.variants.length ? renderVariants(a.variants) : '';
            prev.body = prev.body.replace(/\s+$/, '') + ' ' + head + variants
                + (a.body ? (a.headPeriod ? ' ' : ', ') + a.body : '');
            prev.sourceBody = prev.body;
            if (!prev.aliases) prev.aliases = [];
            for (const form of [a.vedette, ...(a.variants || []).map(v => v.text)]) {
                if (form && !prev.aliases.includes(form)) prev.aliases.push(form);
            }
            mergeCoordinatedEntries.nbMerged = (mergeCoordinatedEntries.nbMerged || 0) + 1;
            continue;
        }
        out.push(a);
    }
    return out;
}

// ------------------------------------------------------- dérivés à vedette élidée
// « rond … ; -ach, f. pl. eu, rondache » : l'article « -ach » appartient à « rond ».
// Un vrai article de suffixe (« -ad, suff. d'ethniques », « -adur, m. pl. eu ») est à sa
// place alphabétique : la vedette précédente précède alphabétiquement le suffixe.

const SUFFIX_RE = /^[-–—]\s*([a-zà-ÿ’' ]+)$/;

function normVedette(v) {
    // la ponctuation finale (« ah ! », « toh ! ») ne compte pas pour la place
    // alphabétique d'une vedette
    return v.toLowerCase().replace(/^[-–—]\s*/, '').replace(/[\s!?.…»]+$/, '');
}

// Texte brut du document et position de chaque indice d'origine dans ce
// texte. Évite de retrancher et nettoyer tout le préfixe HTML pour chaque
// article de suffixe (coût quadratique sur un dictionnaire complet).
function plainTextWithOffsets(content) {
    const offsets = new Array(content.length + 1);
    const chunks = [];
    const tagRe = /<[^>]+>/g;
    let last = 0, plainLength = 0, m;
    while ((m = tagRe.exec(content)) !== null) {
        const text = content.slice(last, m.index);
        chunks.push(text);
        for (let i = last; i < m.index; i++) offsets[i] = plainLength + i - last;
        plainLength += text.length;
        for (let i = m.index; i <= tagRe.lastIndex; i++) offsets[i] = plainLength;
        last = tagRe.lastIndex;
    }
    const tail = content.slice(last);
    chunks.push(tail);
    for (let i = last; i < content.length; i++) offsets[i] = plainLength + i - last;
    offsets[content.length] = plainLength + tail.length;
    return { text: chunks.join(''), offsets };
}

function mergeSuffixEntries(articles, content) {
    const plain = plainTextWithOffsets(content);
    const out = [];
    let nbMerged = 0;
    for (let idx = 0; idx < articles.length; idx++) {
        const a = articles[idx];
        const m = a.vedette.match(SUFFIX_RE);
        const prev = out[out.length - 1];
        // vedette italique réduite au tiret seul : « <i><b>-</b></i><b>ein</b>,
        // v. a. désentraver » après « dihaud » — dérivé élidé dont la vedette
        // stylée est vide ; le corps rejoint l'article précédent (sa tête).
        if (a.vedetteItalic && /^[-–—]+$/.test(a.vedette.trim()) && prev) {
            if (!prev.aliases) prev.aliases = [];
            if (!prev.aliases.includes('ein') && /^<b>ein<\/b>/.test(a.body)) prev.aliases.push('ein');
            prev.body = prev.body.replace(/\s+$/, '') + (/\s$/.test(prev.body) ? '' : ' ') + a.body;
            nbMerged++;
            continue;
        }
        if (m && prev && !a.vedetteItalic) {
            const endings = m[1].trim().split(/\s+/);   // « -at -ein » → ['at', 'ein']
            // « > 0 » et non « >= 0 » : une égalité exacte (article « a » suivi
            // de l'article de suffixe « -a ») n'est pas une place de dérivé élidé.
            const alphabetical = endings.every(e => normVedette(prev.vedette).localeCompare(e, 'fr') > 0);
            // Un dérivé élidé peut commencer un paragraphe de continuation : le texte
            // qui précède se termine alors par une virgule (ex. « … goapér, ¶ -pour, … »).
            // Un vrai article de suffixe (« -adur, m. pl. eu ») est précédé d'une phrase finie.
            // Les balises sont retirées d'abord : « … (l’A.) ; <i><b>-ein</b></i> » se termine
            // par « ; » une fois la balise d'italique enlevée.
            const textBefore = plain.text.slice(0, plain.offsets[a.startPos])
                .replace(/[\s\u0001]+$/, '');
            // Un dérivé élidé suit une énumération inachevée : « … désossé ; -ein, v. a. … »
            // ou « … goapér, ¶ -pour, … ». Un vrai article de suffixe est précédé d'une phrase finie.
            const continuation = /[;,]\s*$/.test(textBefore);
            // « … ; id. et <b>-ein</b>, v. a. … » : le suffixe renvoie aux vedettes
            // de l'article précédent (« id. » = idem)
            const idRef = /(^|[\s\u0001])id\.\s*(et|,)?\s*$/i.test(textBefore);
            // Un dérivé hors de sa place alphabétique : « fenestr … fenêtre. -ig, f. pl.
            // eu, petite fenêtre. » — un vrai article de suffixe se trouve à sa place
            // alphabétique, donc l'article qui suit lui est postérieur ; si l'article
            // suivant précède alphabétiquement le suffixe, le suffixe est un dérivé élidé.
            const next = articles[idx + 1];
            // Un vrai article de suffixe décrit le morphème (métalangage) : « adj. de
            // -anté », « dim. de -ant », « noms d'agent »… Un dérivé élidé porte une
            // définition concrète (« petite fenêtre »).
            const SUFFIX_META = /suff|dim\.|noms |nom de|marquant|indiquant|tir[ée]s|d[ée]riv|radica|infinitif|pers\.|pron\.|exprimant|abstrait|d[’']agent|ethnique|pl[ée]nitude|possession|superlatif|imp[ée]r\.|indic\.|participe|pluriel|f[ée]minin|lieu :|action de|r[ée]sultat|collectif/i;
            const metaSuffix = SUFFIX_META.test(a.body.replace(/<[^>]+>/g, ''));
            const misplaced = next && !continuation && !idRef && !metaSuffix
                && normVedette(next.vedette).localeCompare(endings[0], 'fr') < 0;
            const previousSplit = splitAnnotations(prev.body);
            const previousPlain = previousSplit
                ? previousSplit.annotationsHtml.replace(/<\/?sup>/g, '').replace(/<[^>]+>/g, ' ')
                : '';
            const pluralAnnotationOnly = previousSplit && !previousSplit.rest && !previousSplit.hasCite
                && /(?:^|\s)pl\./i.test(previousPlain);
            const pluralContinuation = pluralAnnotationOnly && misplaced;
            const beforeVisible = plain.text.slice(0, plain.offsets[a.startPos])
                .replace(/\u0002[^\u0002]*\u0002/g, '')
                .replace(/\u0006[^\u0006]*\u0006/g, '')
                .replace(/[^\S\u0001]+/g, ' ')
                .replace(/^[^\S\u0001]+|[^\S\u0001]+$/g, '');
            const previousParagraph = beforeVisible.replace(/[\s\u0001]+$/, '').split('\u0001').pop() || '';
            const previousClosed = /[.!?][)\]»”'’]*$/.test(previousParagraph);
            const autonomous = a.para > prev.para && previousClosed && !continuation && !idRef
                && !pluralContinuation;
            const shouldMerge = !autonomous && (alphabetical || continuation || idRef || misplaced);
            mergeSuffixEntries.suffixAudit = mergeSuffixEntries.suffixAudit || [];
            mergeSuffixEntries.suffixAudit.push((shouldMerge ? '[FUSIONNÉ] ' : '[GARDÉ]   ') + a.vedette + '  «…' + textBefore.slice(-30) + '»  corps: ' + a.body.replace(/<[^>]+>/g, '').slice(0, 50));
            // Un suffixe autonome commence un nouveau paragraphe après une
            // phrase close. Les dérivés élidés dans le paragraphe restent fusionnés.
            if (shouldMerge) {
                if (!alphabetical) {
                    mergeSuffixEntries.continuationMerges = mergeSuffixEntries.continuationMerges || [];
                    mergeSuffixEntries.continuationMerges.push(prev.vedette + ' + ' + a.vedette
                        + ' [' + (continuation ? 'énumération' : (idRef ? 'id.' : 'hors place')) + '] :: ' + a.body.replace(/<[^>]+>/g, '').slice(0, 60));
                }
                // dérivé élidé : fusion dans l'article précédent
                const sep = /\s$/.test(prev.body) ? '' : ' ';
                const vhtml = (a.variants || []).map(v => {
                    const st = (v.sep ? v.sep + ' ' : '') + renderVariant(v);
                    if (!v.mention) return st;
                    const mention = v.mentionHtml || v.mention;
                    return /^[(]/.test(v.mention) ? st + ' ' + mention : mention + ' ' + st;
                }).join(', ');
                prev.body += sep + (a.vedetteItalic ? '<i>' + a.vedette + '</i>' : '<b>' + a.vedette + '</b>')
                    + (vhtml ? ', ' + vhtml : '')
                    + (a.body ? ', ' + a.body : '');
                if (!prev.aliases) prev.aliases = [];
                if (pluralContinuation) {
                    for (const form of [a.vedette, ...(a.variants || []).map(v => v.text)]) {
                        if (!prev.aliases.includes(form)) prev.aliases.push(form);
                    }
                } else {
                    for (const b of [prev.vedette, ...(prev.variants || []).map(v => v.text)]) {
                        for (const e of endings) {
                            const full = b.replace(/[-–—]+$/, '') + e;
                            if (!prev.aliases.includes(full)) prev.aliases.push(full);
                        }
                    }
                }
                mergeSuffixEntries.allMerges = mergeSuffixEntries.allMerges || [];
                mergeSuffixEntries.allMerges.push(prev.vedette + ' + ' + a.vedette + '  ::  ' + a.body.replace(/<[^>]+>/g, '').slice(0, 70));
                nbMerged++;
                continue;
            }
        }
        out.push(a);
    }
    mergeSuffixEntries.nbMerged = nbMerged;
    return out;
}

// Après « id., -ein, v. a. », la forme complète qui suit (par exemple
// « diskourrein ») est le développement du dérivé élidé, pas un nouvel
// article. On la fusionne avec l'article de base et on conserve sa forme
// dans les alias, comme pour les autres dérivés élidés.
function mergeElidedIdContinuations(articles) {
    const out = [];
    for (const a of articles) {
        const prev = out[out.length - 1];
        const tail = prev && prev.body.match(
            /id\.\s*,\s*<b>[-–—][^<]+<\/b>,\s*<i>([^<]+)<\/i>\s*$/i);
        if (prev && tail && !a.headPeriod && !/^[-–—]/.test(a.vedette.trim())
            && a.para === prev.para && isNotice(tail[1])) {
            const vhtml = (a.variants || []).map(v => {
                const st = (v.sep ? v.sep + ' ' : '') + renderVariant(v);
                if (!v.mention) return st;
                const mention = v.mentionHtml || v.mention;
                return /^[(]/.test(v.mention) ? st + ' ' + mention : mention + ' ' + st;
            }).join(', ');
            prev.body = prev.body.replace(/\s+$/, '') + ' '
                + (a.vedetteItalic ? '<i>' + a.vedette + '</i>' : '<b>' + a.vedette + '</b>')
                + (vhtml ? ', ' + vhtml : '') + ', ' + a.body.replace(/^[\s,;:]+/, '');
            if (!prev.aliases) prev.aliases = [];
            for (const form of [a.vedette, ...(a.variants || []).map(v => v.text), ...(a.aliases || [])]) {
                if (!prev.aliases.includes(form)) prev.aliases.push(form);
            }
            continue;
        }
        out.push(a);
    }
    return out;
}

// ------------------------------------------------------- articles « id. » sans définition
// « Sauz …, l’Angleterre ; ¶ Sauz, id., m. (l’A.) » ou « kahadel… ; kahaden, f. pl. -nneu,
// id. ; » : un article dont la définition se réduit à « id. » (la notice grammaticale et
// d’éventuelles formes fléchies peuvent précéder) est incompréhensible seul : il est
// fondu dans l’article précédent, sauf si le point suit directement la vedette
// (« X. id. ») : cet article autonome est conservé pour une redirection.

// Formes fléchies très courtes admises hors contexte (« pl. eu, id. »)
const FLEXED_SHORT = new Set(['eu', 'ed', 'ieu', 'on', 'ion', 'iou', 'i', 'en', 'et', 'ou']);

function isIdOnlyBody(plain) {
    if (!/(^|[,\s;])id\.?(?=$|[,\s;])/i.test(plain)) return false;
    const rest = plain.replace(/\([^)]{1,15}\)/g, ' ');   // sources entre parenthèses
    const toks = rest.split(/[\s,;:]+/).filter(Boolean);
    let seenId = false;
    let afterPl = false;   // le token précédent est « pl. » ou « sg. »
    for (const t of toks) {
        const core = t.toLowerCase();
        if (core === 'id' || core === 'id.') { seenId = true; afterPl = false; continue; }
        if (ABBR.has(core)) { afterPl = /^(pl|sg)\.?$/.test(core); continue; }
        if (/^[-–—][a-zà-ÿ’']{1,12}$/.test(core)) { afterPl = false; continue; } // fléchi élidé (-nneu…)
        if (FLEXED_SHORT.has(core)) { afterPl = false; continue; }               // fléchi court (eu, ed…)
        if (afterPl) { afterPl = false; continue; }                              // fléchi plein après « pl. » (morbrenni)
        return false;                                                            // vrai mot de définition
    }
    return seenId;
}

function mergeIdEntries(articles) {
    const out = [];
    let nbMerged = 0;
    for (const a of articles) {
        const prev = out[out.length - 1];
        const plain = a.body.replace(/<[^>]+>/g, '').replace(MARK_RE, '').trim();
        if (prev && !a.headPeriod && !a.idLead && isIdOnlyBody(plain)) {
            mergeIdEntries.log = mergeIdEntries.log || [];
            mergeIdEntries.log.push(prev.vedette + ' + ' + a.vedette + ' :: ' + plain.slice(0, 60));
            const vhtml = (a.variants || []).map(v => {
                    const st = (v.sep ? v.sep + ' ' : '') + renderVariant(v);
                    if (!v.mention) return st;
                    const mention = v.mentionHtml || v.mention;
                    return /^[(]/.test(v.mention) ? st + ' ' + mention : mention + ' ' + st;
                }).join(', ');
            const sameHead = a.vedette.toLowerCase() === prev.vedette.toLowerCase() && !vhtml;
            prev.body = prev.body.replace(/[\s,;:]+$/, '');
            if (!sameHead) prev.body += '; ' + (a.vedetteItalic ? '<i>' + a.vedette + '</i>' : '<b>' + a.vedette + '</b>') + (vhtml ? ', ' + vhtml : '');
            prev.body += ', ' + a.body.replace(/^[\s,;:]+/, '');
            if (!prev.aliases) prev.aliases = [];
            for (const f of [a.vedette, ...(a.variants || []).map(v => v.text)]) {
                if (!prev.aliases.includes(f)) prev.aliases.push(f);
            }
            nbMerged++;
            continue;
        }
        out.push(a);
    }
    mergeIdEntries.nbMerged = nbMerged;
    return out;
}

// ------------------------------------------------------------------ vérifications

function check(articles, term) {
    const t = term.toLowerCase();
    return articles.filter(a =>
        a.vedette.toLowerCase() === t ||
        (a.variants || []).some(v => v.text.toLowerCase() === t) ||
        a.vedette.toLowerCase().startsWith(t)
    ).slice(0, 2);
}

// ------------------------------------------------------------------ HTML

function trimHeadTerminalComma(html) {
    return String(html || '')
        .replace(/<i>([^<]*?),\s*<\/i>((?:<\/span>|\s)*)$/, (whole, text, tail) =>
            (text.trim() ? '<i>' + text + '</i>' : '') + tail);
}

function trimHeadTerminalCommas(articles) {
    for (const a of articles) {
        const headBefore = a.headHtml, annotationsBefore = a.annotationsHtml;
        a.headHtml = trimHeadTerminalComma(a.headHtml);
        if (a.annotationsHtml) a.annotationsHtml = trimHeadTerminalComma(a.annotationsHtml);
        if (a.annotationsPlain && (a.headHtml !== headBefore || a.annotationsHtml !== annotationsBefore)) {
            a.annotationsPlain = a.annotationsPlain.replace(/,\s*$/, '');
        }
    }
}

function generateHTML(articles, notes) {
    trimHeadTerminalCommas(articles);
    prepareHeadForms(articles);
    // annotations « skrid orin » : le texte d'origine corrigé par F. Louis est
    // entre crochets avec la marque « so » (« ouf ![ouf ! so] ») — rendu en
    // bulle discrète, visible au survol, au focus ou au toucher
    const SO_RE = /\[((?:[^\[\]])*?)\s*so\s*\]/g;

    // passage masqué de l'ODT (étiquette « Littré », [sic]…) : même
    // présentation que les corrections — astérisque, texte au survol
    const mskHtml = s => s.replace(/\u0006([^\u0006]*)\u0006/g, function(m, txt) {
        return '<span class="so msk" tabindex="0"><span class="so-m">*</span>'
             + '<span class="so-tip">' + txt.trim() + '</span></span>';
    });
    const soHtml = s => s.replace(SO_RE, function(m, inner) {
        return '<span class="so" tabindex="0"><span class="so-m">*</span>'
             + '<span class="so-tip"><i>skrid orin</i> : ' + inner.trim() + '</span></span>';
    });
    // un passage masqué est traité en entier : s'il contient lui-même une
    // correction « […] so », il ne faut pas produire des bulles imbriquées
    const editorHtml = s => s.split(/(\u0006[^\u0006]*\u0006)/)
        .map(part => part.charAt(0) === '\u0006' ? mskHtml(part) : soHtml(part))
        .join('').replace(/\u0006/g, '');

    // URL des notes rendues cliquables ; la ponctuation fermante (« ) », « ] »,
    // « . », « , »…) reste hors du lien
    const linkifyUrls = s => s.replace(/(https?:\/\/|www\.)[^\s<>"']+/g, function(m) {
        let url = m, trail = '';
        const tm = m.match(/[)\].,;:!?»…]+$/);
        if (tm) { trail = tm[0]; url = m.slice(0, m.length - trail.length); }
        if (!url) return m;
        const href = url.startsWith('www.') ? 'http://' + url : url;
        return '<a href="' + href + '" target="_blank" rel="noopener">' + url + '</a>' + trail;
    });

    // notes de bas de page : l'ancre \u0002N\u0002 (posée par clean_odt.py à la
    // position exacte) devient un appel de note en bulle ; les notes sans ancre
    // (paragraphe non émis) sont rattachées par leur contexte de vedette
    const byCit = new Map((notes || []).map(n => [String(n.cit), n.html]));
    const used = new Set();
    for (const a of articles) {
        let m;
        const re = /\u0002([^\u0002]+)\u0002/g;
        while ((m = re.exec(a.body)) !== null) used.add(m[1]);
    }
    let orphans = 0;
    if (notes) {
        for (const n of notes) {
            const cit = String(n.cit);
            if (used.has(cit)) continue;
            const ctx = String(n.contexte || '').toLowerCase().trim();
            const host = ctx && articles.find(a => a.vedette.toLowerCase().trim() === ctx);
            if (host) {
                host.body = host.body.replace(/\s+$/, '') + '\u0002' + cit + '\u0002';
                used.add(cit);
            } else {
                orphans++;
            }
        }
        if (orphans) console.log(`Notes sans ancre ni contexte retrouvé : ${orphans}`);
    }
    // Un rattachement de note peut ajouter un appel après la ponctuation.
    normalizeFinalPunctuation(articles);
    const entries = articles.map((a, i) => {
        // notes de bas de page : renumérotées par article — l'ordre des appels
        // définit 1, 2, 3… ; le contenu reste associé à la citation d'origine
        // (clé byCit) ; les marqueurs \u0002cit\u0002 deviennent des appels
        // <sup class="fn"> pointant vers le bloc de notes de l'article
        const numMap = new Map();
        let nn = 0;
        let body = a.body.replace(/\u0002([^\u0002]+)\u0002/g, (m, cit) => {
            if (!numMap.has(cit)) numMap.set(cit, ++nn);
            return '\u0003' + numMap.get(cit) + '\u0003';
        });
        const noteItems = [];
        for (const [cit, n] of numMap) {
            let inner = byCit.get(cit) || '';
            const indexInner = inner;
            // note à plusieurs paragraphes (note de l'annotateur insérée
            // avant la note d'origine) : un retour à la ligne entre eux
            inner = inner.replace(/\u0005/g, '<br>');
            inner = inner.replace(/\u0002([^\u0002]+)\u0002/g, (mm, c2) =>
                ' <sup>(' + c2 + ')</sup>');   // note imbriquée : renvoi simple
            inner = editorHtml(inner);
            inner = linkifyUrls(inner);
            noteItems.push({ n: n, html: inner, plain: indexPlainText(indexInner) });
        }
        body = body.replace(/\u0003(\d+)\u0003/g,
            '<sup class="fn" tabindex="0" data-n="$1">$1</sup>');
        // bloc de notes, visible d'office en fin d'article
        const notesHtml = noteItems.map(it =>
            '<div class="note" data-n="' + it.n + '"><span class="n-n">' + it.n + '</span>'
            + it.html + '</div>').join('');
        const notesPlain = noteItems.map(it => it.plain).join(' ');

        body = editorHtml(body);
        const heads = [a.vedette, ...(a.variants || []).map(v => v.text), ...(a.aliases || []).map(String)]
            .map(h => String(h).toLowerCase());
        const boldSegs = [];
        const rb = /<b>([\s\S]*?)<\/b>/g;
        let mb;
        while ((mb = rb.exec(a.body)) !== null) {
            boldSegs.push(indexPlainText(mb[1]));
        }
        const searchFields = searchIndexFields(a);
        return {
            id: i,
            vedette: a.vedette,
            vedetteItalic: !!a.vedetteItalic,
            vedetteHtml: a.vedetteHtml || '',
            vedetteMention: a.vedetteMention || '',
            variants: a.variants || [],
            // ligne de vedette complète (vedette, variantes, annotations) :
            // l'ordre et le style de la source sont conservés
            headHtml: editorHtml(a.headHtml || ''),
            headForms: a.headForms || [],
            annotationsPlain: searchFields.annotationsPlain,
            body,
            notesHtml,
            notesPlain,
            // redirection cliquable pour les articles réduits à « id. »/« etc. »
            redirectHtml: a.redirectHtml || '',
            heads: heads,
            boldSegs: boldSegs,
            // L'index est calculé sur le corps original, ancres de notes
            // exclues ; les mentions grammaticales sont indexées dans
            // annotationsPlain et les autres restent dans plain.
            plain: searchFields.plain
        };
    });

    const data = JSON.stringify(entries).replace(/<\//g, '<\\/');
    generateHTML.lastEntries = entries;

    return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Dictionnaire breton-français du dialecte de Vannes — Émile Ernault (1904)</title>
<style>
    body { font-family: Georgia, serif; max-width: 900px; margin: 0 auto; padding: 20px;
           background-color: #f8f5e8; color: #333; }
    h1 { color: #8B4513; text-align: center; border-bottom: 2px solid #8B4513; padding-bottom: 10px;
        font-size: 1.4em; }
    h1 .auteur { display: block; font-size: 0.72em; font-weight: normal; margin-top: 6px; }
    .search-box { margin: 20px 0; text-align: center; }
    /* champ + bouton côte à côte sur grand écran, bouton en dessous avec un
       espace vertical sur petit écran (le champ ne dépasse jamais la largeur) */
    .search-box form { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
    .search-box input[type="text"] { padding: 8px 12px; font-size: 16px;
        flex: 1 1 200px; min-width: 0; max-width: 320px; box-sizing: border-box;
        border: 2px solid #8B4513; border-radius: 4px; }
    .search-box button { padding: 8px 20px; font-size: 16px; background-color: #8B4513; color: white;
        border: none; border-radius: 4px; cursor: pointer; flex: 0 0 auto; }
    .entry { margin-bottom: 15px; padding: 10px; background-color: white;
        border-left: 4px solid #8B4513; border-radius: 0 4px 4px 0; }
    /* la ligne de vedette est en graisse normale : seul le gras d'origine
       (éléments <b>) est gras ; les segments italiques (bas-vannetais) et les
       conjonctions restent en maigre, comme dans la source */
    .vedette { font-weight: normal; font-size: 1.1em; color: #8B4513; margin-bottom: 5px; }
    .vedette b { font-weight: bold; }
    .vedette i { color: #8B4513; }
    /* la ligne de vedette distingue le breton (brun) de ce qui ne l'est pas
       (gris) : virgules et conjonctions, notices grammaticales, mentions */
    .vedette .sep, .vedette .mention { color: #8a8a8a; }
    .vedette .mention { font-weight: normal; }
    .vedette .mention i, .vedette .mention b, .vedette .mention .form { color: #8B4513; }
    /* annotations de la ligne de vedette : notices en gris, formes fléchies
       bretonnes en brun, le tout plus petit que les mots de la vedette */
    .vedette .anno { font-size: .82em; color: #8a8a8a; }
    .vedette .anno i { color: inherit; }
    .vedette .anno b, .vedette .anno .form, .vedette .anno .form i { color: #8B4513; }
    .body { margin-left: 10px; line-height: 1.5; }
    .body b, .body strong { color: #8B4513; }
    mark { background-color: #ffe28a; padding: 0 1px; }
    a { color: #8B4513; }
    a:hover { text-decoration: none; }
    .no-results { text-align: center; color: #666; font-style: italic; margin-top: 20px; }
    .stats { text-align: center; color: #666; font-size: 0.9em; margin-top: 20px; }
    /* couleur de la bordure = zone de l'article où se trouve le résultat ;
       intensité décroissante avec la spécificité : vedette (brun fort,
       la couleur des vedettes) > forme en gras (brun moyen) > corps (gris neutre) */
    .zone-head { border-left-color: #4e2a0e; }
    .zone-bold { border-left-color: #b98a5d; }
    .zone-body { border-left-color: #a8a8a8; }
    .zone-anno { border-left-color: #c9b8a3; }
    /* notes : priorité de recherche la plus basse, liseré plus pâle encore */
    .zone-notes { border-left-color: #d6d6d6; }
    /* annotations « skrid orin » : astérisque discret, bulle au survol/focus/toucher */
    .so { position: relative; }
    .so-m { color: #b98a5d; font-size: .72em; vertical-align: super; cursor: help; }
    .so-tip { display: none; position: absolute; left: 0; bottom: 130%; z-index: 10;
        background: #fffbe8; border: 1px solid #b98a5d; border-radius: 4px;
        padding: 4px 8px; font-size: .85em; font-style: normal; color: #4e2a0e;
        width: max-content; max-width: 280px; box-shadow: 0 2px 6px rgba(0,0,0,.25); }
    .so:hover .so-tip, .so:focus .so-tip, .so.open .so-tip { display: block; }
    .so:focus { outline: none; }
    .so:focus .so-m, .so.open .so-m { text-decoration: underline; }
    /* passage masqué (étiquette de source, [sic]) : astérisque gris,
       même bulle que les corrections */
    .msk .so-m { color: #888; }
    /* appel de note : exposant renvoyant au bloc de notes de l'article */
    .fn { color: #8B4513; cursor: pointer; font-size: .68em; padding: 0 1px; }
    .fn:hover, .fn:focus { text-decoration: underline; }
    .fn:focus { outline: none; }
    /* bloc de notes, visible d'office en fin d'article, police réduite */
    .notes { margin-top: 6px; padding-top: 4px; border-top: 1px dotted #c9b8a0;
        font-size: .85em; color: #555; line-height: 1.4; }
    .notes a { color: #8B4513; }
    .note { margin: 2px 0; transition: background .4s; }
    .note.hl { background: #ffe9b3; transition: none; }
    .n-n { color: #8B4513; font-weight: bold; margin-right: 4px; }
    .note b { color: #8B4513; }
    /* redirection d'un article réduit à « id. »/« etc. » : discret, sous le corps */
    .redirect { margin: 4px 0 0 10px; font-size: .85em; color: #666; }
    .redirect a { color: #8B4513; }
</style>
</head>
<body>
<h1>Dictionnaire breton-français du dialecte de Vannes<span class="auteur">par Émile Ernault (1904)</span></h1>
<div class="search-box">
    <form id="searchForm">
        <input type="text" id="inputTextArea" placeholder="Entrez un terme..." autofocus>
        <button type="submit">Rechercher</button>
    </form>
</div>
<div id="results"></div>
<script>
const entries = ${data};

const PAGE = 50;
let lastResults = [], shown = 0, currentTerm = '', termShown = '';
const ENDINGS = /^(ed|eu|ieu|on|ion|iou|ez)$/;

// caractère de mot (Unicode) ; le tiret n'en fait pas partie (« Roan-doar »)
function isWordChar(c) { return /[\\p{L}\\p{N}’']/u.test(c); }

// Index de recherche : casse, accents et espaces insécables sont normalisés.
// Les tableaux starts/ends conservent la correspondance avec le texte d'origine
// pour que le surlignage retrouve les caractères accentués du document.
function foldWithMap(value) {
    let text = '', starts = [], ends = [], offset = 0;
    for (const ch of String(value || '')) {
        const start = offset;
        offset += ch.length;
        let folded = ch.toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '')
            .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/ø/g, 'o')
            .replace(/đ/g, 'd').replace(/ł/g, 'l')
            .replace(/'/g, '’').replace(/\\u00a0/g, ' ');
        for (let j = 0; j < folded.length; j++) {
            text += folded.charAt(j);
            starts.push(start);
            ends.push(offset - 1);
        }
    }
    return { text: text, starts: starts, ends: ends };
}
function fold(value) { return foldWithMap(value).text; }

// Forme de comparaison qui conserve les accents. La casse, les apostrophes
// dactylographiques et les espaces insécables sont normalisés, comme dans
// fold(), mais deux graphies différentes ne sont plus confondues.
function normalizeExact(value) {
    return String(value || '').toLowerCase().replace(/'/g, '’')
        .split(String.fromCharCode(160)).join(' ').normalize('NFC');
}

// Occurrence en mot entier, avec indication si elle est entre parenthèses.
// Une occurrence hors parenthèses est privilégiée ; si toutes les occurrences
// en mot entier sont parenthésiques, la première est retournée avec le marqueur.
// Le parcours du texte est linéaire, même pour les termes très fréquents.
function findWordMatch(low, term) {
    let firstWhole = -1, firstWholeParen = false;
    let depth = 0, cursor = 0;
    let i = low.indexOf(term);
    while (i !== -1) {
        for (; cursor < i; cursor++) {
            if (low[cursor] === '(') depth++;
            else if (low[cursor] === ')' && depth > 0) depth--;
        }
        const before = i > 0 ? low[i - 1] : ' ';
        const after = i + term.length < low.length ? low[i + term.length] : ' ';
        if (!isWordChar(before) && !isWordChar(after)) {
            if (firstWhole === -1) {
                firstWhole = i;
                firstWholeParen = depth > 0;
            }
            if (depth === 0) return { pos: firstWhole, parenthesized: false };
        }
        i = low.indexOf(term, i + 1);
    }
    return firstWhole === -1 ? null : { pos: firstWhole, parenthesized: firstWholeParen };
}

// position d'une occurrence en mot entier (\b est resté ASCII : il ignore les accents)
function findWord(low, term) {
    const match = findWordMatch(low, term);
    return match ? match.pos : -1;
}

// wholeOnly : l'article a été trouvé par mot complet — on ne surligne que les
// occurrences en mot entier. Sinon (préfixe de vedette, correspondance interne),
// l'occurrence détectée est une partie de mot : on surligne toutes les
// occurrences, même à l'intérieur d'un mot.
function highlight(html, term, wholeOnly) {
    if (!term) return html;
    // découper en balises et segments de texte : une balise ne doit jamais
    // être coupée en deux (la regex précédente pouvait démarrer à l'intérieur
    // d'une balise et la corrompre, affichant « <b> » en clair)
    return html.split(/(<[^>]*>)/g).map(function(part) {
        if (part.charAt(0) === '<') return part;   // balise : inchangée
        const folded = foldWithMap(part), low = folded.text;
        let out = '', i = 0, idx = low.indexOf(term);
        while (idx !== -1) {
            const before = idx > 0 ? low[idx - 1] : ' ';
            const after = idx + term.length < low.length ? low[idx + term.length] : ' ';
            if (!wholeOnly || (!isWordChar(before) && !isWordChar(after))) {
                const start = folded.starts[idx];
                const end = folded.ends[idx + term.length - 1] + 1;
                out += part.slice(i, start) + '<mark>' + part.slice(start, end) + '</mark>';
                i = end;
            }
            idx = low.indexOf(term, idx + 1);
        }
        return out + part.slice(i);
    }).join('');
}

// Précalcul des index normalisés : la recherche reste instantanée sur le
// dictionnaire complet, y compris pour les notes et les annotations.
for (const e of entries) {
    e._heads = (e.heads || []).map(fold);
    e._headForms = (e.headForms || []).map(fold);
    e._boldSegs = (e.boldSegs || []).map(fold);
    e._plain = fold(e.plain);
    e._annotationsPlain = fold(e.annotationsPlain);
    e._notesPlain = fold(e.notesPlain);
    e._headsExact = (e.heads || []).map(normalizeExact);
    e._headFormsExact = (e.headForms || []).map(normalizeExact);
    e._boldSegsExact = (e.boldSegs || []).map(normalizeExact);
    e._plainExact = normalizeExact(e.plain);
    e._annotationsPlainExact = normalizeExact(e.annotationsPlain);
    e._notesPlainExact = normalizeExact(e.notesPlain);
    e._headText = fold((e.vedette || '') + ' '
        + (e.variants || []).map(function(v) { return v.text; }).join(' ') + ' '
        + (e.headForms || []).join(' '));
}

// Classement : d'abord les correspondances dont les accents sont exactement
// ceux de la saisie, puis 1° vedette/variante/alias égale au terme (100) ; 1° bis mot complet
// dans une vedette composée ou une forme de titre (95) ; mot complet en gras dans
// le corps, hors terminaisons (90) ; mot complet dans le corps, bonifié s'il est
// proche du début (75/70), ou entre parenthèses (66) ; préfixe de vedette ou de forme de titre (65) ;
// correspondance interne vedette (60) ; correspondance interne corps (30) ;
// annotation de la ligne de vedette (25) ; correspondance dans les notes (20).
// Critère secondaire : densité du terme (occurrences rapportées à la longueur
// de la zone où le mot est trouvé : vedette pour une correspondance de tête,
// notes pour une correspondance de note, corps sinon), puis ordre alphabétique.
function search() {
    // Le terme affiché conserve la saisie ; seule la forme normalisée sert à
    // la correspondance (apostrophes, accents, casse et espaces insécables).
    const typed = document.getElementById('inputTextArea').value.trim().toLowerCase().replace(/'/g, '’');
    termShown = typed;
    currentTerm = fold(typed);
    const exactTerm = normalizeExact(typed);
    if (!currentTerm) { lastResults = []; shown = 0; document.getElementById('results').innerHTML = ''; return; }
    const scored = [];
    for (const e of entries) {
        let sc = 0;
        for (const h of e._heads) { if (h === currentTerm) { sc = 100; break; } }
        const titleHeads = e._heads.concat(e._headForms);
        // mot entier dans une vedette composée (« bara » dans « digreùen er bara »)
        // ou dans une forme de titre (« taulet » chez taulein) : un cran sous la
        // vedette exacte, sinon la densité le porterait au-dessus
        if (!sc) for (const h of titleHeads) { if (findWord(h, currentTerm) !== -1) { sc = 95; break; } }
        if (!sc) for (const seg of e._boldSegs) {
            if (!seg || seg.charAt(0) === '-' || seg.length <= 2 || ENDINGS.test(seg)) continue;
            if (findWord(seg, currentTerm) !== -1) { sc = 90; break; }
        }
        // Une occurrence en mot entier du corps doit précéder un simple préfixe
        // de titre ; les scores 75/70 sont donc supérieurs au préfixe (65).
        // Si la seule occurrence en mot entier est entre parenthèses, on la
        // dépriorise (66), mais elle reste au-dessus d'une partie de mot.
        if (!sc) {
            const match = findWordMatch(e._plain, currentTerm);
            if (match) sc = match.parenthesized ? 66 : (match.pos < 100 ? 75 : 70);
        }
        if (!sc) for (const h of titleHeads) { if (h.startsWith(currentTerm) && h.length > currentTerm.length) { sc = 65; break; } }
        if (!sc) for (const h of titleHeads) { if (h.indexOf(currentTerm) !== -1) { sc = 60; break; } }
        if (!sc && e._plain.indexOf(currentTerm) !== -1) sc = 30;
        if (!sc && e._annotationsPlain.indexOf(currentTerm) !== -1) sc = 25;
        if (!sc && e._notesPlain.indexOf(currentTerm) !== -1) sc = 20;
        // L'indicateur exact porte sur la zone qui a produit le score. Il
        // permet de réserver les équivalences sans accents à un rang
        // subsidiaire, sans perdre le surlignage du texte d'origine.
        let exact = false;
        const exactTitleHeads = e._headsExact.concat(e._headFormsExact);
        if (sc === 100) exact = e._headsExact.some(h => h === exactTerm);
        else if (sc === 95) exact = exactTitleHeads.some(h => findWord(h, exactTerm) !== -1);
        else if (sc === 90) exact = e._boldSegsExact.some(seg => seg
            && seg.charAt(0) !== '-' && seg.length > 2 && !ENDINGS.test(seg)
            && findWord(seg, exactTerm) !== -1);
        else if (sc === 75 || sc === 70 || sc === 66) exact = !!findWordMatch(e._plainExact, exactTerm);
        else if (sc === 65) exact = exactTitleHeads.some(h => h.startsWith(exactTerm) && h.length > exactTerm.length);
        else if (sc === 60) exact = exactTitleHeads.some(h => h.indexOf(exactTerm) !== -1);
        else if (sc === 30) exact = e._plainExact.indexOf(exactTerm) !== -1;
        else if (sc === 25) exact = e._annotationsPlainExact.indexOf(exactTerm) !== -1;
        else if (sc === 20) exact = e._notesPlainExact.indexOf(exactTerm) !== -1;
        if (sc) {
            const zone = (sc === 100 || sc === 95 || sc === 65 || sc === 60) ? 'head'
                : (sc === 90 ? 'bold' : (sc === 25 ? 'anno' : (sc === 20 ? 'notes' : 'body')));
            // mot complet (vedette, gras, corps, annotation) ou partie de mot
            // (préfixe de vedette, correspondance interne) : détermine le mode
            // de surlignage
            const whole = (sc === 100 || sc === 95 || sc === 90 || sc === 75 || sc === 70 || sc === 66)
                || (sc === 25 && findWord(e._annotationsPlain, currentTerm) !== -1);
            // critère secondaire de tri : densité du terme (occurrences rapportées
            // à la longueur de la zone où le mot est trouvé) — vedette et variantes
            // pour une correspondance de tête, corps de l'article pour les autres
            let densSrc;
            if (zone === 'head') densSrc = e._headText;
            else if (zone === 'notes') densSrc = e._notesPlain;
            else if (zone === 'anno') densSrc = e._annotationsPlain;
            else densSrc = e._plain;
            let occ = 0, p = densSrc.indexOf(currentTerm);
            while (p !== -1) { occ++; p = densSrc.indexOf(currentTerm, p + 1); }
            scored.push({ e: e, sc: sc, zone: zone, whole: whole, dens: occ / (densSrc.length || 1), exact: exact });
        }
    }
    scored.sort(function(a, b) {
        // Une graphie avec les accents demandés est prioritaire ; les
        // correspondances seulement obtenues en pliant les accents restent
        // disponibles, mais sont présentées comme un repli.
        if (b.exact !== a.exact) return b.exact ? 1 : -1;
        if (b.sc !== a.sc) return b.sc - a.sc;
        if (b.dens !== a.dens) return b.dens - a.dens;
        return a.e.vedette.localeCompare(b.e.vedette, 'fr');
    });
    lastResults = scored;
    shown = Math.min(PAGE, scored.length);
    renderResults();
}

function scrollToTop() {
    if (typeof window !== 'undefined' && window.scrollTo) {
        window.scrollTo(0, 0);
    } else if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.scrollTop = 0;
        if (document.body) document.body.scrollTop = 0;
    }
}

function renderResults() {
    const out = document.getElementById('results');
    if (!lastResults.length) { out.innerHTML = '<div class="no-results">Aucun résultat trouvé</div>'; return; }
    let html = '';
    if (lastResults.length > 1) {
        html += '<div class="stats">' + lastResults.length + ' résultats pour « ' + termShown + ' »</div>';
    }
    for (const s of lastResults.slice(0, shown)) {
        html += '<div class="entry zone-' + s.zone + '"><div class="vedette">'
             + highlight(s.e.headHtml, currentTerm, s.whole) + '</div>'
             + '<div class="body">' + highlight(s.e.body, currentTerm, s.whole) + '</div>'
             + (s.e.redirectHtml ? '<div class="redirect">' + s.e.redirectHtml + '</div>' : '')
             + (s.e.notesHtml
                 ? '<div class="notes">' + highlight(s.e.notesHtml, currentTerm, s.whole) + '</div>'
                 : '')
             + '</div>';
    }
    if (shown < lastResults.length) {
        html += '<div style="text-align:center;margin:15px;"><button id="moreBtn">Afficher plus de résultats ('
             + (lastResults.length - shown) + ' restants)</button></div>';
    }
    out.innerHTML = html;
    const btn = document.getElementById('moreBtn');
    if (btn) btn.addEventListener('click', function() {
        shown = Math.min(shown + PAGE, lastResults.length);
        renderResults();
    });
    // bulles « skrid orin » : ouverture au toucher (les écrans tactiles n'ont
    // pas de survol) ; un toucher ailleurs referme la bulle ouverte
    out.querySelectorAll('.so').forEach(function(sp) {
        sp.addEventListener('click', function(ev) {
            ev.stopPropagation();
            const was = sp.classList.contains('open');
            out.querySelectorAll('.so.open').forEach(function(o) { o.classList.remove('open'); });
            if (!was) sp.classList.add('open');
        });
    });
    // appels de note : le clic (ou Entrée au clavier) met en valeur la note
    // correspondante dans le bloc de notes de l'article (pas de défilement)
    out.querySelectorAll('.fn').forEach(function(sp) {
        const go = function(ev) {
            ev.stopPropagation();
            const entry = sp.closest('.entry');
            const note = entry && entry.querySelector('.note[data-n="' + sp.getAttribute('data-n') + '"]');
            if (!note) return;
            entry.querySelectorAll('.note.hl').forEach(function(n) { n.classList.remove('hl'); });
            note.classList.add('hl');
            clearTimeout(note._hlT);
            note._hlT = setTimeout(function() { note.classList.remove('hl'); }, 1600);
        };
        sp.addEventListener('click', go);
        sp.addEventListener('keydown', function(ev) {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(ev); }
        });
    });
    // redirections et liens « Voir X » : le clic lance la recherche de
    // l'article cible sans recharger la page, puis ramène le premier résultat
    // dans le champ visuel (le href « ?q=… » assure le repli avec rechargement)
    out.querySelectorAll('.entry a[href^="?q="]').forEach(function(l) {
        l.addEventListener('click', function(ev) {
            ev.preventDefault();
            var inp = document.getElementById('inputTextArea');
            var q = l.getAttribute('data-q');
            inp.value = q;
            search();
            if (inp && inp.blur) inp.blur();
            syncUrl(q);
            scrollToTop();
        });
    });
}

document.getElementById('searchForm').addEventListener('submit', function(e) {
    e.preventDefault();
    search();
    // masquer le clavier tactile pour voir les résultats directement
    var inp = document.getElementById('inputTextArea');
    if (inp && inp.blur) inp.blur();
    // la recherche est dans l'URL (?q=…) : lien partageable
    var term = inp ? inp.value.trim() : '';
    if (term) syncUrl(term);
});
document.addEventListener('click', function() {
    document.querySelectorAll('.so.open').forEach(function(o) { o.classList.remove('open'); });
});

// Synchronisation de la recherche avec l'URL : le terme est dans ?q=…,
// la recherche est rejouée au chargement et la navigation arrière/avant
// (popstate) met les résultats à jour. Tout est protégé pour le fonctionnement
// hors navigateur (tests) et en file:// (pushState peut être refusé).
function termFromUrl() {
    if (typeof location === 'undefined' || !location.search) return '';
    try {
        var m = location.search.match(/[?&]q=([^&]*)/);
        return m ? decodeURIComponent(m[1].replace(/\\+/g, ' ')) : '';
    } catch (e) { return ''; }
}
function syncUrl(term) {
    if (typeof history === 'undefined' || !history.pushState) return;
    try {
        history.pushState({ q: term }, '', location.pathname + '?q=' + encodeURIComponent(term));
    } catch (e) { /* file:// : pas de synchronisation */ }
}
if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('popstate', function() {
        var t = termFromUrl();
        document.getElementById('inputTextArea').value = t;
        if (t) { search(); return; }
        lastResults = []; shown = 0;
        document.getElementById('results').innerHTML = '';
    });
    var initialTerm = termFromUrl();
    if (initialTerm) {
        document.getElementById('inputTextArea').value = initialTerm;
        search();
    }
}
</script>
</body>
</html>`;
}

// ------------------------------------------------------------------ main

function main() {
    console.log('=== Extraction ===\n');
    const html = fs.readFileSync(SOURCE, 'utf8');
    // apostrophes dactylographes (') → typographiques (’) dans le texte du
    // dictionnaire : affichage et index de recherche ; une recherche tapée avec
    // « ' » doit retrouver les mêmes résultats qu’avec « ’ »
    const content = extractBody(html).replace(/'/g, '’');

    const articles = extract(content);

    // notes de bas de page : fichier dérivé du nom de la source
    // (« DBFV-cleaned.html » → « notes.json »)
    let notes = [];
    const notesPath = path.join(__dirname, path.basename(SOURCE)
        .replace(/^DBFV-cleaned/, 'notes').replace(/\.html$/, '.json'));
    if (fs.existsSync(notesPath)) {
        // idem pour les notes : le JSON n’employant que des guillemets
        // doubles, le remplacement ne touche que le contenu des chaînes
        notes = JSON.parse(fs.readFileSync(notesPath, 'utf8').replace(/'/g, '’'));
        console.log(`Notes de bas de page : ${notes.length}`);
    }

    console.log(`Articles : ${articles.length} (dont ${mergeSuffixEntries.nbMerged || 0} dérivés élidés fusionnés dans leur article de base)`);
    console.log(`   fusions par énumération/id. : ${(mergeSuffixEntries.continuationMerges || []).length}`);
    console.log(`   fragments de saut de page fondus : ${(mergePageBreakFragments.log || []).length}`);
    console.log(`   articles « id. » fondus dans le précédent : ${mergeIdEntries.nbMerged || 0}`);
    console.log(`   renvois transformés en redirections : ${annotateRefs.nbRefs || 0}`);
    console.log(`   « etc. » d’énumération déplacés en ligne de vedette : ${annotateRefs.nbEtcHead || 0}`);
    console.log(`   segments de variante recollés (même forme, espace seule) : ${groupTest.mergedParts || 0}`);
    const withVariants = articles.filter(a => a.variants && a.variants.length > 0);
    console.log(`Avec variantes : ${withVariants.length}`);
    const maxVar = withVariants.reduce((m, a) => Math.max(m, a.variants.length), 0);
    console.log(`Maximum de variantes sur un article : ${maxVar}`);
    console.log(`Vedettes « eu » : ${articles.filter(a => a.vedette.toLowerCase() === 'eu').length}`);

    console.log('\n--- Vérifications ---');
    for (const term of ['cheleu', 'tennein', 'biùandér', 'abiet', 'kerh', 'kergailh', 'liénein', 'bah']) {
        const hits = check(articles, term);
        if (!hits.length) { console.log(`\n${term} : NON TROUVÉ`); continue; }
        for (const a of hits) {
            console.log(`\n${term} -> vedette « ${a.vedette} »`
                + (a.variants.length ? ` [variantes : ${a.variants.map(v => v.text).join(', ')}]` : ''));
            console.log('   ' + a.body.slice(0, 140) + (a.body.length > 140 ? '...' : ''));
        }
    }

    const generatedHtml = generateHTML(articles, notes);
    fs.writeFileSync(OUT_JSON, JSON.stringify(generateHTML.lastEntries, null, 2), 'utf8');
    fs.writeFileSync(OUT_HTML, generatedHtml, 'utf8');
    console.log(`\nÉcrit : ${OUT_JSON}`);
    console.log(`Écrit : ${OUT_HTML}`);
}

module.exports = { extractBody, tokenize, isNotice, isInflected, chunkOk, groupTest, extendNotice, extract, generateHTML, mergeSuffixEntries, mergeIdEntries, isIdOnlyBody, splitAnnotations, renderVedette, renderVariants, mergeBareAdjectiveEntries, annotateRefs, applyManualFixes, harmonizeParticiples, cleanupEtcBodies, normalizeFinalPunctuation };

if (require.main === module) main();
