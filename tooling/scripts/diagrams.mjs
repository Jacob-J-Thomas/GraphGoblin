/**
 * draw.io diagram checks behind `pnpm check:diagrams` (#624). Pure logic over repository paths and
 * file contents; `check-diagrams.mjs` lists the files with Git and reads them.
 *
 * A diagram is a `*.drawio.svg` file. It opens when draw.io could load it for editing: the file is
 * well-formed XML with an `<svg>` root whose `content` attribute holds a well-formed `<mxfile>`
 * with at least one `<diagram>` page, every page's graph model decodes to well-formed XML, and some
 * page draws something: a vertex or edge cell that belongs, through its parent cells, to a layer (a
 * cell whose parent is the model's root cell). A page holds its `<mxGraphModel>` inline (draw.io's
 * uncompressed form) or as text that is base64 of raw-deflated, URI-encoded XML (its compressed
 * form, decoded as draw.io's `Graph.decompress` does). A page with neither is an empty page.
 *
 * A diagram is linked when a Markdown file outside docs/diagrams/ renders a relative link or image
 * to it, as a CommonMark and GFM parser (micromark) reads the Markdown and an HTML parser (parse5)
 * reads its raw HTML: an inline link or image, a reference through its definition, or an HTML
 * `<img src>` or `<a href>`. The index in docs/diagrams/README.md does not count. A rendered link
 * to a `.drawio.svg` that is not among the listed files is broken. Paths with a `__fixtures__`
 * segment are test fixtures: they are not checked themselves, though a link to one resolves.
 *
 * The check establishes that each diagram opens and is reachable from the docs, never that it is
 * accurate. See docs/diagrams/README.md.
 */
import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { parseFragment } from 'parse5';

/**
 * @typedef {{ name: string; attributes: Record<string, string>; children: XmlElement[]; text: string }} XmlElement
 * @typedef {{ line: number; target: string; path: string }} DiagramReference
 * @typedef {{ path: string; line?: number; message: string }} DiagramProblem
 * @typedef {import('mdast').Nodes} MarkdownNode
 * @typedef {import('mdast').FootnoteReference} FootnoteReference
 * @typedef {import('parse5').DefaultTreeAdapterMap['parentNode']} HtmlParent
 */

/** The diagram index. A link from Markdown under it must resolve, but does not count as linked. */
export const INDEX_DIRECTORY = 'docs/diagrams/';
const FIXTURES = '__fixtures__';
const DIAGRAM = /\.drawio\.svg$/i;
const MARKDOWN = /\.md$/i;

// XML whitespace, and an XML name approximated by Unicode letters, marks, digits and `_.:-`.
const SPACE = '[ \\t\\r\\n]';
const NAME = '[\\p{L}_:][\\p{L}\\p{M}\\p{N}_.:\\u00B7-]*';
const EQUALS = `${SPACE}*=${SPACE}*`;
const START_TAG = new RegExp(`<(${NAME})`, 'uy');
const ATTRIBUTE = new RegExp(`${SPACE}+(${NAME})${EQUALS}(?:"([^"<]*)"|'([^'<]*)')`, 'uy');
const TAG_END = new RegExp(`${SPACE}*(/?)>`, 'uy');
const END_TAG = new RegExp(`</(${NAME})${SPACE}*>`, 'uy');
const DOCTYPE = new RegExp(
  `<!DOCTYPE${SPACE}+${NAME}(?:${SPACE}+(?:"[^"]*"|'[^']*'|[^\\s"'>\\[]+))*${SPACE}*>`,
  'uy',
);
const XML_DECLARATION = new RegExp(
  `<\\?xml${SPACE}+version${EQUALS}(?:"1\\.\\d+"|'1\\.\\d+')` +
    `(?:${SPACE}+encoding${EQUALS}(?:"[A-Za-z][\\w.-]*"|'[A-Za-z][\\w.-]*'))?` +
    `(?:${SPACE}+standalone${EQUALS}(?:"(?:yes|no)"|'(?:yes|no)'))?${SPACE}*\\?>`,
  'y',
);
const PROCESSING_INSTRUCTION = new RegExp(`<\\?(${NAME})(?:${SPACE}|(?=\\?>))`, 'uy');
const REFERENCE = /&(?:#(\d+);|#x([\da-fA-F]+);|(lt|gt|amp|quot|apos);)?/g;
/** @type {Record<string, string>} */
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Whether `code` is an XML 1.0 `Char`. @param {number} code */
const isXmlChar = (code) =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff);

