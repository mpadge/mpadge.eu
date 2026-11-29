// Build the /notes/ section: one page per src/pages/notes/YYYY-MM-DD-slug.md
// plus a generated index. Notes are short, so they use a simple layout (no
// sidenotes or section navigation).
import panini  from 'panini';
import through2 from 'through2';
import path    from 'path';
import fs      from 'fs';
import * as yaml from 'js-yaml';
import { Marked } from 'marked';
import { markedSmartypants } from 'marked-smartypants';
import gulp    from 'gulp';
import { pickOgImage } from './ogImage.js';

const SITE = 'https://mpadge.eu';
const NOTES_DIR = 'src/pages/notes';
// Quotes, dashes and ellipses, but leave double backticks alone
const marked = new Marked(markedSmartypants({ config: 'qDe' }));
marked.use({ renderer: {
  heading({ tokens, depth, text: raw }) {
    const id = raw.toLowerCase().replace(/[^\w]+/g, '-');
    return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
  },
} });

export function parseNote(file, raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const fm = m ? (yaml.load(m[1]) || {}) : {};
  const slug = path.basename(file, '.md').replace(/^\d{4}-\d{2}-\d{2}-/, '');
  const date = fm.date instanceof Date ? fm.date.toISOString().slice(0, 10) : String(fm.date || '');
  return { slug, date, title: fm.title || slug, description: fm.description || '',
           tags: fm.tags ? String(fm.tags) : '', body: m ? m[2] : raw,
           mastodon: fm.mastodon ? String(fm.mastodon) : '', bluesky: fm.bluesky ? String(fm.bluesky) : '' };
}

