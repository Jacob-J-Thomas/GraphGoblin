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
    message: 'no page draws anything: there is no vertex or edge beyond the root cells',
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

test('only vertex and edge cells count as drawn, and empty pages are allowed beside a drawn one', () => {
  const edge =
    '<mxCell id="e" edge="1" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell>';
  const wrapped = `<UserObject label="Step" id="u"><mxCell vertex="1" parent="1"/></UserObject>`;
  const layer = '<mxCell id="2" parent="0"/>';
  assert.deepEqual(openDiagram(svg(mxfile(page(model(vertex, edge, wrapped))))), {
    pages: 1,
    cells: 3,
  });
  assert.deepEqual(
    openDiagram(svg(mxfile(page(''), page(' \n '), page(model()), page(compress(model(edge)))))),
    { pages: 4, cells: 1 },
  );
  for (const empty of [model(layer), '<mxGraphModel/>', '<other/>'])
    assert.throws(() => openDiagram(svg(mxfile(page(empty)))), { message: /^no page draws/ });
});

test('parseXml accepts the XML draw.io writes and decodes references', () => {
  const root = parseXml(
    String.fromCharCode(0xfeff) +
      '<?xml version="1.0" encoding="UTF-8"?>\n<!-- note -->\n' +
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/svg11.dtd">\n' +
      `<a x='1' y="&lt;&#65;&#x42;&apos;&quot;&gt;&amp;" z = "">` +
      '<b/><![CDATA[<raw> & ]]>t&#10;<?pi?><c></c ><!-- c --></a>\n<!-- after -->\n',
  );
  assert.equal(root.name, 'a');
  assert.deepEqual({ ...root.attributes }, { x: '1', y: `<AB'">&`, z: '' });
  assert.deepEqual(
    root.children.map((child) => child.name),
    ['b', 'c'],
  );
  assert.equal(root.text, '<raw> & t\n');
  assert.equal(parseXml('<a:b xmlns:a="u" data-x.y="1"/>').name, 'a:b');
});