/** @param {number} code */
const codePoint = (code) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * Check that `text` is well-formed XML and return its root element as a light tree.
 *
 * This is a well-formedness scanner for the XML draw.io writes, not a general XML parser. It
 * enforces these XML 1.0 rules: every character, literal or referenced, is a `Char`; references
 * are numeric or one of the five predefined entities, and any other `&` is refused; comments hold
 * no `--`; an XML declaration may appear only at the very start, the target `xml` is otherwise
 * reserved, and every processing instruction names a target; at most one DOCTYPE, before the root
 * element and without an internal subset; character data holds no `]]>`; CDATA sections, comments
 * and processing instructions are terminated; start, end and empty-element tags are well formed,
 * with quoted attribute values free of `<` and without duplicate attributes; tags nest and close
 * (a truncated file fails here); exactly one root element, with only whitespace, comments and
 * processing instructions around it. It does not check namespaces or a DTD's own grammar, and it
 * keeps attribute values as written apart from references.
 *
 * @param {string} text
 * @returns {XmlElement}
 * @throws {SyntaxError} naming the first problem and its line
 */
export function parseXml(text) {
  /** @type {XmlElement[]} */
  const open = [];
  /** @type {XmlElement | undefined} */
  let root;
  let doctype = false;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let index = start;
  /** @param {string} message @param {number} [at] @returns {never} */
  const fail = (message, at = index) => {
    throw new SyntaxError(`${message} at line ${text.slice(0, at).split('\n').length}`);
  };
  /** @param {RegExp} pattern @param {number} [at] */
  const match = (pattern, at = index) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };
  /** Decode references in `raw`, which starts at `at`. @param {string} raw @param {number} at */
  const decode = (raw, at) =>
    raw.replace(REFERENCE, (reference, decimal, hex, named, offset) => {
      if (named) return ENTITIES[named];
      if (reference === '&')
        fail('"&" starts no character or predefined entity reference', at + offset);
      const code = decimal === undefined ? Number.parseInt(hex, 16) : Number(decimal);
      if (!isXmlChar(code))
        fail(`character reference ${reference} names no valid character`, at + offset);
      return String.fromCodePoint(code);
    });

  // A code point above U+FFFF comes from a valid surrogate pair; a lone surrogate is not a Char.
  for (let at = 0; at < text.length; at++) {
    const code = /** @type {number} */ (text.codePointAt(at));
    if (code > 0xffff) at++;
    else if (!isXmlChar(code)) fail(`character ${codePoint(code)} is not allowed in XML`, at);
  }

  while (index < text.length) {
    const next = text.indexOf('<', index);
    if (next !== index) {
      const end = next === -1 ? text.length : next;
      const raw = text.slice(index, end);
      const parent = open.at(-1);
      if (!parent) {
        if (/[^ \t\r\n]/.test(raw)) fail('text outside the root element');
      } else {
        const cdataEnd = raw.indexOf(']]>');
        if (cdataEnd !== -1) fail('"]]>" in character data', index + cdataEnd);
        parent.text += decode(raw, index);
      }
      index = end;
    } else if (text.startsWith('<!--', index)) {
      const dashes = text.indexOf('--', index + 4);
      if (dashes === -1 || dashes + 2 >= text.length) fail('unterminated comment');
      if (text[dashes + 2] !== '>') fail('"--" inside a comment', dashes);
      index = dashes + 3;
    } else if (text.startsWith('<?', index)) {
      if (match(XML_DECLARATION)) {
        if (index !== start) fail('XML declaration not at the start of the document');
        index = XML_DECLARATION.lastIndex;
      } else {
        const target = match(PROCESSING_INSTRUCTION) ?? fail('malformed processing instruction');
        if (target[1].toLowerCase() === 'xml') fail(`malformed XML declaration "<?${target[1]}"`);
        const end = text.indexOf('?>', PROCESSING_INSTRUCTION.lastIndex);
        if (end === -1) fail('unterminated processing instruction');
        index = end + 2;
      }
    } else if (text.startsWith('<![CDATA[', index)) {
      const parent = open.at(-1) ?? fail('CDATA section outside the root element');
      const end = text.indexOf(']]>', index + '<![CDATA['.length);
      if (end === -1) fail('unterminated CDATA section');
      parent.text += text.slice(index + '<![CDATA['.length, end);
      index = end + ']]>'.length;
    } else if (text.startsWith('<!DOCTYPE', index)) {
      if (root) fail('DOCTYPE after the root element');
      if (doctype) fail('second DOCTYPE');
      if (!match(DOCTYPE)) fail('malformed DOCTYPE (an internal subset is not supported)');
      doctype = true;
      index = DOCTYPE.lastIndex;
    } else if (text.startsWith('</', index)) {
      const tag = match(END_TAG) ?? fail('malformed end tag');
      const element = open.pop() ?? fail(`end tag </${tag[1]}> has no start tag`);
      if (element.name !== tag[1]) fail(`end tag </${tag[1]}> does not close <${element.name}>`);
      index = END_TAG.lastIndex;
    } else {
      const tag = match(START_TAG) ?? fail('"<" starts no tag');
      /** @type {XmlElement} */
      const element = { name: tag[1], attributes: Object.create(null), children: [], text: '' };
      let at = START_TAG.lastIndex;
      for (let attribute = match(ATTRIBUTE, at); attribute; attribute = match(ATTRIBUTE, at)) {
        const [, name, double, single] = attribute;
        const value = double ?? single;
        if (name in element.attributes)
          fail(`duplicate attribute ${name} on <${element.name}>`, at);
        element.attributes[name] = decode(value, ATTRIBUTE.lastIndex - 1 - value.length);
        at = ATTRIBUTE.lastIndex;
      }
      const end = match(TAG_END, at) ?? fail(`malformed start tag <${element.name}>`, at);
      const parent = open.at(-1);
      if (parent) parent.children.push(element);
      else if (root) fail(`second root element <${element.name}>`);
      else root = element;
      if (!end[1]) open.push(element);
      index = TAG_END.lastIndex;
    }
  }
  const unclosed = open.at(-1);
  if (unclosed) fail(`<${unclosed.name}> is never closed; the file may be truncated`, text.length);
  return root ?? fail('no root element', text.length);
}

