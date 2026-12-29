import { readFile } from 'node:fs/promises';
import {
  LoopRecordSchema,
  LoopVersionRecordSchema,
  RunRecordSchema,
  RunSnapshotSchema,
  UlidSchema,
} from '@graphgoblin/contracts';
import { expect, test, type Page } from '@playwright/test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { z } from 'zod';
import { test as appTest, uniqueLoopName } from './fixtures.js';

const nodeFields = z.object({
  type: z.string(),
  value: z.string().optional(),
  url: z.string().optional(),
  depth: z.number().optional(),
  ordered: z.boolean().optional(),
});
type MarkdownNode = z.infer<typeof nodeFields> & { children: MarkdownNode[] };
const nodeSchema: z.ZodType<MarkdownNode> = nodeFields.extend({
  children: z.array(z.lazy(() => nodeSchema)).default([]),
});

function parse(source: string) {
  return nodeSchema.parse(
    fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }),
  );
}

function nodes(node: MarkdownNode, ...types: string[]): MarkdownNode[] {
  return [
    ...(types.includes(node.type) ? [node] : []),
    ...node.children.flatMap((child) => nodes(child, ...types)),
  ];
}

function text(node: MarkdownNode): string {
  if (node.type === 'text' || node.type === 'inlineCode') return z.string().parse(node.value);
  if (node.type === 'break') return ' ';
  return node.children.map(text).join('').replace(/\s+/g, ' ');
}

function starterSteps(guide: MarkdownNode) {
  const steps = guide.children.find(
    (node) =>
      node.type === 'list' && node.ordered && text(node).startsWith('Open Loops, enter a name'),
  );
  if (!steps) throw new Error('Missing ordered starter steps');
  return steps;
}

const firstRun = new URL('../../../docs/guide/01-install-and-first-run.md', import.meta.url);
const source = await readFile(firstRun, 'utf8');
const guide = parse(source);
const runGuide = '03-run-and-observe.md';
const draftAction = 'test a saved draft through the API';
const publishedAction = 'New run';
const apiUrl = `${runGuide}#start-through-the-api`;
const uiUrl = `${runGuide}#start-from-the-ui`;
const apiLink = `[${draftAction}](${apiUrl})`;
const uiLink = `[**${publishedAction}**](${uiUrl})`;
const example =
  'To ' +
  apiLink +
  ', send its `versionId` and `allowDraft: true`. ' +
  `This runs a snapshot without publishing it. In ${uiLink}, **Start run** uses the current published version by default.`;

const expectedText = text(parse(example));

function checkComparison(page: MarkdownNode) {
  const candidates = nodes(page, 'paragraph', 'heading', 'tableCell')
    .map(text)
    .filter((prose) => {
      return (
        /\b(allowDraft|versionId)\b/i.test(prose) ||
        (/\b(drafts?|unpublished)\b/i.test(prose) &&
          /\b(run|runs|running|test|try|start|launch|snapshot|publish)\b/i.test(prose)) ||
        (/\b(new run|start run)\b/i.test(prose) && /\b(published|default)\b/i.test(prose))
      );
    });
  expect(candidates, 'Expected one draft and published run comparison').toEqual([expectedText]);
}

function beforeSteps(page: MarkdownNode) {
  const index = page.children.indexOf(starterSteps(page));
  const paragraph = page.children[index - 1];
  if (paragraph?.type !== 'paragraph')
    throw new Error('Expected prose immediately before the starter steps');
  return paragraph;
}

test('The first-run guide gives exactly one concise comparison of saved draft snapshots and published runs', () => {
  checkComparison(guide);
});

test('The first-run guide check rejects a missing, duplicated or competing explanation of draft and published runs', () => {
  for (const variant of [
    `<!-- ${example} -->`,
    `${source}\n\n> ${example}`,
    `${source}\n\n- Start a draft from the editor without publishing.`,
    `${source}\n\nNew run selects the oldest published version by default.`,
  ]) {
    const page = parse(variant);
    expect(() => checkComparison(page)).toThrow(/Expected one draft and published run comparison/);
  }
});

function linkFor(paragraph: MarkdownNode, action: string) {
  const matches = nodes(paragraph, 'link').filter((link) => text(link) === action);
  if (matches.length !== 1) throw new Error(`Expected one link for ${action}`);
  return z.string().parse(matches[0]?.url);
}

