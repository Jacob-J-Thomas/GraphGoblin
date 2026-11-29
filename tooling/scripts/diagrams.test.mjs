import { test } from 'vitest';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import {
  INDEX_DIRECTORY,
  checkDiagrams,
  diagramReferences,
  formatProblem,
  openDiagram,
  parseXml,
  resolveReference,
} from './diagrams.mjs';

const fixture = (name) =>
  readFileSync(new URL(`./__fixtures__/diagrams/${name}.drawio.svg`, import.meta.url), 'utf8');
// Real draw.io 32.7.4 exports, except the compressed and corrupt forms, built as draw.io's
// Graph.compress writes them and checked by reopening them in draw.io desktop.
const uncompressed = fixture('valid-uncompressed');
const compressed = fixture('valid-compressed');

const escapeXml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A minimal `.drawio.svg` whose content attribute holds `content`. */
const svg = (content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" content="${escapeXml(content)}"><rect width="8" height="8"/></svg>`;
const mxfile = (...pages) => `<mxfile host="test">${pages.join('')}</mxfile>`;
const page = (body, name = 'Page') => `<diagram id="p" name="${name}">${body}</diagram>`;
const model = (...cells) =>
  `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('')}</root></mxGraphModel>`;
const vertex =
  '<mxCell id="v" value="Box" vertex="1" parent="1"><mxGeometry width="80" height="40" as="geometry"/></mxCell>';
/** draw.io's compressed page form: base64 of raw-deflated, URI-encoded XML. */
const compress = (xml) => deflateRawSync(Buffer.from(encodeURIComponent(xml))).toString('base64');
const base64 = (text) => Buffer.from(text).toString('base64');
const NO_LAYER =
  'no page draws anything: no vertex or edge belongs, through its parents, to a layer';
const refusedWith = (file, prefix) =>
  assert.throws(
    () => openDiagram(file),
    (error) => {
      assert.ok(
        error.message.startsWith(prefix),
        `${error.message}\ndoes not start with\n${prefix}`,
      );
      return true;
    },
  );
const linesAndPaths = (markdown) =>
  diagramReferences(markdown).map(({ line, path }) => [line, path]);

test('real draw.io exports open in both the uncompressed and the compressed form', () => {
  // A dashed container, two labelled boxes, a step circle wrapped in a UserObject and an edge.
  assert.deepEqual(openDiagram(uncompressed), { pages: 1, cells: 5 });
  assert.deepEqual(openDiagram(compressed), { pages: 1, cells: 5 });
  assert.match(uncompressed, /content="&lt;mxfile[^"]*&lt;mxGraphModel/);
  assert.doesNotMatch(compressed, /mxGraphModel/);
});

test('fixtures draw.io cannot open, or that draw nothing, are refused with the reason', () => {
  assert.throws(() => openDiagram(fixture('no-content')), {
    message:
      'its <svg> root has no content attribute, so it embeds no diagram ' +
      '(export with "Include a copy of my diagram", -e on the command line)',
  });
  assert.throws(() => openDiagram(fixture('corrupt-content')), {
    message:
      'page 1 ("Smoke") is not a valid compressed diagram: its data does not inflate ' +
      '(unexpected end of file)',
  });
  assert.throws(() => openDiagram(fixture('empty-model')), {
    message: `${NO_LAYER} of the root cell`,
  });
});

test('a truncated file or embedded diagram is refused as XML that is not well-formed', () => {
  assert.throws(() => openDiagram(uncompressed.slice(0, uncompressed.lastIndexOf('</svg>'))), {
    message:
      'the file is not well-formed XML: <svg> is never closed; the file may be truncated at line 4',
  });
  const content = mxfile(page(model(vertex)));
  assert.throws(() => openDiagram(svg(content.slice(0, content.indexOf('</diagram>')))), {
    message: /^its content attribute is not well-formed XML: <diagram> is never closed/,
  });
  assert.throws(() => openDiagram(svg(content.slice(0, -5))), {
    message: 'its content attribute is not well-formed XML: malformed end tag at line 1',
  });
});

