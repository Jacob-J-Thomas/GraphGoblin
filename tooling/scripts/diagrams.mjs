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
 * to it: a complete inline link, a reference link whose definition names it, or an HTML `<img src>`
 * or `<a href>`. The index in docs/diagrams/README.md does not count. A rendered link to a
 * `.drawio.svg` that is not among the listed files is broken. Paths with a `__fixtures__` segment
 * are test fixtures: they are not checked themselves, though a link to one resolves.
 *
 * The check establishes that each diagram opens and is reachable from the docs, never that it is
 * accurate. See docs/diagrams/README.md.
 */
import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * @typedef {{ name: string; attributes: Record<string, string>; children: XmlElement[]; text: string }} XmlElement
 * @typedef {{ line: number; target: string; path: string }} DiagramReference
 * @typedef {{ path: string; line?: number; message: string }} DiagramProblem
 */

/** The diagram index. A link from Markdown under it must resolve, but does not count as linked. */
export const INDEX_DIRECTORY = 'docs/diagrams/';
const FIXTURES = '__fixtures__';
const DIAGRAM = /\.drawio\.svg$/i;
const MARKDOWN = /\.md$/i;
const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);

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

/** @param {string} text */
const blank = (text) => text.replace(/[^\r\n]/g, ' ');

/** @param {string} label CommonMark label matching: case-folded, whitespace collapsed. */
const normalizeLabel = (label) =>
  label
    .trim()
    .replace(/[ \t\r\n]+/g, ' ')
    .toLowerCase()
    .toUpperCase();

/**
 * The absolute column of the first character after the leading spaces and tabs of `text`, which
 * starts at column `start`, with tab stops every four columns, and how many characters they span.
 * @param {string} text @param {number} start
 */
function leading(text, start) {
  let column = start;
  let length = 0;
  for (; length < text.length; length++) {
    if (text[length] === ' ') column++;
    else if (text[length] === '\t') column += 4 - (column % 4);
    else break;
  }
  return { column, length };
}

const BLANK = /^[ \t]*$/;
const QUOTE = /^(?: {0,3}>[ \t]?)*/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const HEADING = /^#{1,6}(?:[ \t]|$)/;
const THEMATIC_BREAK = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SETEXT = /^(?:=+|-+)[ \t]*$/;
const LIST_MARKER = /^(?:[-+*]|(\d{1,9})[.)])(?=[ \t]|$)/;
// A link reference definition: a label, a colon, a destination after optional whitespace with at
// most one line break, then an optional title, and nothing else on its last line.
const DEFINITION = new RegExp(
  String.raw`^\[((?:[^\\\[\]\n]|\\.){1,999})\]:[ \t]*\n?[ \t]*` +
    String.raw`(?:<((?:[^\\<>\n]|\\.)*)>|(?!<)((?:[^\\\s()]|\\.|\((?:[^\\\s()]|\\.)*\))+))` +
    String.raw`(?:(?:[ \t]+|[ \t]*\n[ \t]*)` +
    String.raw`(?:"(?:[^\\"]|\\[\s\S])*"|'(?:[^\\']|\\[\s\S])*'|\((?:[^\\()]|\\[\s\S])*\)))?` +
    String.raw`[ \t]*(?=\n|$)`,
);

/**
 * The marker of the fence `rest` opens; a backtick fence's info string cannot hold a backtick.
 * @param {string} rest
 */
function fenceOf(rest) {
  const found = FENCE.exec(rest);
  return found && !(found[1][0] === '`' && found[2].includes('`')) ? found[1] : undefined;
}

/**
 * Whether `rest`, a line without its indentation, starts a block other than a paragraph.
 * @param {string} rest
 */
const startsBlock = (rest) =>
  fenceOf(rest) !== undefined ||
  HEADING.test(rest) ||
  THEMATIC_BREAK.test(rest) ||
  rest.startsWith('>') ||
  rest.startsWith('<!--') ||
  LIST_MARKER.test(rest);

/**
 * The block structure links depend on, after CommonMark. Returns the lines with everything that
 * cannot hold a rendered link blanked to spaces (fenced and indented code, HTML comment blocks and
 * link reference definitions) and the definitions, the first for each label winning.
 *
 * List items are followed by their content column, so a continuation indented under an item is
 * not taken for code, and a paragraph continues lazily. Block quote markers are stripped where a
 * line starts with them. Other HTML blocks are read as paragraphs, and a list or code block nested
 * inside a block quote inside a list is approximated.
 * @param {string[]} lines
 */