test('The first-run comparison links its draft and published actions to the existing Run and observe sections', () => {
  const paragraph = beforeSteps(guide);
  expect(linkFor(paragraph, draftAction)).toBe(apiUrl);
  expect(linkFor(paragraph, publishedAction)).toBe(uiUrl);
});

test('Links elsewhere on the page cannot replace a missing link in the first-run comparison', () => {
  for (const [link, action] of [
    [apiLink, draftAction],
    [uiLink, publishedAction],
  ] as const) {
    const moved = parse(`${example.replace(link, action)}\n\n${link}`);
    expect(nodes(moved, 'link')).toHaveLength(2);
    const [paragraph] = moved.children;
    if (paragraph?.type !== 'paragraph') throw new Error('Missing comparison paragraph');
    expect(text(paragraph)).toBe(expectedText);
    expect(() => linkFor(paragraph, action)).toThrow('Expected one link');
  }
});

async function section(href: string, title: string) {
  const file = new URL(href, firstRun);
  const fragment = file.hash;
  file.hash = '';
  if (file.href !== new URL(runGuide, firstRun).href) throw new Error('Unexpected guide file');

  const page = parse(await readFile(file, 'utf8'));
  // Both target headings contain only words and spaces.
  const matches = nodes(page, 'heading').filter(
    (heading) => '#' + text(heading).toLowerCase().replaceAll(' ', '-') === fragment,
  );
  const [heading] = matches;
  if (matches.length !== 1 || heading?.depth !== 2 || text(heading) !== title) {
    throw new Error(`Expected a unique heading for ${title} at ${fragment}`);
  }
  const index = page.children.indexOf(heading);
  if (index < 0) throw new Error(`Expected a top-level section for ${title}`);
  const body = page.children.slice(index + 1);
  const end = body.findIndex(
    (node) => node.type === 'heading' && (node.depth === 1 || node.depth === 2),
  );
  return body
    .slice(0, end < 0 ? body.length : end)
    .map(text)
    .join(' ');
}

const apiHeading = 'Start through the API';
const uiHeading = 'Start from the UI';

test('The draft and published links resolve to Start through the API and Start from the UI in the real Run and observe guide', async () => {
  const paragraph = beforeSteps(guide);
  const api = await section(linkFor(paragraph, draftAction), apiHeading);
  expect(api).toContain(
    "supply the draft's versionId (from GET /loops/{id}) and set allowDraft true",
  );
  const ui = await section(linkFor(paragraph, publishedAction), uiHeading);
  expect(ui).toContain('Click New run and choose a published loop');
  expect(ui).toContain('Click Start run');
});

test('The destination check rejects missing guide files, missing headings and swapped API and UI sections', async () => {
  await expect(section('missing.md#start-through-the-api', apiHeading)).rejects.toThrow(
    'Unexpected guide file',
  );
  await expect(section(`${runGuide}#missing`, uiHeading)).rejects.toThrow(
    'Expected a unique heading',
  );
  const swapped = parse(`[${draftAction}](${uiUrl}) and [**${publishedAction}**](${apiUrl})`);
  await expect(section(linkFor(swapped, draftAction), apiHeading)).rejects.toThrow(
    'Expected a unique heading',
  );
  await expect(section(linkFor(swapped, publishedAction), uiHeading)).rejects.toThrow(
    'Expected a unique heading',
  );
});

async function createStarter(page: Page) {
  const name = uniqueLoopName('First run guide');
  await page.goto('/app/loops');
  await page.getByLabel('New loop name').fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/loops\/[0-9A-Z]{26}\/edit$/);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  const id = UlidSchema.parse(new URL(page.url()).pathname.split('/').at(-2));

  const step = starterSteps(guide).children[1];
  if (!step) throw new Error('Missing publication step');
  const label = z.string().min(1);
  const [publish, open, start] = z
    .tuple([label, label, label])
    .parse(nodes(step, 'strong').map(text));
  const openInRuns = page.getByRole('link', { name: open, exact: true }).first();
  await expect(openInRuns).toHaveAttribute('aria-disabled', 'true');
  return { path: `/loops/${id}`, publish, openInRuns, start };
}