test('parseXml refuses what is not well-formed, naming the problem and its line', () => {
  for (const [xml, message] of [
    ['', 'no root element at line 1'],
    ['<!-- only -->\n', 'no root element at line 2'],
    ['<a>', '<a> is never closed; the file may be truncated at line 1'],
    ['<a></b>', 'end tag </b> does not close <a> at line 1'],
    ['</a>', 'end tag </a> has no start tag at line 1'],
    ['<a></a>\n<b/>', 'second root element <b> at line 2'],
    ['x<a/>', 'text outside the root element at line 1'],
    ['<a/>x', 'text outside the root element at line 1'],
    ['<a><!-- x</a>', 'unterminated comment at line 1'],
    ['<a><? x</a>', 'unterminated processing instruction at line 1'],
    ['<a><![CDATA[x</a>', 'unterminated CDATA section at line 1'],
    ['<![CDATA[x]]><a/>', 'CDATA section outside the root element at line 1'],
    ['<!DOCTYPE a [<!ENTITY e "x">]><a/>', /^malformed DOCTYPE \(an internal subset/],
    ['<a><!DOCTYPE a></a>', 'DOCTYPE after the root element at line 1'],
    ['<a x="1" x="2"/>', 'duplicate attribute x on <a> at line 1'],
    ['<a x=1/>', 'malformed start tag <a> at line 1'],
    ['<a x="1"y="2"/>', 'malformed start tag <a> at line 1'],
    ['<a x="<"/>', 'malformed start tag <a> at line 1'],
    ['<a>&nbsp;</a>', '"&" starts no character or predefined entity reference at line 1'],
    ['<a x="\n\n&"/>', '"&" starts no character or predefined entity reference at line 3'],
    ['<a>&#0;</a>', 'character reference &#0; names no valid character at line 1'],
    ['<a>&#xD800;</a>', 'character reference &#xD800; names no valid character at line 1'],
    ['<a>&#x110000;</a>', 'character reference &#x110000; names no valid character at line 1'],
    ['<a>\n< b</a>', '"<" starts no tag at line 2'],
    ['<a></a', 'malformed end tag at line 1'],
  ])
    assert.throws(() => parseXml(xml), { name: 'SyntaxError', message }, JSON.stringify(xml));
});

test('diagram references come from links, images, definitions and HTML, outside code and comments', () => {
  const markdown = [
    '# Doc', //                                                                       1
    '![Layers](diagrams/02-layers.drawio.svg)', //                                    2
    '[Run](<diagrams/03 run.drawio.svg> "Title") [Enc](diagrams/03%20run.drawio.svg#page-1)', // 3
    '[![Nested](a.drawio.svg)](b.drawio.svg?raw=1)', //                               4
    '[Esc](c\\(1\\).drawio.svg) [Balanced](d(1).drawio.svg) [Bad](e%zz.drawio.svg)', // 5
    '[ref]: ./f.drawio.svg "Title"', //                                               6
    '<img src="g.drawio.svg" width="900"> <a href=\'h.drawio.svg\'>H</a> <IMG alt=x SRC=i.drawio.svg>', // 7
    '[Upper](J.DRAWIO.SVG) [Wrapped](', //                                             8
    '  k.drawio.svg)', //                                                               9
    '[Web](https://example.com/x.drawio.svg) [Host](//example.com/x.drawio.svg) [Mail](mailto:x.drawio.svg)', // 10
    '[Other](notes.md) [Svg](plain.svg) [Root](/docs/diagrams/l.drawio.svg)', //       11
    '`[Code](x.drawio.svg)` ``[Ticks `in` span](x.drawio.svg)`` [M](m.drawio.svg)', // 12
    // The backtick inside the second comment belongs to the comment, which starts first.
    '<!-- [Comment](x.drawio.svg) --> [N](n.drawio.svg) <!-- `x --> [O](o.drawio.svg)', // 13
    '```md', //                                                                        14
    '[Fenced](x.drawio.svg)', //                                                       15
    '``', //                                                                           16
    '````', //                                     a longer run closes the fence:     17
    '~~~~', //                                                                         18
    '[Tilde](x.drawio.svg)', //                                                        19
    '~~~', //                                      a shorter run does not:            20
    '[Still fenced](x.drawio.svg)', //                                                 21
    '```', //                                      nor does the other character:      22
    '~~~~~', //                                                                        23
    '1. Step', //                                                                      24
    '   ```', //                                                                       25
    '   [Listed fence](x.drawio.svg)', //                                              26
    '   ``` ', //                                                                      27
    '```not a fence``` [P](p.drawio.svg)\r', //                                        28
    '```\r', //                                                                        29
    '[CRLF fence](x.drawio.svg)\r', //                                                 30
    '```\r', //                                                                        31
    // A lone backtick opens no code span: a span cannot cross a blank line.
    'A lone ` backtick [R](r.drawio.svg)', //                                          32
    '', //                                                                             33
    '[S](s.drawio.svg) and another ` here', //                                         34
    '[Q](q.drawio.svg) <!-- unterminated [x](x.drawio.svg)', //                        35
    '[Hidden](x.drawio.svg)', //                                                       36
  ].join('\n');
  assert.deepEqual(
    diagramReferences(markdown).map(({ line, path }) => [line, path]),
    [
      [2, 'diagrams/02-layers.drawio.svg'],
      [3, 'diagrams/03 run.drawio.svg'],
      [3, 'diagrams/03 run.drawio.svg'],
      [4, 'a.drawio.svg'],
      [4, 'b.drawio.svg'],
      [5, 'c(1).drawio.svg'],
      [5, 'd(1).drawio.svg'],
      [5, 'e%zz.drawio.svg'],
      [6, './f.drawio.svg'],
      [7, 'g.drawio.svg'],
      [7, 'h.drawio.svg'],
      [7, 'i.drawio.svg'],
      [8, 'J.DRAWIO.SVG'],
      [8, 'k.drawio.svg'],
      [11, '/docs/diagrams/l.drawio.svg'],
      [12, 'm.drawio.svg'],
      [13, 'n.drawio.svg'],
      [13, 'o.drawio.svg'],
      [28, 'p.drawio.svg'],
      [32, 'r.drawio.svg'],
      [34, 's.drawio.svg'],
      [35, 'q.drawio.svg'],
    ],
  );
  assert.deepEqual(diagramReferences('[Run](<x 1.drawio.svg> "t")')[0], {
    line: 1,
    target: 'x 1.drawio.svg',
    path: 'x 1.drawio.svg',
  });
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
    'docs/diagrams/notes/04-empty.drawio.svg: does not open as a draw.io diagram: no page draws anything: there is no vertex or edge beyond the root cells',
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