/** @param {string} text @param {string} context */
function parseIn(text, context) {
  try {
    return parseXml(text);
  } catch (error) {
    throw new Error(`${context}: ${/** @type {Error} */ (error).message}`, { cause: error });
  }
}

// Base64 as `atob` accepts it once ASCII whitespace is removed: padding is optional.
const BASE64 = /^(?:[A-Za-z\d+/]{4})*(?:[A-Za-z\d+/]{2}(?:==)?|[A-Za-z\d+/]{3}=?)?$/;

/** Decode a compressed page: base64, then raw inflate, then URI decoding. @param {string} data */
function decompress(data) {
  const base64 = data.replace(/[\t\n\f\r ]+/g, '');
  if (!BASE64.test(base64)) throw new Error('its text is not base64');
  let inflated;
  try {
    inflated = inflateRawSync(Buffer.from(base64, 'base64'));
  } catch (error) {
    throw new Error(`its data does not inflate (${/** @type {Error} */ (error).message})`, {
      cause: error,
    });
  }
  try {
    return decodeURIComponent(inflated.toString('utf8'));
  } catch (error) {
    throw new Error('its inflated data is not URI-encoded text', { cause: error });
  }
}

/**
 * The page's graph model, or undefined for an empty page.
 * @param {XmlElement} page @param {string} label
 */