appTest(
  "The first-run guide matches the API draft snapshot fields and the built app's published run controls and default version",
  async ({ page, request }) => {
    const { path, publish, openInRuns, start } = await createStarter(page);
    const paragraph = beforeSteps(guide);
    expect(nodes(paragraph, 'inlineCode').map(text)).toEqual(['versionId', 'allowDraft: true']);
    const [newRun, startRun] = z
      .tuple([z.string().min(1), z.string().min(1)])
      .parse(nodes(paragraph, 'strong').map(text));
    expect(startRun).toBe(start);

    const detail = z.object({
      loop: LoopRecordSchema,
      draft: LoopVersionRecordSchema.optional(),
      current: LoopVersionRecordSchema.optional(),
    });
    async function readLoop() {
      const response = await request.get(path);
      expect(response.status()).toBe(200);
      return detail.parse(await response.json());
    }

    const { draft } = await readLoop();
    if (!draft) throw new Error('The starter loop has no saved draft');
    const started = await request.post(`${path}/runs`, {
      data: { versionId: draft.id, allowDraft: true },
    });
    expect(started.status()).toBe(202);
    const { run } = z.object({ run: RunRecordSchema }).parse(await started.json());
    expect(run.pinned.source).toBe('draft');
    expect(run.versionId).not.toBe(draft.id);
    const snapshot = await request.get(`${path}/versions/${run.versionId}`);
    expect(snapshot.status()).toBe(200);
    expect(LoopVersionRecordSchema.parse(await snapshot.json())).toMatchObject({
      status: 'snapshot',
      definition: draft.definition,
    });
    const unpublished = await readLoop();
    expect(unpublished.draft?.id).toBe(draft.id);
    expect(unpublished.loop.currentVersionId).toBeUndefined();
    expect(unpublished.current).toBeUndefined();

    await page.getByRole('button', { name: publish, exact: true }).click();
    await expect(openInRuns).toBeEnabled();
    await openInRuns.click();
    await expect(page.getByRole('heading', { name: newRun, exact: true })).toBeVisible();
    const { current, loop } = await readLoop();
    if (!current) throw new Error('Expected a published version');
    expect(current.status).toBe('published');
    expect(current.id).toBe(loop.currentVersionId);
    await expect(page.getByLabel('Loop', { exact: true })).toHaveValue(loop.id);
    await expect(page.getByLabel('Version', { exact: true })).toHaveValue(current.id);
    await page.getByRole('button', { name: startRun, exact: true }).click();
    await expect(page).toHaveURL(/\/app\/runs\/[0-9A-Z]{26}$/);
    await expect(page.getByRole('list', { name: 'Timeline', exact: true })).toBeVisible();
    const runId = UlidSchema.parse(new URL(page.url()).pathname.split('/').at(-1));
    const inspected = await request.get(`/runs/${runId}`);
    expect(inspected.status()).toBe(200);
    expect(RunSnapshotSchema.parse(await inspected.json())).toMatchObject({
      versionId: current.id,
      pinned: { source: 'published' },
    });
  },
);

appTest(
  'The first-run guide cannot describe Run draft as an editor action when Open in Runs is disabled before publication',
  async ({ page }) => {
    const { openInRuns } = await createStarter(page);
    await expect(openInRuns).toHaveAccessibleDescription(/Publish the loop first/);
    const invented = parse(example.replace(apiLink, 'click **Run draft** in the editor'));
    expect(() => checkComparison(invented)).toThrow(
      /Expected one draft and published run comparison/,
    );
    await expect(page.getByRole('button', { name: 'Run draft', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Run draft', exact: true })).toHaveCount(0);
  },
);

test('The repository GFM parser reads the first-run comparison and its two links as prose before the ordered starter steps', () => {
  const paragraph = beforeSteps(guide);
  expect(text(paragraph)).toBe(expectedText);
  expect(nodes(paragraph, 'link')).toHaveLength(2);
});

test('The repository GFM parser excludes a fenced copy of the comparison and its links from first-run navigation', () => {
  const fenced = parse(`${source}\n\n\`\`\`md\n${example}\n\`\`\`\n`);
  expect(nodes(fenced, 'table').map(text).join(' ')).toContain('GG_HOST');
  expect(text(starterSteps(fenced))).toContain('Open in Runs');
  expect(nodes(fenced, 'code').map((node) => node.value)).toContain(example);
  expect(nodes(fenced, 'link')).toEqual(nodes(guide, 'link'));
  expect(nodes(fenced, 'paragraph').map(text)).toEqual(nodes(guide, 'paragraph').map(text));
});