test('the SVG root, the embedded mxfile and every page are checked', () => {
  const unpadded = compress(model(vertex)).replace(/=+$/, '');
  const wrapped = compress(model(vertex)).replace(/(.{8})/g, '$1\n  ');
  for (const [file, expected] of [
    ['<html/>', 'its root element is <html>, not <svg>'],
    [svg('not xml'), /^its content attribute is not well-formed XML: text outside the root/],
    [svg(model(vertex)), 'its content attribute holds <mxGraphModel>, not <mxfile>'],
    [svg(mxfile()), 'its <mxfile> has no <diagram> page'],
    [
      svg(mxfile(page('%%%%'))),
      'page 1 ("Page") is not a valid compressed diagram: its text is not base64',
    ],
    [
      svg(mxfile('<diagram>AAAAA</diagram>')),
      /^page 1 is not a valid compressed diagram: its text/,
    ],
    [svg(mxfile(page(base64('hello')))), /^page 1 \("Page"\) .*: its data does not inflate \(/],
    [
      svg(mxfile(page(deflateRawSync(Buffer.from('%E0%A4%A')).toString('base64')))),
      'page 1 ("Page") is not a valid compressed diagram: its inflated data is not URI-encoded text',
    ],
    [
      svg(mxfile(page(compress('<mxGraphModel>')))),
      /^page 1 \("Page"\) decompresses to XML that is not well-formed: <mxGraphModel> is never/,
    ],
    [
      svg(mxfile(page(compress('<root/>')))),
      'page 1 ("Page") decompresses to <root>, not <mxGraphModel>',
    ],
    [svg(mxfile(page(model(vertex)), page('!', 'Two'))), /^page 2 \("Two"\) is not a valid/],
    [svg(mxfile(page(unpadded))), { pages: 1, cells: 1 }],
    [svg(mxfile(page(`\n  ${wrapped}\n`))), { pages: 1, cells: 1 }],
  ]) {
    if (typeof expected === 'object' && !(expected instanceof RegExp))
      assert.deepEqual(openDiagram(file), expected);
    else assert.throws(() => openDiagram(file), { message: expected }, file);
  }
});

test('a cell is drawn only when its parents reach a layer whose parent is the root cell', () => {
  const opens = (...cells) => openDiagram(svg(mxfile(page(model(...cells)))));
  const edge = '<mxCell id="e" edge="1" parent="1"/>';
  const wrapped = '<UserObject label="Step" id="u"><mxCell vertex="1" parent="1"/></UserObject>';
  const contained = '<mxCell id="c" vertex="1" parent="1"/><mxCell id="in" vertex="1" parent="c"/>';
  // An <object> without an id of its own takes its inner cell's; a cell may have no id at all.
  const object = '<object label="x"><mxCell id="o" vertex="1" parent="1"/></object>';
  assert.deepEqual(opens(vertex, edge, wrapped), { pages: 1, cells: 3 });
  assert.deepEqual(opens(contained), { pages: 1, cells: 2 });
  assert.deepEqual(opens(object, '<mxCell vertex="1" parent="o"/>'), { pages: 1, cells: 2 });
  assert.deepEqual(
    openDiagram(svg(mxfile(page(''), page(' \n '), page(model()), page(compress(model(edge)))))),
    { pages: 4, cells: 1 },
  );
  for (const body of [
    model('<mxCell id="2" parent="0"/>'), // an empty second layer
    model('<mxCell id="x" vertex="1" parent="0"/>'), // on the root cell, not on a layer
    model('<mxCell id="x" vertex="1" parent="missing"/>'), // disconnected
    model('<mxCell id="x" vertex="1"/>'), // without a parent
    model('<mxCell id="a" vertex="1" parent="b"/><mxCell id="b" vertex="1" parent="a"/>'), // a cycle
    model('<other id="x"/>', '<UserObject id="w"/>'), // nothing wraps a cell
    `<mxGraphModel>${vertex}</mxGraphModel>`, // outside <root>
    `<mxGraphModel><root>${vertex}</root></mxGraphModel>`, // no root cell or layer
    '<mxGraphModel/>',
    '<other/>',
  ])
    assert.throws(() => openDiagram(svg(mxfile(page(body)))), { message: /^no page draws/ }, body);
  assert.throws(() => opens('<mxCell id="1" parent="0"/>'), {
    message: 'page 1 ("Page") has two cells with id "1"',
  });
});

test('parseXml accepts the XML draw.io writes and decodes references', () => {
  const astral = String.fromCodePoint(0x1f600);
  const root = parseXml(
    String.fromCharCode(0xfeff) +
      "<?xml version='1.0' encoding='UTF-8' standalone='no'?>\n<!-- note -->\n" +
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/svg11.dtd">\n' +
      '<?xml-stylesheet href="a.css"?>\n' +
      `<a x='1' y="&lt;&#65;&#x42;&apos;&quot;&gt;&amp;" z = "">` +
      `<b/><![CDATA[<raw> & ]] ]]>t&#10;${astral}<?pi?><c></c ><!---->x]]y</a>\n<!-- after -->\n`,
  );
  assert.equal(root.name, 'a');
  assert.deepEqual({ ...root.attributes }, { x: '1', y: `<AB'">&`, z: '' });
  assert.deepEqual(
    root.children.map((child) => child.name),
    ['b', 'c'],
  );
  assert.equal(root.text, `<raw> & ]] t\n${astral}x]]y`);
  assert.equal(parseXml('<a:b xmlns:a="u" data-x.y="1"/>').name, 'a:b');
});

test('parseXml refuses what is not well-formed, naming the problem and its line', () => {
  const character = (code) => String.fromCharCode(code);
  for (const [xml, message] of [
    ['', 'no root element at line 1'],
    ['<!-- only -->\n', 'no root element at line 2'],
    ['<a>', '<a> is never closed; the file may be truncated at line 1'],
    ['<a></b>', 'end tag </b> does not close <a> at line 1'],
    ['</a>', 'end tag </a> has no start tag at line 1'],
    ['<a></a>\n<b/>', 'second root element <b> at line 2'],
    ['x<a/>', 'text outside the root element at line 1'],
    ['<a/>x', 'text outside the root element at line 1'],
    [`<a>\n${character(1)}</a>`, 'character U+0001 is not allowed in XML at line 2'],
    [`<a x="${character(0x1f)}"/>`, 'character U+001F is not allowed in XML at line 1'],
    [`<a>${character(0xd800)}</a>`, 'character U+D800 is not allowed in XML at line 1'],
    [`<a>${character(0xfffe)}</a>`, 'character U+FFFE is not allowed in XML at line 1'],
    ['<a>x]]>y</a>', '"]]>" in character data at line 1'],
    ['<a><!-- x</a>', 'unterminated comment at line 1'],
    ['<a><!-- x --', 'unterminated comment at line 1'],
    ['<a><!-- a -- b --></a>', '"--" inside a comment at line 1'],
    ['<a><!-- a ---></a>', '"--" inside a comment at line 1'],
    ['<a/>\n<?xml version="1.0"?>', 'XML declaration not at the start of the document at line 2'],
    [' <?xml version="1.0"?><a/>', 'XML declaration not at the start of the document at line 1'],
    ['<?xml?><a/>', 'malformed XML declaration "<?xml" at line 1'],
    ['<?xml version="2.0"?><a/>', 'malformed XML declaration "<?xml" at line 1'],
    ['<?XML version="1.0"?><a/>', 'malformed XML declaration "<?XML" at line 1'],
    ['<a><? x?></a>', 'malformed processing instruction at line 1'],
    ['<a><?pi x</a>', 'unterminated processing instruction at line 1'],
    ['<a><![CDATA[x</a>', 'unterminated CDATA section at line 1'],
    ['<![CDATA[x]]><a/>', 'CDATA section outside the root element at line 1'],
    ['<!DOCTYPE a [<!ENTITY e "x">]><a/>', /^malformed DOCTYPE \(an internal subset/],
    ['<!DOCTYPE a>\n<!DOCTYPE a><a/>', 'second DOCTYPE at line 2'],
    ['<a><!DOCTYPE a></a>', 'DOCTYPE after the root element at line 1'],
    ['<a x="1" x="2"/>', 'duplicate attribute x on <a> at line 1'],
    ['<a x=1/>', 'malformed start tag <a> at line 1'],
    ['<a x="1"y="2"/>', 'malformed start tag <a> at line 1'],
    ['<a x="<"/>', 'malformed start tag <a> at line 1'],
    ['<a>&nbsp;</a>', '"&" starts no character or predefined entity reference at line 1'],
    ['<a x="\n\n&"/>', '"&" starts no character or predefined entity reference at line 3'],
    ['<a>&#0;</a>', 'character reference &#0; names no valid character at line 1'],
    ['<a>&#1;</a>', 'character reference &#1; names no valid character at line 1'],
    ['<a>&#xD800;</a>', 'character reference &#xD800; names no valid character at line 1'],
    ['<a>&#xFFFE;</a>', 'character reference &#xFFFE; names no valid character at line 1'],
    ['<a>&#x110000;</a>', 'character reference &#x110000; names no valid character at line 1'],
    ['<a>\n< b</a>', '"<" starts no tag at line 2'],
    ['<a></a', 'malformed end tag at line 1'],
  ])
    assert.throws(() => parseXml(xml), { name: 'SyntaxError', message }, JSON.stringify(xml));
});

test('the file, its content attribute and every compressed page are held to the same XML rules', () => {
  const control = String.fromCharCode(1);
  const inFile = (bad) => `<svg content="${escapeXml(mxfile(page(model(vertex))))}">${bad}</svg>`;
  const inContent = (bad) => svg(`<mxfile>${bad}${page(model(vertex))}</mxfile>`);
  const inPage = (bad) =>
    svg(mxfile(page(compress(model(vertex).replace('<root>', `${bad}<root>`)))));
  for (const [bad, reason] of [
    ['<!-- a -- b -->', '"--" inside a comment'],
    ['<x>a]]>b</x>', '"]]>" in character data'],
    ['<?xml version="1.0"?>', 'XML declaration not at the start of the document'],
    ['<?xml?>', 'malformed XML declaration "<?xml"'],
    [`<x>${control}</x>`, 'character U+0001 is not allowed in XML'],
  ]) {
    refusedWith(inFile(bad), `the file is not well-formed XML: ${reason}`);
    // A literal control character reaches the content attribute only through the file, which
    // refuses it first; a reference to one is refused in the content attribute itself.
    if (bad.includes(control))
      refusedWith(inContent(bad), `the file is not well-formed XML: ${reason}`);
    else refusedWith(inContent(bad), `its content attribute is not well-formed XML: ${reason}`);
    refusedWith(
      inPage(bad),
      `page 1 ("Page") decompresses to XML that is not well-formed: ${reason}`,
    );
  }
  refusedWith(
    svg('<mxfile>&#1;</mxfile>'),
    'its content attribute is not well-formed XML: character reference &#1; names no valid',
  );
  const twice = '<!DOCTYPE x><!DOCTYPE x>';
  refusedWith(twice + svg(mxfile(page(model(vertex)))), 'the file is not well-formed XML: second');
  refusedWith(
    svg(twice + mxfile(page(model(vertex)))),
    'its content attribute is not well-formed XML: second DOCTYPE',
  );
  refusedWith(
    svg(mxfile(page(compress(twice + model(vertex))))),
    'page 1 ("Page") decompresses to XML that is not well-formed: second DOCTYPE',
  );
});

test("Astra's reproductions render no link, so they reference no diagram", () => {
  for (const markdown of [
    '[unused]: docs/diagrams/a.drawio.svg',
    '![Diagram](docs/diagrams/a.drawio.svg',
    '\\[Diagram](docs/diagrams/a.drawio.svg)',
    '<img href="docs/diagrams/a.drawio.svg">',
    '    ![Example](docs/diagrams/missing.drawio.svg)',
  ])
    assert.deepEqual(diagramReferences(markdown), [], markdown);
  // The multiline definition and the character reference do reference the diagram.
  assert.deepEqual(linesAndPaths('![Diagram][a]\n\n[a]:\n  docs/diagrams/a.drawio.svg'), [
    [1, 'docs/diagrams/a.drawio.svg'],
  ]);
  assert.deepEqual(linesAndPaths('<img src="docs/diagrams/a&#46;drawio.svg">'), [
    [1, 'docs/diagrams/a.drawio.svg'],
  ]);
  // A definition cannot interrupt a paragraph, so this one stays paragraph text on GitHub.
  assert.deepEqual(diagramReferences('![Diagram][a]\n[a]:\n  docs/diagrams/a.drawio.svg'), []);
});

test('complete inline links and images, and HTML img src and a href, reference diagrams', () => {
  const markdown = [
    '# Doc',
    '![Layers](diagrams/02-layers.drawio.svg)',
    '[Run](<diagrams/03 run.drawio.svg> "Title") [Enc](diagrams/03%20run.drawio.svg#page-1)',
    '[![Nested](a.drawio.svg)](b.drawio.svg?raw=1)',
    '[Esc](c\\(1\\).drawio.svg) [Balanced](d(1).drawio.svg) [Bad](e%zz.drawio.svg)',
    '<img src="g.drawio.svg" width="900"> <a href=\'h.drawio.svg\'>H</a> <IMG alt=x SRC=i.drawio.svg>',
    '[Upper](J.DRAWIO.SVG) [Wrapped](',
    '  k.drawio.svg "Title")',
    '[Web](https://example.com/x.drawio.svg) [Host](//example.com/x.drawio.svg) [Mail](mailto:x.drawio.svg)',
    '[Other](notes.md) [Root](/docs/diagrams/l.drawio.svg) [Empty]() [Pointy](<>)',
    '<img src="m&#46;drawio.svg"> ![N](n&#x2E;drawio.svg) ![P](p&amp;q.drawio.svg)',
    '[a [inner](q.drawio.svg) b](r.drawio.svg) ![Bad reference](s&#0;.drawio.svg)',
    '<img src="t.drawio.svg" src="x.drawio.svg"> <img src> <a href=u.drawio.svg>U</a>',
    '[Title](v.drawio.svg (paren title)) [No space](w.drawio.svg"t") [Bad title](x.drawio.svg "a',
    '',
    'b")',
  ].join('\n');
  assert.deepEqual(linesAndPaths(markdown), [
    [2, 'diagrams/02-layers.drawio.svg'],
    [3, 'diagrams/03 run.drawio.svg'],
    [3, 'diagrams/03 run.drawio.svg'],
    [4, 'b.drawio.svg'],
    [4, 'a.drawio.svg'],
    [5, 'c(1).drawio.svg'],
    [5, 'd(1).drawio.svg'],
    [5, 'e%zz.drawio.svg'],
    [6, 'g.drawio.svg'],
    [6, 'h.drawio.svg'],
    [6, 'i.drawio.svg'],
    [7, 'J.DRAWIO.SVG'],
    [7, 'k.drawio.svg'],
    [10, '/docs/diagrams/l.drawio.svg'],
    [11, 'm.drawio.svg'],
    [11, 'n.drawio.svg'],
    [11, 'p&q.drawio.svg'],
    [12, 'q.drawio.svg'],
    [12, `s${String.fromCharCode(0xfffd)}.drawio.svg`],
    [13, 't.drawio.svg'],
    [13, 'u.drawio.svg'],
    [14, 'v.drawio.svg'],
  ]);
  assert.deepEqual(diagramReferences('[Run](<x 1.drawio.svg> "t")')[0], {
    line: 1,
    target: 'x 1.drawio.svg',
    path: 'x 1.drawio.svg',
  });
  for (const markdown of [
    '[Diagram\\](docs/diagrams/a.drawio.svg)',
    '<a src="docs/diagrams/a.drawio.svg">A</a>',
    '<img src="docs/diagrams/a.drawio.svg"',
    '\\<img src="docs/diagrams/a.drawio.svg">',
    '[D](docs/diagrams/a(1.drawio.svg)',
    '[D](a((1).drawio.svg)',
    '[D](a(1 b).drawio.svg)',
    '[D](<a.drawio.svg)',
    '[D](a.drawio.svg\\',
    'Text \\',
    '[D\n\n](docs/diagrams/a.drawio.svg)',
    '<docs/diagrams/a.drawio.svg>',
  ])
    assert.deepEqual(diagramReferences(markdown), [], markdown);
  // References to invalid code points decode to U+FFFD, as GitHub renders them.
  const replaced = `a${String.fromCharCode(0xfffd)}.drawio.svg`;
  assert.deepEqual(linesAndPaths('![D](a&#xD800;.drawio.svg) ![E](a&#x110000;.drawio.svg)'), [
    [1, replaced],
    [1, replaced],
  ]);
  // The one known difference from GitHub: micromark resolves an escape and a reference in one
  // pass, so an escaped "&" starts no reference, while cmark-gfm decodes references first and
  // renders this destination as o.drawio.svg.
  assert.deepEqual(diagramReferences('![O](o\\&#46;drawio.svg)'), []);
});

test('raw HTML is parsed as HTML: only real img src and a href count, never its text or attributes', () => {
  for (const markdown of [
    // Astra's second-round reproductions, each of which renders no link.
    '<pre>\n![x](x.drawio.svg)\n</pre>',
    '<a title="![x](x.drawio.svg)">text</a>',
    '[x\n# heading\n](x.drawio.svg)',
    '<!-- <img src="x.drawio.svg"> -->',
    '<!--\n<img src="x.drawio.svg">',
    '<p title=\'<img src="x.drawio.svg">\'>text</p>',
  ])
    assert.deepEqual(diagramReferences(markdown), [], markdown);
  // GitHub unwraps <template> and <noscript> and escapes <textarea>, <title> and <script>, so an
  // image inside any of them renders, inline or as an HTML block.
  for (const markdown of [
    '<template><img src="x.drawio.svg"></template>',
    '<template>\n<img src="x.drawio.svg">\n</template>',
    '<noscript><img src="x.drawio.svg"></noscript>',
    // Parsed with scripting off, as GitHub renders a <noscript> block's content.
    '<noscript>\n  <img src="x.drawio.svg">\n</noscript>',
    '<div><noscript><img src="x.drawio.svg"></noscript></div>',
    '<textarea><img src="x.drawio.svg"></textarea>',
    '<script><img src="x.drawio.svg"></script>',
  ])
    assert.deepEqual(
      diagramReferences(markdown).map(({ path }) => path),
      ['x.drawio.svg'],
      markdown,
    );
  // Real HTML images and anchors, in HTML blocks and inline, with their lines.
  const markdown = [
    '<p align="center">',
    '  <img alt="Layers" width="900"',
    '       src="docs/diagrams/a.drawio.svg">',
    '</p>',
    '',
    'Inline <img src="docs/diagrams/b.drawio.svg"> and <a href="docs/diagrams/c.drawio.svg">C</a>.',
    '<a href="docs/diagrams/d.drawio.svg"><img src="docs/diagrams/e.drawio.svg"></a>',
    '',
    '[<img src="docs/diagrams/f.drawio.svg">](docs/diagrams/g.drawio.svg)',
  ].join('\n');
  assert.deepEqual(linesAndPaths(markdown), [
    [2, 'docs/diagrams/a.drawio.svg'],
    [6, 'docs/diagrams/b.drawio.svg'],
    [6, 'docs/diagrams/c.drawio.svg'],
    [7, 'docs/diagrams/d.drawio.svg'],
    [7, 'docs/diagrams/e.drawio.svg'],
    [9, 'docs/diagrams/g.drawio.svg'],
    [9, 'docs/diagrams/f.drawio.svg'],
  ]);
  // An element the HTML parser re-creates around misnested tags counts once, at its own tag.
  assert.deepEqual(linesAndPaths('<a href="x.drawio.svg"><p>one</a>two</p>'), [
    [1, 'x.drawio.svg'],
  ]);
  assert.deepEqual(linesAndPaths('<p><a href="y.drawio.svg">a<p>b'), [[1, 'y.drawio.svg']]);
});

test('links in a footnote count only when GitHub renders the footnote', () => {
  // Each expectation was rendered through GitHub's Markdown API. cmark-gfm renders the first
  // definition of a label when a call to it is parsed anywhere in the document.
  for (const [markdown, expected] of [
    ['[^unused]: ![D](x.drawio.svg)', []],
    ['Text[^a]\n\n[^a]: ![D](x.drawio.svg)', [[3, 'x.drawio.svg']]],
    ['Text[^A]\n\n[^a]: ![D](x.drawio.svg)', [[3, 'x.drawio.svg']]],
    ['`[^a]`\n\n[^a]: ![D](x.drawio.svg)', []],
    ['Text[^a]\n\n[^a]: ![D](x.drawio.svg) see[^a]', [[3, 'x.drawio.svg']]],
    // Duplicates: only the first definition of a label renders.
    [
      'Text[^a]\n\n[^a]: ![D](first.drawio.svg)\n\n[^a]: ![D](second.drawio.svg)',
      [[3, 'first.drawio.svg']],
    ],
    // Nested: a footnote called from a rendered footnote renders.
    ['Text[^a]\n\n[^a]: See[^b]\n\n[^b]: ![D](x.drawio.svg)', [[5, 'x.drawio.svg']]],
    // A call inside a footnote that does not render still counts, as it does on GitHub: from an
    // unused footnote, from a shadowed duplicate, or around a cycle no text calls.
    ['Text\n\n[^unused]: See[^b]\n\n[^b]: ![D](x.drawio.svg)', [[5, 'x.drawio.svg']]],
    ['Text[^a]\n\n[^a]: plain\n\n[^a]: see[^b]\n\n[^b]: ![D](x.drawio.svg)', [[7, 'x.drawio.svg']]],
    [
      'Text[^a]\n\n[^a]: ![D](first.drawio.svg)\n\n[^a]: ![E](second.drawio.svg)[^b]\n\n' +
        '[^b]: ![F](third.drawio.svg)',
      [
        [3, 'first.drawio.svg'],
        [7, 'third.drawio.svg'],
      ],
    ],
    ['Text\n\n[^a]: ![D](x.drawio.svg)[^b]\n\n[^b]: see[^a]', [[3, 'x.drawio.svg']]],
    // So does a call in an image description, which the tree turns into plain alt text.
    [
      '![a[^b]](y.drawio.svg)\n\n[^b]: ![D](x.drawio.svg)',
      [
        [1, 'y.drawio.svg'],
        [3, 'x.drawio.svg'],
      ],
    ],
    // An ordinary reference definition inside an unused footnote still applies everywhere.
    ['[ref]\n\n[^u]: [ref]: x.drawio.svg', [[1, 'x.drawio.svg']]],
  ])
    assert.deepEqual(linesAndPaths(markdown), expected, markdown);
});

test('GFM selects the footnote definition that closes first, whatever it is nested in', () => {
  // Astra's fourth-round cases and their variants, each rendered through GitHub's Markdown API.
  for (const [markdown, expected] of [
    // A duplicate nested inside the first definition is the one that renders.
    [
      'Text[^a]\n\n[^a]: ![Outer](outer.drawio.svg)\n\n    [^a]: ![Inner](inner.drawio.svg)',
      [[5, 'inner.drawio.svg']],
    ],
    [
      'Text[^a]\n\n[^a]: ![A1](a1.drawio.svg)\n\n    [^b]: x\n\n        [^a]: ![A2](a2.drawio.svg)',
      [[7, 'a2.drawio.svg']],
    ],
    // One nested in an earlier definition of another label wins over a later top-level one.
    [
      'Text[^a]\n\n[^x]:\n    [^a]: ![N](n.drawio.svg)\n\n[^a]: ![T](t.drawio.svg)',
      [[4, 'n.drawio.svg']],
    ],
    ['Text[^a]\n\n> [^a]: ![Q](q.drawio.svg)\n\n[^a]: ![T](t.drawio.svg)', [[3, 'q.drawio.svg']]],
    // A called footnote renders though it sits in an unused or shadowed definition, or a list item.
    ['Text[^inner]\n\n[^outer]:\n    [^inner]: ![Diagram](x.drawio.svg)', [[4, 'x.drawio.svg']]],
    [
      'Text[^a][^inner]\n\n[^a]: plain\n\n[^a]:\n    [^inner]: ![D](x.drawio.svg)',
      [[6, 'x.drawio.svg']],
    ],
    ['- item[^a]\n\n  [^b]:\n      [^a]: ![L](l.drawio.svg)', [[4, 'l.drawio.svg']]],
    // A rendered body never includes the definitions nested in it: each renders once, if called.
    [
      'Text[^outer][^inner]\n\n[^outer]: ![O](o.drawio.svg)\n\n    [^inner]: ![I](i.drawio.svg)',
      [
        [3, 'o.drawio.svg'],
        [5, 'i.drawio.svg'],
      ],
    ],
    [
      'Text[^outer]\n\n[^outer]: ![O](o.drawio.svg)\n\n    [^inner]: ![I](i.drawio.svg)',
      [[3, 'o.drawio.svg']],
    ],
  ])
    assert.deepEqual(linesAndPaths(markdown), expected, markdown);
});

test('quoted multiline definitions and every HTML named character reference are understood', () => {
  // Astra's second-round positives: a definition continued inside its block quote, and a named
  // reference outside the few the scanner used to decode.
  assert.deepEqual(linesAndPaths('> [x]:\n>   x.drawio.svg\n\n![x][x]'), [[4, 'x.drawio.svg']]);
  assert.deepEqual(linesAndPaths('<img src="x&period;drawio.svg">'), [[1, 'x.drawio.svg']]);
  assert.deepEqual(linesAndPaths('![x](x&period;drawio&period;svg)'), [[1, 'x.drawio.svg']]);
});

test('a document whose text hides "drawio" behind references or escapes is still parsed', () => {
  // These spell the diagram path only once decoded; every other document is skipped unparsed.
  assert.deepEqual(
    linesAndPaths(
      [
        '![A](a.&#100;rawio.svg) ![B](b.dr&#x61;wio.svg)',
        '![C](c.%64rawio.svg) ![D](d.&percnt;64rawio.svg) ![E](e.dr&#x41;wi&#79;.svg)',
        `![F](f&#x1F600;.drawi%6&fjlig;.svg)`,
      ].join('\n'),
    ),
    [
      [1, 'a.drawio.svg'],
      [1, 'b.drawio.svg'],
      [2, 'c.drawio.svg'],
      [2, 'd.drawio.svg'],
      [2, 'e.drAwiO.svg'],
    ],
  );
  assert.deepEqual(diagramReferences('No diagram: ![A](a.svg) &#x1F600; 100% &fjlig;'), []);
  // Autolinks are URLs, never repository paths. After an unmatched "[", GFM's autolink transform
  // creates one without a source position, so it takes its parent's line.
  assert.deepEqual(
    diagramReferences('See https://example.com/x.drawio.svg and www.drawio.com'),
    [],
  );
  assert.deepEqual(
    linesAndPaths('Text\n[{"type":"https://example.com/x.drawio.svg"} ![D](d.drawio.svg)'),
    [[2, 'd.drawio.svg']],
  );
});

test('an image description renders as alt text, so links and HTML inside it do not count', () => {
  for (const markdown of [
    '![a [b](x.drawio.svg) c](y.drawio.svg)',
    '![a ![b](x.drawio.svg) c](y.drawio.svg)',
    '![<img src="x.drawio.svg">](y.drawio.svg)',
  ])
    assert.deepEqual(linesAndPaths(markdown), [[1, 'y.drawio.svg']], markdown);
  // An image inside a link's text does render.
  assert.deepEqual(linesAndPaths('[a ![b](x.drawio.svg) c](y.drawio.svg) ![z](z.drawio.svg)'), [
    [1, 'y.drawio.svg'],
    [1, 'x.drawio.svg'],
    [1, 'z.drawio.svg'],
  ]);
});

test('reference links count through the first definition of their label, wherever it is', () => {
  const markdown = [
    '![Full][Layers]',
    '[Collapsed][] and [shortcut]',
    '[Multi]',
    '[Dup] [Titled] [Tab][A \t B] [Blank][ ] [Missing][nowhere]',
    '[Falls back](not a link)',
    '',
    '[layers]: diagrams/02-layers.drawio.svg',
    '[COLLAPSED]: <c 1.drawio.svg>',
    '[shortcut]: s.drawio.svg',
    '[multi]:',
    '  m.drawio.svg',
    '  "A title on its own line"',
    '[dup]: first.drawio.svg',
    '[dup]: second.drawio.svg',
    "[titled]: t.drawio.svg 'Title'",
    '[a b]: tab.drawio.svg',
    '[falls back]: f.drawio.svg',
    '- [listed]: l.drawio.svg',
    '> [quoted]: q.drawio.svg',
    '[ ]: blank.drawio.svg',
    '[junk]: j.drawio.svg "t" junk',
    '',
    '[listed] [quoted] [junk] [unknown] [a\\]b][]',
    '',
    '[a\\]b]: e.drawio.svg',
  ].join('\n');
  assert.deepEqual(linesAndPaths(markdown), [
    [1, 'diagrams/02-layers.drawio.svg'],
    [2, 'c 1.drawio.svg'],
    [2, 's.drawio.svg'],
    [3, 'm.drawio.svg'],
    [4, 'first.drawio.svg'],
    [4, 't.drawio.svg'],
    [4, 'tab.drawio.svg'],
    [5, 'f.drawio.svg'],
    [23, 'l.drawio.svg'],
    [23, 'q.drawio.svg'],
    [23, 'e.drawio.svg'],
  ]);
  // A reference reports the definition's destination as written, where the reference renders.
  assert.deepEqual(diagramReferences('Text\n\n[a]\n\n[a]: a%20b.drawio.svg'), [
    { line: 3, target: 'a%20b.drawio.svg', path: 'a b.drawio.svg' },
  ]);
});

test('links in fenced or indented code, code spans and HTML comments do not count', () => {
  const markdown = [
    'Text', // 1
    '',
    '    ![Indented](x.drawio.svg)', // 3: indented code
    '\t![Tab](x.drawio.svg)', // 4: indented code
    '',
    'Para', // 6
    '    ![Continuation](a.drawio.svg)', // 7: a paragraph continuation
    '',
    '1. Step', // 9
    '',
    '   ![In item](b.drawio.svg)', // 11: the item's paragraph
    '',
    '       ![Code in item](x.drawio.svg)', // 13: code inside the item
    '   ```',
    '   ![Fenced in item](x.drawio.svg)',
    '   ```',
    '-      ![Wide marker](x.drawio.svg)', // 17: code after a marker and five spaces
    '- a',
    '  - b',
    '',
    '    ![Nested item](c.drawio.svg)', // 21: item b's paragraph
    '',
    'Done',
    '```md',
    '[Fenced](x.drawio.svg)',
    '````',
    '~~~~',
    '[Tilde](x.drawio.svg)',
    '~~~',
    '```',
    '~~~~~',
    '``` a`b [Info](d.drawio.svg)', // 32: no fence, as the info string holds a backtick
    '',
    '`[Span](x.drawio.svg)` ``[Ticks `in` span](x.drawio.svg)`` \\`[Escaped](e.drawio.svg)\\`', // 34
    'a <!-- [Comment](x.drawio.svg) --> [After](f.drawio.svg)', // 35
    '<!-- [Block](x.drawio.svg) --> [Same line](x.drawio.svg)',
    '<!--',
    '[Multi-line](x.drawio.svg)',
    '-->',
    '<!-- <img src="x.drawio.svg"> -->',
    '`<img src="x.drawio.svg">`',
    'Title',
    '===',
    '    ![After setext](x.drawio.svg)',
    '> Quote',
    '>',
    '>     ![Quoted code](x.drawio.svg)',
    '> ![Quoted](g.drawio.svg)', // 48
    'A lone ` backtick [R](r.drawio.svg)', // 49: a lone backtick opens no code span
    '',
    '```',
    '[Unclosed fence](x.drawio.svg)',
  ].join('\n');
  assert.deepEqual(linesAndPaths(markdown), [
    [7, 'a.drawio.svg'],
    [11, 'b.drawio.svg'],
    [21, 'c.drawio.svg'],
    [32, 'd.drawio.svg'],
    [34, 'e.drawio.svg'],
    [35, 'f.drawio.svg'],
    [48, 'g.drawio.svg'],
    [49, 'r.drawio.svg'],
  ]);
});

test('list items, lazy continuations and block quotes follow CommonMark', () => {
  for (const [markdown, expected] of [
    ['- item\nlazy ![A](a.drawio.svg)', [[2, 'a.drawio.svg']]],
    ['Text\n2. b\n    ![B](b.drawio.svg)', [[3, 'b.drawio.svg']]],
    ['Text\n- ![C](c.drawio.svg)', [[2, 'c.drawio.svg']]],
    ['-\n  ![D](d.drawio.svg)', [[2, 'd.drawio.svg']]],
    ['Text\n-\n    ![X](x.drawio.svg)', []],
    ['Text\n1. a\n\n      ![A](a.drawio.svg)', [[4, 'a.drawio.svg']]],
    ['Text\n1. a\n\n       ![X](x.drawio.svg)', []],
    ['- item\n\ntext\n\n    ![X](x.drawio.svg)', []],
    ['> q\n\n    ![X](x.drawio.svg)', []],
    ['* * *\n    ![X](x.drawio.svg)', []],
    ['```\ncode\n    ```\n![X](x.drawio.svg)', []],
    ['1. Step\n   ```\n   code\nOut ![E](e.drawio.svg)', [[4, 'e.drawio.svg']]],
    ['Text\r\n\r\n    ![X](x.drawio.svg)\r\n![F](f.drawio.svg)', [[4, 'f.drawio.svg']]],
  ])
    assert.deepEqual(linesAndPaths(markdown), expected, markdown);
});

test('link paths resolve against the Markdown file, or the repository root after a slash', () => {
  for (const [from, path, expected] of [
    [
      'docs/02-architecture.md',
      'diagrams/02-layers.drawio.svg',
      'docs/diagrams/02-layers.drawio.svg',
    ],
    ['docs/guide/README.md', '../diagrams/./05.drawio.svg', 'docs/diagrams/05.drawio.svg'],
    ['README.md', './docs/diagrams/01.drawio.svg', 'docs/diagrams/01.drawio.svg'],
    ['docs/guide/README.md', '/docs/diagrams/01.drawio.svg', 'docs/diagrams/01.drawio.svg'],
    ['docs/README.md', '../../x.drawio.svg', undefined],
    ['README.md', '../x.drawio.svg', undefined],
    ['docs/README.md', '/../x.drawio.svg', undefined],
  ])
    assert.equal(resolveReference(from, path), expected, `${from} -> ${path}`);
});

test('a repository passes when every diagram opens and is linked from outside the index', () => {
  const files = {
    'docs/diagrams/README.md': '[One](01-one.drawio.svg)',
    'docs/diagrams/01-one.drawio.svg': uncompressed,
    'docs/guide.md': '![One](diagrams/01-one.drawio.svg)',
    'README.md': 'No diagrams here.',
  };
  assert.deepEqual(
    checkDiagrams(Object.keys(files), (path) => files[path]),
    { diagrams: 1, documents: 3, problems: [] },
  );
  assert.equal(INDEX_DIRECTORY, 'docs/diagrams/');
});

test('a diagram is linked only by a link that renders, and a broken rendered link fails', () => {
  const check = (markdown) => {
    const files = { 'docs/diagrams/a.drawio.svg': uncompressed, 'README.md': markdown };
    return checkDiagrams(Object.keys(files), (path) => files[path]).problems.map(formatProblem);
  };
  const unlinked =
    'docs/diagrams/a.drawio.svg: is not linked from any Markdown file outside docs/diagrams/';
  for (const markdown of [
    '[unused]: docs/diagrams/a.drawio.svg',
    '![Diagram](docs/diagrams/a.drawio.svg',
    '\\[Diagram](docs/diagrams/a.drawio.svg)',
    '<img href="docs/diagrams/a.drawio.svg">',
    // Footnotes that do not render: unused, and a shadowed second definition.
    '[^unused]: ![Diagram](docs/diagrams/a.drawio.svg)',
    'Text[^a]\n\n[^a]: plain\n\n[^a]: ![Diagram](docs/diagrams/a.drawio.svg)',
  ])
    assert.deepEqual(check(markdown), [unlinked], markdown);
  // An unused footnote naming a missing diagram is no broken link; a rendered one is.
  assert.deepEqual(
    check('[^unused]: ![D](docs/diagrams/missing.drawio.svg)\n\n![A](docs/diagrams/a.drawio.svg)'),
    [],
  );
  assert.deepEqual(
    check(
      'Text[^a]\n\n[^a]: ![D](docs/diagrams/missing.drawio.svg)\n\n![A](docs/diagrams/a.drawio.svg)',
    ),
    [
      'README.md:3: links to docs/diagrams/missing.drawio.svg, but docs/diagrams/missing.drawio.svg does not exist',
    ],
  );
  // Nested footnotes: the selected inner definition's missing target is the broken link, and the
  // outer definition's diagram, which does not render, stays unlinked.
  assert.deepEqual(
    check(
      'Text[^a]\n\n[^a]: ![Outer](docs/diagrams/a.drawio.svg)\n\n' +
        '    [^a]: ![Inner](docs/diagrams/missing.drawio.svg)',
    ),
    [
      'README.md:5: links to docs/diagrams/missing.drawio.svg, but docs/diagrams/missing.drawio.svg does not exist',
      unlinked,
    ],
  );
  // A called footnote nested in an unused or a shadowed definition links its diagram.
  for (const markdown of [
    'Text[^inner]\n\n[^outer]:\n    [^inner]: ![Diagram](docs/diagrams/a.drawio.svg)',
    'Text[^a][^inner]\n\n[^a]: plain\n\n[^a]:\n    [^inner]: ![D](docs/diagrams/a.drawio.svg)',
  ])
    assert.deepEqual(check(markdown), [], markdown);
  for (const markdown of [
    '![Diagram](docs/diagrams/a.drawio.svg)',
    '![Diagram][a]\n\n[a]:\n  docs/diagrams/a.drawio.svg',
    '<img src="docs/diagrams/a&#46;drawio.svg">',
    // An indented example is code, so its missing target is no broken link.
    'Text\n\n    ![Example](docs/diagrams/missing.drawio.svg)\n\n![D](docs/diagrams/a.drawio.svg)',
  ])
    assert.deepEqual(check(markdown), [], markdown);
  // The first of two definitions wins: the reference renders a link to the missing diagram.
  assert.deepEqual(
    check('![A][d]\n\n[d]: docs/diagrams/missing.drawio.svg\n[d]: docs/diagrams/a.drawio.svg'),
    [
      'README.md:1: links to docs/diagrams/missing.drawio.svg, but docs/diagrams/missing.drawio.svg does not exist',
      unlinked,
    ],
  );
});

test('unopenable, unlinked and missing diagrams are each reported; fixtures are not checked', () => {
  const files = {
    'docs/diagrams/README.md':
      '[One](01-one.drawio.svg) [Two](02-two.drawio.svg) [Gone](09-gone.drawio.svg)',
    'docs/diagrams/01-one.drawio.svg': uncompressed,
    'docs/diagrams/02-two.drawio.svg': compressed,
    'docs/diagrams/03-plain.drawio.svg': fixture('no-content'),
    'docs/diagrams/notes/04-empty.drawio.svg': fixture('empty-model'),
    'docs/diagrams/notes/README.md': '[Empty](../notes/04-empty.drawio.svg)',
    'docs/guide.md': [
      '![One](diagrams/01-one.drawio.svg)',
      '![Plain](diagrams/03-plain.drawio.svg)',
      '[Missing](diagrams/05-missing.drawio.svg)',
      '[Outside](../../outside.drawio.svg)',
      '[Fixture](../tooling/__fixtures__/x.drawio.svg)',
    ].join('\n'),
    'tooling/__fixtures__/x.drawio.svg': 'not even XML',
    'tooling/__fixtures__/broken.md': '[Nope](nope.drawio.svg)',
  };
  const read = [];
  const result = checkDiagrams([...Object.keys(files), 'docs/guide.md'], (path) => {
    read.push(path);
    return files[path];
  });
  assert.deepEqual(result.problems.map(formatProblem), [
    'docs/diagrams/README.md:1: links to 09-gone.drawio.svg, but docs/diagrams/09-gone.drawio.svg does not exist',
    'docs/guide.md:3: links to diagrams/05-missing.drawio.svg, but docs/diagrams/05-missing.drawio.svg does not exist',
    'docs/guide.md:4: links to ../../outside.drawio.svg, which leaves the repository',
    'docs/diagrams/02-two.drawio.svg: is not linked from any Markdown file outside docs/diagrams/',
    'docs/diagrams/03-plain.drawio.svg: does not open as a draw.io diagram: its <svg> root has no content attribute, so it embeds no diagram (export with "Include a copy of my diagram", -e on the command line)',
    `docs/diagrams/notes/04-empty.drawio.svg: does not open as a draw.io diagram: ${NO_LAYER} of the root cell`,
    'docs/diagrams/notes/04-empty.drawio.svg: is not linked from any Markdown file outside docs/diagrams/',
  ]);
  assert.equal(result.diagrams, 4);
  assert.equal(result.documents, 3);
  assert.ok(
    read.every((path) => !path.includes('__fixtures__')),
    read.join(', '),
  );
});

// CLI runs in disposable repositories that ignore the caller's Git environment and configuration.
const scratch = mkdtempSync(join(realpathSync.native(tmpdir()), 'gg-check-diagrams-'));
const emptyGitConfig = join(scratch, 'empty.gitconfig');
writeFileSync(emptyGitConfig, '');
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: emptyGitConfig,
  GIT_CEILING_DIRECTORIES: scratch,
};
const cli = fileURLToPath(new URL('./check-diagrams.mjs', import.meta.url));
const run = (args, options = { env }) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    ...options,
  });
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
let repositories = 0;
const repository = (files, init = true) => {
  const root = join(scratch, `repo-${++repositories}`);
  mkdirSync(root);
  if (init) git(root, 'init', '--quiet');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
};