function pageModel(page, label) {
  const inline = page.children.find((child) => child.name === 'mxGraphModel');
  if (inline) return inline;
  const data = page.text.trim();
  if (data === '') return undefined;
  let xml;
  try {
    xml = decompress(data);
  } catch (error) {
    throw new Error(
      `${label} is not a valid compressed diagram: ${/** @type {Error} */ (error).message}`,
      { cause: error },
    );
  }
  const model = parseIn(xml, `${label} decompresses to XML that is not well-formed`);
  if (model.name !== 'mxGraphModel')
    throw new Error(`${label} decompresses to <${model.name}>, not <mxGraphModel>`);
  return model;
}

/**
 * Count the drawn cells of a graph model: vertex and edge cells that belong, through their parent
 * cells, to a layer, which is a cell whose parent is a root cell (a cell without a parent). The
 * cells are the children of the model's `<root>` that are `<mxCell>`s, or that wrap one as
 * draw.io's `<UserObject>` and `<object>` do, keeping the cell's id on the wrapper. A cell anywhere
 * else in the model, or whose parents never reach a layer, draws nothing.
 * @param {XmlElement} model @param {string} label
 * @returns {number}
 */
function drawnCells(model, label) {
  /** @typedef {{ parent: string | undefined; drawn: boolean }} Cell */
  /** @type {Map<string, Cell>} */
  const byId = new Map();
  /** @type {Cell[]} */
  const cells = [];
  const root = model.children.find((child) => child.name === 'root');
  for (const child of root?.children ?? []) {
    const cell =
      child.name === 'mxCell' ? child : child.children.find((inner) => inner.name === 'mxCell');
    if (!cell) continue;
    const { parent, vertex, edge } = cell.attributes;
    const entry = { parent, drawn: vertex === '1' || edge === '1' };
    const id = child.attributes.id ?? cell.attributes.id;
    if (id !== undefined) {
      if (byId.has(id)) throw new Error(`${label} has two cells with id "${id}"`);
      byId.set(id, entry);
    }
    cells.push(entry);
  }
  /** @param {string | undefined} id */
  const cellOf = (id) => (id === undefined ? undefined : byId.get(id));
  /** @param {Cell} cell */
  const onLayer = (cell) => {
    const seen = new Set();
    for (let current = cellOf(cell.parent); current && !seen.has(current);) {
      seen.add(current);
      const parent = cellOf(current.parent);
      if (parent && parent.parent === undefined) return true;
      current = parent;
    }
    return false;
  };
  return cells.filter((cell) => cell.drawn && onLayer(cell)).length;
}

/**
 * Decode `svg` as draw.io does when it opens a `.drawio.svg` for editing, and count what it draws.
 * @param {string} svg
 * @returns {{ pages: number; cells: number }}
 * @throws {Error} saying why draw.io could not open it, or that it draws nothing
 */
export function openDiagram(svg) {
  const root = parseIn(svg, 'the file is not well-formed XML');
  if (root.name !== 'svg') throw new Error(`its root element is <${root.name}>, not <svg>`);
  const content = root.attributes.content;
  if (content === undefined)
    throw new Error(
      'its <svg> root has no content attribute, so it embeds no diagram ' +
        '(export with "Include a copy of my diagram", -e on the command line)',
    );
  const file = parseIn(content, 'its content attribute is not well-formed XML');
  if (file.name !== 'mxfile')
    throw new Error(`its content attribute holds <${file.name}>, not <mxfile>`);
  const pages = file.children.filter((child) => child.name === 'diagram');
  if (pages.length === 0) throw new Error('its <mxfile> has no <diagram> page');
  let cells = 0;
  pages.forEach((page, index) => {
    const name = page.attributes.name;
    const label = `page ${index + 1}${name === undefined ? '' : ` ("${name}")`}`;
    const model = pageModel(page, label);
    if (model) cells += drawnCells(model, label);
  });
  if (cells === 0)
    throw new Error(
      'no page draws anything: no vertex or edge belongs, through its parents, to a layer of the ' +
        'root cell',
    );
  return { pages: pages.length, cells };
}

