/**
 * draw.io diagram checks behind `pnpm check:diagrams` (#624). Pure logic over repository paths and
 * file contents; `check-diagrams.mjs` lists the files with Git and reads them.
 *
 * A diagram is a `*.drawio.svg` file. It opens when draw.io could load it for editing: the file is
 * well-formed XML with an `<svg>` root whose `content` attribute holds an `<mxfile>` with at least
 * one `<diagram>` page, every page's graph model decodes, and some page draws something (a vertex
 * or edge cell, beyond the root cell and default layer every model has). A page holds its
 * `<mxGraphModel>` inline (draw.io's uncompressed form) or as text that is base64 of raw-deflated,
 * URI-encoded XML (its compressed form, decoded as draw.io's `Graph.decompress` does). A page with
 * neither is an empty page.
 *
 * A diagram is linked when a Markdown file outside docs/diagrams/ links to it or embeds it through a
 * relative link; the index in docs/diagrams/README.md does not count. A Markdown link to a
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

// XML whitespace, and an XML name approximated by Unicode letters, marks, digits and `_.:-`.
const SPACE = '[ \\t\\r\\n]';
const NAME = '[\\p{L}_:][\\p{L}\\p{M}\\p{N}_.:\\u00B7-]*';
const START_TAG = new RegExp(`<(${NAME})`, 'uy');
const ATTRIBUTE = new RegExp(
  `${SPACE}+(${NAME})${SPACE}*=${SPACE}*(?:"([^"<]*)"|'([^'<]*)')`,
  'uy',
);
const TAG_END = new RegExp(`${SPACE}*(/?)>`, 'uy');
const END_TAG = new RegExp(`</(${NAME})${SPACE}*>`, 'uy');
const DOCTYPE = new RegExp(
  `<!DOCTYPE${SPACE}+${NAME}(?:${SPACE}+(?:"[^"]*"|'[^']*'|[^\\s"'>\\[]+))*${SPACE}*>`,
  'uy',
);
const REFERENCE = /&(?:#(\d+);|#x([\da-fA-F]+);|(lt|gt|amp|quot|apos);)?/g;
/** @type {Record<string, string>} */
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/**
 * Check that `text` is well-formed XML and return its root element as a light tree.
 *
 * This is a well-formedness scanner for the XML draw.io writes, not a general XML parser. It
 * accepts a byte-order mark, the XML declaration and other processing instructions, comments, one
 * DOCTYPE before the root (without an internal subset), CDATA sections, start, end and empty-element
 * tags with quoted attributes, the five predefined entities and numeric character references. It
 * refuses unclosed or mismatched tags (a truncated file), a second root element, text outside the
 * root, malformed or duplicate attributes, `<` in an attribute value, and any other `&`. It does not
 * check namespaces, the characters allowed in text, `--` inside comments or the DTD itself, and it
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
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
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
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
        fail(`character reference ${reference} names no valid character`, at + offset);
      return String.fromCodePoint(code);
    });
  /** @param {string} opener @param {string} closer @param {string} what */
  const skip = (opener, closer, what) => {
    const end = text.indexOf(closer, index + opener.length);
    if (end === -1) fail(`unterminated ${what}`);
    return end + closer.length;
  };

  while (index < text.length) {
    const next = text.indexOf('<', index);
    if (next !== index) {
      const end = next === -1 ? text.length : next;
      const raw = text.slice(index, end);
      const parent = open.at(-1);
      if (parent) parent.text += decode(raw, index);
      else if (/[^ \t\r\n]/.test(raw)) fail('text outside the root element');
      index = end;
    } else if (text.startsWith('<!--', index)) {
      index = skip('<!--', '-->', 'comment');
    } else if (text.startsWith('<?', index)) {
      index = skip('<?', '?>', 'processing instruction');
    } else if (text.startsWith('<![CDATA[', index)) {
      const parent = open.at(-1);
      if (!parent) fail('CDATA section outside the root element');
      const end = skip('<![CDATA[', ']]>', 'CDATA section');
      parent.text += text.slice(index + '<![CDATA['.length, end - ']]>'.length);
      index = end;
    } else if (text.startsWith('<!DOCTYPE', index)) {
      if (root) fail('DOCTYPE after the root element');
      if (!match(DOCTYPE)) fail('malformed DOCTYPE (an internal subset is not supported)');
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
 * @param {XmlElement} page @param {number} index
 */
function pageModel(page, index) {
  const name = page.attributes.name;
  const label = `page ${index + 1}${name === undefined ? '' : ` ("${name}")`}`;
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
 * Count vertex and edge cells, including those wrapped in `<UserObject>` or `<object>`.
 * @param {XmlElement} element
 * @returns {number}
 */
function drawnCells(element) {
  return element.children.reduce(
    (count, child) =>
      count +
      Number(
        child.name === 'mxCell' &&
          (child.attributes.vertex === '1' || child.attributes.edge === '1'),
      ) +
      drawnCells(child),
    0,
  );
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
    const model = pageModel(page, index);
    if (model) cells += drawnCells(model);
  });
  if (cells === 0)
    throw new Error('no page draws anything: there is no vertex or edge beyond the root cells');
  return { pages: pages.length, cells };
}

/** @param {string} text */
const blank = (text) => text.replace(/[^\r\n]/g, ' ');

/**
 * Blank out what GitHub does not render as links, keeping every line break: fenced code blocks
 * (at any indentation, so fences inside list items count), then HTML comments and code spans,
 * whichever starts first. Indented code blocks are not recognized.
 * @param {string} markdown
 */
function maskMarkdown(markdown) {
  /** @type {string | undefined} */
  let fence;
  const lines = markdown.split('\n').map((line) => {
    const marker = /^[ \t]*(`{3,}|~{3,})([^\r]*)\r?$/.exec(line);
    if (fence !== undefined) {
      if (marker?.[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim())
        fence = undefined;
      return '';
    }
    // A backtick fence's info string cannot contain a backtick; such a line opens a code span.
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1];
      return '';
    }
    return line;
  });
  // A code span ends at the next backtick run of the same length within its paragraph.
  return lines
    .join('\n')
    .replace(
      /<!--[\s\S]*?(?:-->|$)|(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\r?\n)[\s\S])*?(?<!`)\1(?!`)/g,
      blank,
    );
}

const DESTINATIONS = [
  // Inline links and images: [text](destination "title"), the destination optionally in <...>.
  /\]\([ \t]*(?:\r?\n[ \t]*)?(?:<([^<>\r\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))+))/g,
  // Reference definitions: [label]: destination "title".
  /^[ \t]{0,3}\[(?:[^\]\\\r\n]|\\.)+\]:[ \t]*(?:<([^<>\r\n]*)>|(\S+))/gm,
  // HTML images and anchors, which GitHub renders inside Markdown.
  /<(?:img|a)\b[^<>]*?[ \t\r\n](?:src|href)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+))/gi,
];

/**
 * The file path a link destination names when it is a relative or root-relative link to a
 * `.drawio.svg`, after backslash escapes, the query or fragment and percent-encoding are removed.
 * URLs with a scheme or host are not repository links.
 * @param {string} destination
 */
function diagramPath(destination) {
  const unescaped = destination.replace(/\\([!-/:-@[-`{-~])/g, '$1');
  if (/^(?:[A-Za-z][A-Za-z\d+.-]*:|\/\/)/.test(unescaped)) return undefined;
  let path = unescaped.replace(/[?#][\s\S]*$/, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // A stray "%" is kept as written.
  }
  return DIAGRAM.test(path) ? path : undefined;
}

/**
 * Every relative link, image, reference definition or HTML `src` or `href` in `markdown` that
 * targets a `.drawio.svg`, in line order. Links inside fenced code, code spans and HTML comments
 * are skipped. Reference-style uses (`[text][label]`) count through their definition.
 * @param {string} markdown
 * @returns {DiagramReference[]}
 */
export function diagramReferences(markdown) {
  const text = maskMarkdown(markdown);
  /** @type {DiagramReference[]} */
  const references = [];
  for (const pattern of DESTINATIONS) {
    for (const found of text.matchAll(pattern)) {
      const target = /** @type {string} */ (found.slice(1).find((group) => group !== undefined));
      const path = diagramPath(target);
      if (path !== undefined)
        references.push({ line: text.slice(0, found.index).split('\n').length, target, path });
    }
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
 * Check every diagram and every Markdown link to one.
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
