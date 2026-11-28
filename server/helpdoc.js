// Infotexte als Dokument: alle Infopunkte (ⓘ) mit Überschrift und Text,
// samt den Anpassungen des DM. Als Word-Datei (.docx) oder druckbare HTML-Seite.
'use strict';

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const SHARED = path.join(__dirname, '..', 'shared');
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(SHARED, f), 'utf8'));

const cap = (k) => k.charAt(0).toUpperCase() + k.slice(1);

/**
 * Einträge in der Reihenfolge der Infotexte: erst Begriffe, dann Zustände.
 * @returns {{ title: string, sections: { title: string, entries: { title, sub, lines, custom }[] }[], attribution: string }}
 */
function helpEntries(state, lang = 'de') {
  const en = lang === 'en';
  const base = readJson(en ? 'rules-help.en.json' : 'rules-help.json');
  const baseEn = en ? base : readJson('rules-help.en.json');
  const ht = (state && state.helpTexts) || {};
  const over = (en ? ht.en : ht) || { terms: {}, conditions: {} };
  const labels = new Map(readJson('conditions.json').conditions.map((c) => [c.key, c.label]));

  const terms = Object.entries(base.terms).map(([key, t]) => {
    const o = (over.terms || {})[key];
    const title = (o && o.title) || t.title;
    const enTitle = !en && baseEn.terms[key] ? baseEn.terms[key].title : '';
    return { title, sub: enTitle && enTitle !== title ? enTitle : '', lines: o ? o.lines : t.text, custom: !!o };
  });
  // Vom DM angepasste Begriffe, die es im Grundtext nicht gibt, kommen ans Ende
  for (const [key, o] of Object.entries(over.terms || {})) {
    if (!base.terms[key]) terms.push({ title: o.title || key, sub: '', lines: o.lines, custom: true });
  }
  const conditions = Object.entries(base.conditions).map(([key, lines]) => {
    const o = (over.conditions || {})[key];
    const title = en ? cap(key) : labels.get(key) || cap(key);
    return { title, sub: en ? '' : cap(key), lines: o ? o.lines : lines, custom: !!o };
  });
  return {
    title: en ? 'Info texts' : 'Infotexte',
    sections: [
      { title: en ? 'Terms' : 'Begriffe', entries: terms },
      { title: en ? 'Conditions' : 'Zustände', entries: conditions },
    ],
    customNote: en ? 'changed by the DM' : 'vom DM angepasst',
    attribution: base.attribution,
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Druckbare HTML-Seite (Drucken → „Als PDF speichern“). */
function helpDocHtml(state, lang = 'de') {
  const d = helpEntries(state, lang);
  const en = lang === 'en';
  const body = d.sections.map((sec) => `
  <h2>${esc(sec.title)}</h2>
  ${sec.entries.map((e) => `<section>
    <h3>${esc(e.title)}${e.sub ? ` <small lang="en">${esc(e.sub)}</small>` : ''}${e.custom ? ` <em class="custom">${esc(d.customNote)}</em>` : ''}</h3>
    <ul>${e.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
  </section>`).join('\n')}`).join('\n');
  return `<!DOCTYPE html>
<html lang="${en ? 'en' : 'de'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(d.title)}</title>
<style>
  body { font: 11pt/1.45 Georgia, 'Times New Roman', serif; color: #222; max-width: 46em; margin: 2em auto; padding: 0 1.2em; }
  h1 { font-size: 22pt; margin: 0 0 0.2em; }
  h2 { font-size: 15pt; margin: 1.6em 0 0.4em; padding-bottom: 0.2em; border-bottom: 1px solid #999; }
  h3 { font-size: 12pt; margin: 1em 0 0.25em; break-after: avoid; }
  h3 small { font-weight: normal; color: #666; font-style: italic; }
  h3 .custom { font-size: 9pt; font-weight: normal; color: #8b2e1f; }
  section { break-inside: avoid; }
  ul { margin: 0; padding-left: 1.3em; }
  li { margin: 0.15em 0; }
  .source { margin-top: 2.5em; font-size: 9pt; color: #555; }
  .bar { position: sticky; top: 0; background: #fff; padding: 0.6em 0; display: flex; gap: 0.6em; }
  .bar button { font: inherit; padding: 0.35em 0.9em; cursor: pointer; }
  @media print { .bar { display: none; } body { margin: 0; max-width: none; } }
</style>
</head>
<body>
<div class="bar"><button onclick="window.print()">${en ? 'Print / save as PDF' : 'Drucken / als PDF speichern'}</button></div>
<h1>${esc(d.title)}</h1>
${body}
<p class="source">${esc(d.attribution)}</p>
</body>
</html>
`;
}

// ---------------------------------------------------------------- Word (.docx)

const xesc = (s) => esc(s).replace(/'/g, '&apos;');
const run = (text, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xesc(text)}</w:t></w:r>`;
const para = (style, runs) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${runs}</w:p>`;

/** Kleine, gültige Word-Datei ohne weitere Bibliothek (Formatvorlagen: Titel, Überschrift 1/2, Aufzählung). */
function helpDocDocx(state, lang = 'de') {
  const d = helpEntries(state, lang);
  const parts = [para('Title', run(d.title))];
  for (const sec of d.sections) {
    parts.push(para('Heading1', run(sec.title)));
    for (const e of sec.entries) {
      let r = run(e.title);
      if (e.sub) r += run(`  ${e.sub}`, '<w:b w:val="0"/><w:i/><w:color w:val="666666"/>');
      if (e.custom) r += run(`  (${d.customNote})`, '<w:b w:val="0"/><w:sz w:val="18"/><w:color w:val="8B2E1F"/>');
      parts.push(para('Heading2', r));
      for (const l of e.lines) parts.push(`<w:p><w:pPr><w:pStyle w:val="ListBullet"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run(l)}</w:p>`);
    }
  }
  parts.push(para('Source', run(d.attribution)));

  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>${parts.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const style = (id, name, ppr, rpr, extra = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>${extra}<w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="${lang === 'en' ? 'en-GB' : 'de-DE'}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${style('Title', 'Title', '<w:spacing w:after="240"/>', '<w:b/><w:sz w:val="44"/><w:color w:val="8B2E1F"/>')}
${style('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="360" w:after="120"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="2" w:color="999999"/></w:pBdr><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="32"/>')}
${style('Heading2', 'heading 2', '<w:keepNext/><w:spacing w:before="200" w:after="60"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="24"/>')}
${style('ListBullet', 'List Bullet', '<w:ind w:left="360" w:hanging="360"/>', '')}
${style('Source', 'Source', '<w:spacing w:before="480"/>', '<w:sz w:val="18"/><w:color w:val="555555"/>')}
</w:styles>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`));
  zip.addFile('_rels/.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`));
  zip.addFile('word/_rels/document.xml.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`));
  zip.addFile('word/document.xml', Buffer.from(document));
  zip.addFile('word/styles.xml', Buffer.from(styles));
  zip.addFile('word/numbering.xml', Buffer.from(numbering));
  return zip.toBuffer();
}

module.exports = { helpEntries, helpDocHtml, helpDocDocx };