export function loadNotes() {
  if (!fs.existsSync(NOTES_DIR)) return [];
  return fs.readdirSync(NOTES_DIR).filter((f) => /^\d{4}.*\.md$/.test(f))
    .map((f) => parseNote(f, fs.readFileSync(path.join(NOTES_DIR, f), 'utf8')))
    .sort((a, b) => b.date.localeCompare(a.date));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (d) => { // "2026-11-15" -> "15 Nov 26", the format used in blog.yml
  const [y, m, day] = d.split('-');
  return `${day} ${MONTHS[+m - 1]} ${y.slice(2)}`;
};

// Write src/data/notesshort.yml (the n most recent notes, for the home page).
// Must run before panini loads src/data/, so it is its own gulp task.
export function writeNotesShort(n = 6) {
  const entries = loadNotes().slice(0, n).map((x) => ({
    title: x.title, description: x.description, created: shortDate(x.date),
    ...(x.tags && { tags: x.tags }), link: `notes/${x.slug}.html`,
  }));
  fs.writeFileSync('src/data/notesshort.yml', yaml.dump(entries.length ? entries : []));
  return Promise.resolve();
}

// Write src/data/notes.yml (every note, newest first) for the notes index page,
// src/pages/notes/index.html. `link` is relative to /notes/, `date` is ISO and
// `created` the short form used elsewhere in the site data.
export function writeNotesData() {
  const entries = loadNotes().map((x) => ({
    title: x.title, description: x.description, date: x.date, created: shortDate(x.date),
    ...(x.tags && { tags: x.tags }),
    ...(x.mastodon && { mastodon: x.mastodon }),
    ...(x.bluesky && { bluesky: x.bluesky }),
    link: `${x.slug}.html`,
  }));
  fs.writeFileSync('src/data/notes.yml', yaml.dump(entries));
  return Promise.resolve();
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
// Handlebars would otherwise interpret braces in note text
const hbs = (s) => s.replace(/\{\{/g, '\\{{');

function frontMatter(title, description, pageUrl, atprotoUri, ogImage) {
  return `---\ntitle: "${esc(title)}"\nsitetitle: mp\n` +
    (description ? `description: "${description.replace(/"/g, '\\"')}"\n` : '') +
    `pageurl: "${pageUrl}"\n` +
    (atprotoUri ? `atproto: "${atprotoUri}"\n` : '') +
    (ogImage ? `ogimage: "${ogImage}"\n` : 'textcard: true\n') + '---\n';
}

const WRAP_OPEN = '{{> header}}\n<div class="pageClass">\n<div class="grid-container">\n' +
  '<div class="grid-x grid-padding-x">\n<div class="cell medium-11 large-11">\n';
const WRAP_CLOSE = '\n</div>\n</div>\n</div>\n</div>\n{{> footer}}\n';

// Notes have no sidenote panel, so footnotes ([^label] / [^label]: text) are
// rendered as numbered endnotes with links back and forth.
function processFootnotes(md) {
  const defs = {};
  const order = [];
  const defRe = /^\[\^([^\]]+)\]:\s*(.+(?:\n[ \t]+.+)*)$/gm;
  let m;
  while ((m = defRe.exec(md)) !== null) defs[m[1]] = m[2].replace(/\n[ \t]+/g, ' ').trim();
  let content = md.replace(/^\[\^[^\]]+\]:\s*.+(?:\n[ \t]+.+)*\n?/gm, '');
  content = content.replace(/\[\^([^\]]+)\]/g, (full, label) => {
    if (!defs[label]) return full;
    if (!order.includes(label)) order.push(label);
    const num = order.indexOf(label) + 1;
    return `<sup class="footnote-ref" id="fnref-${num}"><a href="#fn-${num}">${num}</a></sup>`;
  });
  const items = order.map((label, i) => {
    const num = i + 1;
    const body = marked.parse(defs[label]).trim().replace(/^<p>/, '').replace(/<\/p>$/, '');
    return `<li id="fn-${num}">${body} <a href="#fnref-${num}" class="footnote-back">&#8617;</a></li>`;
  });
  const html = items.length ? `<hr>\n<ol class="footnotes">\n${items.join('\n')}\n</ol>\n` : '';
  return { content, html };
}

function notePage(n, atprotoUri) {
  const fn = processFootnotes(n.body);
  const html = marked.parse(fn.content) + fn.html;
  return frontMatter(n.title, n.description, `${SITE}/notes/${n.slug}.html`, atprotoUri, pickOgImage(n.body)) +
    WRAP_OPEN +
    `<p><a href="{{root}}notes">&larr; notes</a></p>\n<h1>${esc(n.title)}</h1>\n` +
    `<p class="blog-date">${n.date}</p>\n` + hbs(html) + commentsHtml(n) + WRAP_CLOSE;
}

// Replies from Mastodon and/or Bluesky, rendered client-side by comments.js.
// Only included when the note's front matter has `mastodon:` and/or `bluesky:`.
function commentsHtml(n) {
  if (!n.mastodon && !n.bluesky) return '';
  return `\n<div id="comments" data-mastodon-url="${esc(n.mastodon)}" data-bluesky-url="${esc(n.bluesky)}"></div>\n` +
    '<script defer src="/assets/js/comments.js"></script>\n' +
    '<div id="comments-section">\n<noscript>Enable JavaScript to load comments.</noscript>\n</div>\n';
}

export function notesPages(PATHS) {
  const atproto = fs.existsSync('src/atproto.json')
    ? (JSON.parse(fs.readFileSync('src/atproto.json', 'utf8')).noteDocuments || {}) : {};
  return gulp.src(`${NOTES_DIR}/*.md`, { base: 'src/pages/' })
    .pipe(through2.obj(function (file, enc, cb) {
      const n = parseNote(file.path, file.contents.toString(enc));
      file.contents = Buffer.from(notePage(n, atproto[`${n.slug}.html`] || ''));
      file.path = path.join(file.base, 'notes', `${n.slug}.html`);
      cb(null, file);
    }))
    .pipe(panini({
      root: 'src/pages/', layouts: 'src/layouts/', partials: 'src/partials/',
      data: 'src/data/', helpers: 'src/helpers/',
    }))
    .pipe(gulp.dest(PATHS.dist));
}