/**
 * Every node of a Markdown tree that `include` accepts, with its line, each parent before its
 * children, in document order; a node `include` refuses is skipped with everything inside it.
 * Nodes the GFM autolink transform creates have no position and take their parent's line.
 * @param {MarkdownNode} node
 * @param {(node: MarkdownNode) => boolean} include
 * @param {number} [inherited]
 * @returns {Generator<[MarkdownNode, number]>}
 */
function* walk(node, include, inherited = 1) {
  if (!include(node)) return;
  const line = node.position?.start.line ?? inherited;
  yield [node, line];
  if ('children' in node) for (const child of node.children) yield* walk(child, include, line);
}

/**
 * Map each footnote label to the definition GFM selects for it: the first to close, in postorder,
 * as cmark-gfm collects definitions when it leaves each node. A definition nested inside another
 * one with the same label therefore wins over it, and one nested inside an earlier definition of
 * another label wins over a later top-level one. Where a definition sits does not stop it from
 * rendering: cmark-gfm moves every rendered footnote to the end of the document.
 * @param {MarkdownNode} node
 * @param {Map<string, MarkdownNode>} footnotes
 */
function selectFootnotes(node, footnotes) {
  if ('children' in node) for (const child of node.children) selectFootnotes(child, footnotes);
  if (node.type === 'footnoteDefinition' && !footnotes.has(node.identifier))
    footnotes.set(node.identifier, node);
}

/**
 * A tree extension that records every footnote call micromark parses, including a call inside an
 * image description, which the tree flattens into alt text. It runs as the call's `^` marker
 * closes, while the call's footnoteReference node is open; the node's identifier is set after.
 * @param {FootnoteReference[]} calls
 * @returns {import('mdast-util-from-markdown').Extension}
 */
function footnoteCalls(calls) {
  return {
    exit: {
      /** @this {import('mdast-util-from-markdown').CompileContext} */
      gfmFootnoteCallMarker() {
        calls.push(/** @type {FootnoteReference} */ (this.stack[this.stack.length - 1]));
      },
    },
  };
}

const DRAWIO = /drawio/i;
// GFM's tag filter (spec section 6.11): GitHub escapes the "<" of these tags in raw HTML.
const FILTERED_TAG =
  /<(\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?=[\t\n\f\r />]))/gi;

/**
 * Whether `markdown` could render a link to a `.drawio.svg` at all, so that other documents need
 * not be parsed. A rendered diagram path contains "drawio" once its destination is decoded. The
 * only decodings that can produce one of its letters are a numeric character reference, a
 * percent escape, and the two named references that yield ASCII letters, digits or "%" (`&fjlig;`
 * and `&percnt;`, from the full HTML table). A document in which "drawio" does not appear after
 * those decodings, applied in the renderer's order, cannot reference a diagram.
 * @param {string} markdown
 */