test('CLI passes a repository whose diagrams open and are linked, staged or not', () => {
  const root = repository({
    'docs/diagrams/README.md': '[One](01-one.drawio.svg)\n',
    'docs/diagrams/01-one.drawio.svg': uncompressed,
    'docs/guide.md': '![One](diagrams/01-one.drawio.svg)\n',
    'docs/diagrams/02-two.drawio.svg': compressed,
    'docs/two.md': '![Two](diagrams/02-two.drawio.svg)\n',
  });
  git(root, 'add', 'docs/diagrams/01-one.drawio.svg', 'docs/guide.md');
  const result = run(['--root', root]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stderr,
    'Diagrams: OK (2 open and linked from the docs; 3 Markdown files checked)\n',
  );
});

test('CLI reports each problem on its own line, skipping deleted and ignored files', () => {
  const root = repository({
    '.gitignore': 'ignored/\n',
    'ignored/x.drawio.svg': uncompressed,
    'docs/diagrams/01-one.drawio.svg': uncompressed,
    'docs/diagrams/02-deleted.drawio.svg': uncompressed,
    'docs/diagrams/03-plain.drawio.svg': fixture('no-content'),
    'docs/guide.md':
      '![Deleted](diagrams/02-deleted.drawio.svg)\n![Plain](diagrams/03-plain.drawio.svg)\n' +
      '![Ignored](../ignored/x.drawio.svg)\n',
  });
  git(root, 'add', '.');
  rmSync(join(root, 'docs/diagrams/02-deleted.drawio.svg'));
  const result = run(['--root', root]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(
    result.stderr,
    [
      'Diagram problems (4):',
      '  docs/guide.md:1: links to diagrams/02-deleted.drawio.svg, but docs/diagrams/02-deleted.drawio.svg does not exist',
      '  docs/guide.md:3: links to ../ignored/x.drawio.svg, but ignored/x.drawio.svg does not exist',
      '  docs/diagrams/01-one.drawio.svg: is not linked from any Markdown file outside docs/diagrams/',
      '  docs/diagrams/03-plain.drawio.svg: does not open as a draw.io diagram: its <svg> root has no content attribute, so it embeds no diagram (export with "Include a copy of my diagram", -e on the command line)',
      'Diagrams and the rules for keeping them current: docs/diagrams/README.md',
      '',
    ].join('\n'),
  );
});

test('CLI exits 2 when it cannot run: bad arguments, no repository or no files', () => {
  for (const args of [['--bad'], ['--root'], ['--root', scratch, 'extra']]) {
    const result = run(args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(
      result.stderr,
      /^Diagram check failed: Usage: node tooling\/scripts\/check-diagrams/,
    );
  }
  let result = run(['--root', repository({ 'docs/x.md': '' }, false)]);
  assert.equal(result.status, 2);
  assert.match(
    result.stderr,
    /^Diagram check failed: Command failed: git ls-files.*not a git repository/is,
  );
  result = run(['--root', repository({})]);
  assert.equal(result.status, 2);
  assert.match(
    result.stderr,
    /^Diagram check failed: Git lists no files in .*; that is almost certainly a tooling error\.\n$/,
  );
});

test('CLI checks this checkout by default and reports only diagram problems', () => {
  const result = run([], {});
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  const lines = result.stderr.trimEnd().split('\n');
  if (result.status === 0) assert.match(lines[0], /^Diagrams: OK \(\d+ open and linked/);
  else {
    assert.match(lines[0], /^Diagram problems \(\d+\):$/);
    for (const line of lines.slice(1, -1))
      assert.match(line, /^ {2}\S+(?::\d+)?: .*\.drawio\.svg/i);
  }
});