function scanBlocks(lines) {
  const kept = [...lines];
  /** @type {Map<string, string>} */
  const definitions = new Map();
  /** @type {number[]} */
  const items = [];
  let paragraph = false;
  let comment = false;
  /** @type {{ marker: string; base: number } | undefined} */
  let fence;

  /**
   * The lines a definition starting with `rest` on line `index` spans, or 0.
   * @param {string} rest @param {number} index
   */
  const definition = (rest, index) => {
    let end = index + 1;
    while (end < lines.length && end <= index + 20 && !BLANK.test(lines[end])) end++;
    const found = DEFINITION.exec([rest, ...lines.slice(index + 1, end)].join('\n'));
    if (!found || !/\S/.test(found[1])) return 0;
    const label = normalizeLabel(found[1]);
    if (!definitions.has(label)) definitions.set(label, found[2] ?? found[3]);
    return found[0].split('\n').length;
  };

  /**
   * Classify `content`, the part of line `index` from absolute column `start`, inside block quote
   * markers ending at column `base`: 'text', 'code', or the number of lines a definition spans.
   * @param {string} content @param {number} start @param {number} base @param {number} index
   * @returns {'text' | 'code' | number}
   */
  const block = (content, start, base, index) => {
    const { column, length } = leading(content, start);
    const rest = content.slice(length);
    while (items.length > 0 && column < /** @type {number} */ (items.at(-1))) {
      if (paragraph && !startsBlock(rest)) return 'text';
      items.pop();
      paragraph = false;
    }
    const container = Math.max(items.at(-1) ?? 0, base);
    if (column - container >= 4) return paragraph ? 'text' : 'code';
    const marker = fenceOf(rest);
    if (marker !== undefined) {
      fence = { marker, base: container };
      paragraph = false;
      return 'code';
    }
    if (rest.startsWith('<!--')) {
      comment = !rest.slice(4).includes('-->');
      paragraph = false;
      return 'code';
    }
    if (!paragraph && rest.startsWith('[')) {
      const spanned = definition(rest, index);
      if (spanned > 0) return spanned;
    }
    // A thematic break, an ATX heading or a setext underline ends any paragraph.
    if (THEMATIC_BREAK.test(rest) || HEADING.test(rest) || (paragraph && SETEXT.test(rest))) {
      paragraph = false;
      return 'text';
    }
    const list = LIST_MARKER.exec(rest);
    if (list) {
      const markerEnd = column + list[0].length;
      const after = leading(rest.slice(list[0].length), markerEnd);
      const empty = list[0].length + after.length === rest.length;
      // Only a non-empty bullet item, or an ordered one starting at 1, can interrupt a paragraph.
      if (!paragraph || (!empty && (list[1] === undefined || Number(list[1]) === 1))) {
        const wide = after.column - markerEnd >= 5;
        items.push(empty || wide ? markerEnd + 1 : after.column);
        paragraph = false;
        if (empty) return 'text';
        return wide
          ? block(rest.slice(list[0].length), markerEnd, base, index)
          : block(rest.slice(list[0].length + after.length), after.column, base, index);
      }
    }
    paragraph = true;
    return 'text';
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (comment) {
      kept[index] = blank(line);
      comment = !line.includes('-->');
      continue;
    }
    const quote = /** @type {RegExpExecArray} */ (QUOTE.exec(line))[0];
    const start = leading(quote.replace(/>/g, ' '), 0).column;
    const content = line.slice(quote.length);
    if (fence) {
      const { column, length } = leading(content, start);
      const rest = content.slice(length);
      if (rest === '' || column >= fence.base) {
        kept[index] = blank(line);
        const close = FENCE.exec(rest);
        if (
          close?.[1][0] === fence.marker[0] &&
          close[1].length >= fence.marker.length &&
          close[2].trim() === '' &&
          column - fence.base < 4
        )
          fence = undefined;
        continue;
      }
      // A line outdented from the fence's list item or block quote ends both.
      fence = undefined;
    }
    if (BLANK.test(content)) {
      paragraph = false;
      continue;
    }
    const kind = block(content, start, start, index);
    if (kind === 'code') kept[index] = blank(line);
    else if (typeof kind === 'number') {
      for (let spanned = 0; spanned < kind; spanned++)
        kept[index + spanned] = blank(lines[index + spanned]);
      index += kind - 1;
    }
  }
  return { kept, definitions };
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const BLANK_LINE = /\n[ \t]*(?:\n|$)/y;
const WHITESPACE = /[ \t]*(?:\n[ \t]*)?/y;
const POINTY_DESTINATION = /(?:[^\\<>\n]|\\.)*>/y;
const TITLE = /"(?:[^\\"]|\\[\s\S])*"|'(?:[^\\']|\\[\s\S])*'|\((?:[^\\()]|\\[\s\S])*\)/y;
const REFERENCE_LABEL = /(?:[^\\[\]]|\\[\s\S]){0,999}\]/y;
// Inline HTML comments and code spans, whichever starts first, within one paragraph.
const INLINE_HIDDEN =
  /<!--(?:(?!\n[ \t]*\n)[\s\S])*?-->|(?<![`\\])(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;
const HTML_TAG =
  /(?<!\\)<(img|a)((?:[ \t\r\n]+[^\s"'>/=]+(?:[ \t\r\n]*=[ \t\r\n]*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)[ \t\r\n]*\/?>/gi;
const HTML_ATTRIBUTE =
  /([^\s"'>/=]+)(?:[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const CHARACTER_REFERENCE = /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));/g;
/** @type {Record<string, string>} */
const HTML_ENTITIES = { ...ENTITIES, nbsp: String.fromCharCode(0xa0) };

/** @param {RegExp} pattern @param {string} text @param {number} at */
const stickyEnd = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : -1;
};

/**
 * The inline link that starts at `j`, just after a link text's `]`, in the masked `text`:
 * `(destination "title")` with optional whitespace and at most one line break around its parts.
 * @param {string} text @param {number} j
 */
function inlineLink(text, j) {
  if (text[j] !== '(') return undefined;
  let k = stickyEnd(WHITESPACE, text, j + 1);
  let from = k;
  let to;
  if (text[k] === '<') {
    const end = stickyEnd(POINTY_DESTINATION, text, k + 1);
    if (end === -1) return undefined;
    from = k + 1;
    to = end - 1;
    k = end;
  } else {
    // A bare destination: no whitespace or control characters, parentheses balanced.
    let depth = 0;
    for (; k < text.length; k++) {
      const char = text[k];
      if (char === '\\' && PUNCTUATION.test(text[k + 1] ?? '')) k++;
      else if (char === '(') depth++;
      else if (char === ')' && depth > 0) depth--;
      else if (char === ')' || char <= ' ' || char === '\x7f') break;
    }
    if (depth !== 0) return undefined;
    to = k;
  }
  const afterDestination = k;
  k = stickyEnd(WHITESPACE, text, k);
  if (k > afterDestination) {
    const end = stickyEnd(TITLE, text, k);
    if (end !== -1 && !/\n[ \t]*\n/.test(text.slice(k, end))) k = stickyEnd(WHITESPACE, text, end);
  }
  return text[k] === ')' ? { from, to, end: k + 1 } : undefined;
}

/**
 * Every link, image or HTML element in `markdown` that renders a link to a destination, with the
 * destination as written and the offset in the joined lines where it renders.
 * @param {string} markdown
 */
function renderedDestinations(markdown) {
  const { kept, definitions } = scanBlocks(markdown.split(/\r?\n/));
  const original = kept.join('\n');
  const text = original.replace(INLINE_HIDDEN, blank);
  /** @type {{ at: number; destination: string; html: boolean }[]} */
  const found = [];
  /** @type {{ start: number; textStart: number; image: boolean; active: boolean }[]} */
  const openers = [];
  /** @type {[number, number][]} */
  const descriptions = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\\' && PUNCTUATION.test(text[i + 1] ?? '')) i++;
    else if (char === '\n' && stickyEnd(BLANK_LINE, text, i) !== -1) openers.length = 0;
    else if (char === '!' && text[i + 1] === '[') {
      openers.push({ start: i, textStart: i + 2, image: true, active: true });
      i++;
    } else if (char === '[')
      openers.push({ start: i, textStart: i + 1, image: false, active: true });
    else if (char === ']') {
      const opener = openers.pop();
      if (!opener?.active) continue;
      const inline = inlineLink(text, i + 1);
      let destination;
      let end;
      if (inline) {
        destination = original.slice(inline.from, inline.to);
        end = inline.end;
      } else {
        // A full [label], a collapsed [] or a shortcut reference, resolved through a definition.
        let label = original.slice(opener.textStart, i);
        end = i + 1;
        const close = text[i + 1] === '[' ? stickyEnd(REFERENCE_LABEL, text, i + 2) : -1;
        if (close !== -1) {
          const inner = original.slice(i + 2, close - 1);
          if (inner !== '') label = inner;
          end = close;
        }
        destination = definitions.get(normalizeLabel(label));
        if (destination === undefined) continue;
      }
      if (opener.image) {
        // An image's description renders as plain alt text: links and images inside it do not.
        while ((found.at(-1)?.at ?? -1) > opener.start) found.pop();
        descriptions.push([opener.textStart, i]);
      } else {
        // Links cannot contain links, so earlier link openers stay literal.
        for (const earlier of openers) if (!earlier.image) earlier.active = false;
      }
      found.push({ at: opener.start, destination, html: false });
      i = end - 1;
    }
  }
  for (const tag of text.matchAll(HTML_TAG)) {
    if (descriptions.some(([from, to]) => tag.index >= from && tag.index < to)) continue;
    const wanted = tag[1].toLowerCase() === 'img' ? 'src' : 'href';
    const attributes = original.slice(tag.index + 1 + tag[1].length, tag.index + tag[0].length);
    for (const attribute of attributes.matchAll(HTML_ATTRIBUTE)) {
      if (attribute[1].toLowerCase() !== wanted) continue;
      const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? '';
      found.push({ at: tag.index, destination: value, html: true });
      break;
    }
  }
  return { text, found: found.sort((a, b) => a.at - b.at) };
}

/**
 * The character a numeric or named character reference stands for, as CommonMark and HTML decode
 * it: an invalid code point becomes U+FFFD.
 * @param {string | undefined} decimal
 * @param {string | undefined} hex
 * @param {string | undefined} named
 */
function character(decimal, hex, named) {
  if (named) return HTML_ENTITIES[named];
  const code =
    decimal === undefined ? Number.parseInt(/** @type {string} */ (hex), 16) : Number(decimal);
  return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
    ? REPLACEMENT_CHARACTER
    : String.fromCodePoint(code);
}

/**
 * A destination as GitHub renders it. Character references are decoded first and, in Markdown
 * only, backslash escapes are removed after, in cmark-gfm's order. Of the named references, the
 * five XML entities and `&nbsp;` are decoded; others stay as written.
 * @param {string} destination @param {boolean} html
 */
function decodeDestination(destination, html) {
  const decoded = destination.replace(CHARACTER_REFERENCE, (_, decimal, hex, named) =>
    character(decimal, hex, named),
  );
  return html ? decoded : decoded.replace(/\\([!-/:-@[-`{-~])/g, '$1');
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
 * Every rendered link in `markdown` to a `.drawio.svg`, in document order: complete, unescaped
 * inline links and images; full, collapsed and shortcut references whose definition (the first
 * for its label) names the diagram, reported where the reference renders; and HTML `<img src>` and
 * `<a href>`. Nothing in fenced or indented code, code spans, HTML comments, an image's description
 * (which renders as alt text) or the definitions themselves counts. Markdown destinations lose
 * backslash escapes, and character references are decoded in both forms. Checked against GitHub's
 * renderer case by case; the block structure approximates CommonMark where noted in scanBlocks.
 * @param {string} markdown
 * @returns {DiagramReference[]}
 */
export function diagramReferences(markdown) {
  const { text, found } = renderedDestinations(markdown);
  /** @type {DiagramReference[]} */
  const references = [];
  for (const { at, destination, html } of found) {
    const path = diagramPath(decodeDestination(destination, html));
    if (path !== undefined)
      references.push({ line: text.slice(0, at).split('\n').length, target: destination, path });
  }
  return references;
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