function mayLinkDiagram(markdown) {
  if (DRAWIO.test(markdown)) return true;
  const decoded = markdown
    .replace(/&#(?:[xX]([\da-fA-F]+)|(\d+));?/g, (reference, hex, decimal) => {
      const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      return code < 0x80 ? String.fromCharCode(code) : reference;
    })
    .replaceAll('&fjlig;', 'fj')
    .replaceAll('&percnt;', '%')
    .replace(/%([\da-fA-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
  return DRAWIO.test(decoded);
}

/**
 * The `<img src>` and `<a href>` values in a fragment of raw HTML, parsed as a browser parses it:
 * character references are decoded with the full HTML table, and text, comments and other
 * attributes never count. Each comes with its line in the fragment. An element the parser
 * re-creates while repairing misnested tags is counted once, at the tag that wrote it. Each raw
 * HTML node is parsed on its own, which matches GitHub: its sanitizer unwraps elements such as
 * `<template>` and `<noscript>`, and GFM's tag filter escapes `<textarea>`, `<title>`, `<script>`
 * and the other raw-text tags, so no surrounding tag stops an image inside it from rendering. For
 * the same reason scripting is off, so parse5 reads a `<noscript>` element's content as HTML.
 * @param {string} html
 */
function htmlLinks(html) {
  /** @type {{ line: number; url: string }[]} */
  const found = [];
  const seen = new Set();
  /** @param {HtmlParent} parent */
  const visit = (parent) => {
    for (const child of parent.childNodes) {
      if (!('tagName' in child)) continue;
      const wanted = child.tagName === 'img' ? 'src' : child.tagName === 'a' ? 'href' : undefined;
      const attribute = child.attrs.find((candidate) => candidate.name === wanted);
      const location = child.sourceCodeLocation;
      if (attribute && location && !seen.has(location.startOffset)) {
        seen.add(location.startOffset);
        found.push({ line: location.startLine, url: attribute.value });
      }
      visit(child);
      // GitHub's sanitizer unwraps <template>, so what parse5 keeps in its content renders.
      if ('content' in child) visit(child.content);
    }
  };
  visit(
    parseFragment(html.replace(FILTERED_TAG, '&lt;$1'), {
      scriptingEnabled: false,
      sourceCodeLocationInfo: true,
    }),
  );
  return found;
}

/**
 * The file path a destination names when it is a relative or root-relative link to a
 * `.drawio.svg`, once its query or fragment and percent-encoding are removed. URLs with a scheme
 * or host are not repository links.
 * @param {string} destination
 */
function diagramPath(destination) {
  if (/^(?:[A-Za-z][A-Za-z\d+.-]*:|\/\/)/.test(destination)) return undefined;
  let path = destination.replace(/[?#][\s\S]*$/, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // A stray "%" is kept as written.
  }
  return DIAGRAM.test(path) ? path : undefined;
}

/**
 * Every rendered link in `markdown` to a `.drawio.svg`, in document order, with its line.
 *
 * The Markdown is parsed with micromark, a CommonMark parser, with its GFM extensions, so block
 * boundaries, containers, code, raw HTML and references are read as a CommonMark renderer reads
 * them. A link counts where it renders an `<a href>` or `<img src>`: an inline link or image; a
 * full, collapsed or shortcut reference, through the first definition of its label; or an
 * `<img src>` or `<a href>` in raw HTML, which parse5 parses. Links in a footnote count only when
 * the footnote renders: it is the definition GFM selects for its label and a call to it was parsed
 * (see selectFootnotes). Nothing in code, HTML comments, raw HTML text or attributes, an image's
 * description (which renders as alt text), an unused definition or a footnote that does not
 * render counts. Destinations are taken as rendered, with escapes and character references
 * decoded. GitHub renders with cmark-gfm, which decodes character references before backslash
 * escapes, so an escaped `\&` followed by a reference is the one known destination it reads
 * differently. References are returned in line order.
 * @param {string} markdown
 * @returns {DiagramReference[]}
 */
export function diagramReferences(markdown) {
  if (!mayLinkDiagram(markdown)) return [];
  /** @type {FootnoteReference[]} */
  const calls = [];
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown(), footnoteCalls(calls)],
  });
  // Ordinary reference definitions: the first in the document wins, wherever it is.
  /** @type {Map<string, string>} */
  const definitions = new Map();
  for (const [node] of walk(tree, () => true))
    if (node.type === 'definition' && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
  /** @type {Map<string, MarkdownNode>} */
  const footnotes = new Map();
  selectFootnotes(tree, footnotes);
  // A selected footnote renders, once, when a call to its label was parsed anywhere, even in an
  // image description or in a footnote that does not render itself.
  const rendered = new Set(calls.map((call) => footnotes.get(call.identifier)));
  /** @type {DiagramReference[]} */
  const references = [];
  /** @param {number} line @param {string} target */
  const add = (line, target) => {
    const path = diagramPath(target);
    if (path !== undefined) references.push({ line, target, path });
  };
  /** @param {MarkdownNode} node */
  const content = (node) => node.type !== 'footnoteDefinition';
  // The document without any footnote body, then each rendered footnote's body on its own, without
  // the footnote definitions nested in it, which render (or not) separately.
  const bodies = [...rendered].map((footnote) =>
    walk(/** @type {MarkdownNode} */ (footnote), (node) => node === footnote || content(node)),
  );
  for (const nodes of [walk(tree, content), ...bodies])
    for (const [node, line] of nodes) {
      // micromark forms a reference only for a defined label.
      if (node.type === 'link' || node.type === 'image') add(line, node.url);
      else if (node.type === 'linkReference' || node.type === 'imageReference')
        add(line, /** @type {string} */ (definitions.get(node.identifier)));
      else if (node.type === 'html')
        for (const link of htmlLinks(node.value)) add(line + link.line - 1, link.url);
    }
  return references.sort((a, b) => a.line - b.line);
}

/**
 * Resolve a link path found in Markdown file `from` to a repository-relative path, as GitHub does:
 * relative to the file's directory, or to the repository root when it starts with `/`. Undefined
 * when it leaves the repository.
 * @param {string} from
 * @param {string} path
 */
export function resolveReference(from, path) {
  const resolved = path.startsWith('/')
    ? posix.normalize(path.slice(1))
    : posix.join(posix.dirname(from), path);
  return resolved === '..' || resolved.startsWith('../') ? undefined : resolved;
}

/**
 * Check every diagram and every rendered Markdown link to one.
 * @param {string[]} files repository-relative POSIX paths of every file in the checkout
 * @param {(path: string) => string} read returns the text of a listed file
 * @returns {{ diagrams: number; documents: number; problems: DiagramProblem[] }}
 */
export function checkDiagrams(files, read) {
  const present = new Set(files);
  const checked = [...present].filter((path) => !path.split('/').includes(FIXTURES)).sort();
  const diagrams = checked.filter((path) => DIAGRAM.test(path));
  const documents = checked.filter((path) => MARKDOWN.test(path));
  /** @type {DiagramProblem[]} */
  const problems = [];
  const linked = new Set();
  for (const document of documents) {
    for (const { line, target, path } of diagramReferences(read(document))) {
      const resolved = resolveReference(document, path);
      if (resolved === undefined)
        problems.push({
          path: document,
          line,
          message: `links to ${target}, which leaves the repository`,
        });
      else if (!present.has(resolved))
        problems.push({
          path: document,
          line,
          message: `links to ${target}, but ${resolved} does not exist`,
        });
      else if (!document.startsWith(INDEX_DIRECTORY)) linked.add(resolved);
    }
  }
  for (const diagram of diagrams) {
    try {
      openDiagram(read(diagram));
    } catch (error) {
      problems.push({
        path: diagram,
        message: `does not open as a draw.io diagram: ${/** @type {Error} */ (error).message}`,
      });
    }
    if (!linked.has(diagram))
      problems.push({
        path: diagram,
        message: `is not linked from any Markdown file outside ${INDEX_DIRECTORY}`,
      });
  }
  return { diagrams: diagrams.length, documents: documents.length, problems };
}

/** @param {DiagramProblem} problem */
export function formatProblem({ path, line, message }) {
  return `${path}${line === undefined ? '' : `:${line}`}: ${message}`;
}
