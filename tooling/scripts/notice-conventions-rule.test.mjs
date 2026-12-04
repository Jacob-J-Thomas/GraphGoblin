import { test } from 'vitest';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import noticeConventionsRule, {
  noticeConventionsRule as namedRule,
  noticeRepositoryPath,
  shouldScanNotices,
  findUnscannedNoticeExceptions,
} from './notice-conventions-rule.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const file = 'apps/web/src/Example.tsx';

function lint(
  code,
  { path = file, exceptions = [], cwd = root, repositoryRoot = root, noOptions = false } = {},
) {
  return new Linter({ cwd }).verify(
    code,
    [
      {
        files: ['**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}'],
        languageOptions: {
          parser: tseslint.parser,
          ecmaVersion: 'latest',
          sourceType: 'module',
          parserOptions: { ecmaFeatures: { jsx: true } },
          globals: { document: 'readonly' },
        },
        linterOptions: { noInlineConfig: true },
        plugins: { notices: { rules: { construction: noticeConventionsRule } } },
        rules: {
          'notices/construction': noOptions
            ? 'error'
            : ['error', { ...(repositoryRoot === null ? {} : { repositoryRoot }), exceptions }],
        },
      },
    ],
    { filename: resolve(root, path) },
  );
}

function constructions(code, options) {
  const messages = lint(code, options);
  assert.equal(
    messages.some((message) => message.fatal),
    false,
    JSON.stringify(messages),
  );
  return messages.filter((message) => message.messageId === 'construction');
}

function expectCount(code, count, options) {
  assert.equal(constructions(code, options).length, count, code);
}

// Test-only preparation: production exceptions still require explicit human/source review.
function exceptionFor(code, category = 'field-validation', options) {
  const messages = constructions(code, options);
  assert.equal(messages.length, 1, code);
  return {
    name: 'reviewed-field-error',
    file,
    owner: /Owner: ([^;]+);/.exec(messages[0].message)[1],
    identity: /identity: (v1:[a-f0-9]{64})/.exec(messages[0].message)[1],
    category,
    purpose: 'Retain the required field error linked to the invalid control.',
  };
}

test('public rule diagnoses native buttons and explicit live props on intrinsic and wrapper JSX', () => {
  assert.equal(namedRule, noticeConventionsRule);
  for (const source of [
    '<button />;',
    '<button type="button">Copy</button>;',
    '<button data-id={1n} />;',
    '<div role="alert" />;',
    '<p role={"status"} />;',
    '<HelpText role="alert" />;',
    '<Library.Field aria-live="assertive" />;',
    '<span aria-live={"polite"} />;',
    '<svg role="status" />;',
    '<div role="alert group" />;',
    '<div role={arbitraryRole} />;',
    '<div aria-live={getPoliteness()} />;',
    '<div role={obj.role} />;',
    '<div role={(() => "button")()} />;',
    '<HelpText aria-live={dynamic} />;',
  ])
    expectCount(source, 1);
  const [message] = constructions(
    '\nfunction FieldError() {\n  return <HelpText role="alert" id="field-error" />;\n}',
  );
  assert.equal(message.line, 3);
  assert.equal(message.column, 10);
  assert.match(message.message, /Use Notice\/the shared control/);
  assert.match(message.message, /Owner: FieldError; identity: v1:[a-f0-9]{64}/);
  assert.equal(message.fix, undefined);
  assert.equal(message.suggestions, undefined);
  expectCount('<button role="status" aria-live="polite" />;', 1);
});

test('unrelated roles, disabled channels and ordinary unknown spreads stay legal', () => {
  for (const source of [
    '<Button />;',
    '<div role="button" />;',
    '<span role="progressbar" />;',
    '<HelpText role="group" aria-live="off" />;',
    '<div role={undefined} />;',
    '<div role={null} aria-live={false} />;',
    '<div role />;',
    '<div aria-live="off" role={42} />;',
    '<div data-role="alert" aria-label="status" />;',
    '<div {...unrelated} />;',
    '<Control {...getProps()} />;',
    '<div {...{ children: { role: "alert" }, title: "status" }} />;',
    '<div {...{ nested: { "aria-live": "polite" } }} />;',
    '<div {...null} {...false} />;',
    '<ns:button />;',
    'const role = "status"; const domain = { role };',
    '<div role={true ? "group" : "alert"} />;',
    '<div role={false ? "alert" : "group"} />;',
  ])
    expectCount(source, 0);
});

test('scalar const chains, TS wrappers, templates and alternative values remain visible', () => {
  for (const source of [
    'const role = "alert"; const alias = role; <HelpText role={alias} />;',
    'const live = `polite`; <div aria-live={live!} />;',
    'const role = ("status" as const) satisfies string; <div role={role} />;',
    '<div role={active ? "status" : undefined} />;',
    '<div aria-live={active ? "off" : "assertive"} />;',
    '<div role={flag && "alert"} />;',
    '<div role={flag || "alert"} />;',
    '<div role={flag ?? "alert"} />;',
    '<div role={true && "alert"} />;',
    '<div role={null ?? "status"} />;',
    '<div role={false || "status"} />;',
    'let role = "group"; <div role={role} />;',
    'const role = dynamic; <div role={role} />;',
    'const a = b; const b = a; <div role={a} />;',
    'const role = "group"; role = "alert"; <div role={role} />;',
    'function Field(undefined: string) { return <div role={undefined} />; }',
    '<div aria-live={`polite${suffix}`} />;',
    'function Field({ role }: Props) { return <div role={role} />; }',
  ])
    expectCount(source, 1);
  for (const source of [
    '<div role={false && "alert"} />;',
    '<div role={"group" || "alert"} />;',
    '<div role={"button" ?? "alert"} />;',
    '<div aria-live={active ? "off" : undefined} />;',
    'const role = "group"; { const role = "button"; <div role={role} />; }',
  ])
    expectCount(source, 0);
});

test('local object spreads and conditional spreads obey last-write precedence', () => {
  for (const source of [
    '<div {...{role: "alert"}} />;',
    '<HelpText {...{"aria-live": "polite"}} />;',
    'const p = {role: "status"}; const alias = p; <div {...alias} />;',
    'const p = {role: "status"} as const; <div {...p} />;',
    '<div role="button" {...{role: "alert"}} />;',
    '<div {...{role: "button", ...{role: "alert"}}} />;',
    '<div {...(flag ? {role: "button"} : {role: "status"})} />;',
    '<div role="alert" {...(flag ? {role: "button"} : {})} />;',
    '<div role="alert" {...{...(a ? {role:"button"} : {}), ...(b ? {role:"group"} : {})}} />;',
    '<div {...(flag && {role: "alert"})} />;',
    '<div {...(flag ? external : {role: "alert"})} />;',
    '<div role="alert" {...external} />;',
    '<div role="button" {...external} />;',
    '<div {...{role: "alert", [key]: "button"}} />;',
    '<div {...{["role"]: "status"}} />;',
    '<div {...{get role() { return "button"; }}} />;',
    '<div {...{role() { return "button"; }}} />;',
    '<div {...{ role: arbitrary }} />;',
    'const p = {role:"button"}; p.role="alert"; <div {...p} />;',
    'const p = {role:"button"}; const alias=p; alias.role="status"; <div {...p} />;',
    'const p = {role:"button"}; change(p); <div {...p} />;',
    'const p = {role:"button"}; p.configure(); <div {...p} />;',
    'const p = {role:"button"}; delete p.role; <div {...p} />;',
    'const p = {role:"button"}; p.role++; <div {...p} />;',
    'const p = {role:"button"}; new Editor(p); <div {...p} />;',
    'function Field() { const p={role:"button"}; const view=<div {...p}/>; return p; }',
  ])
    expectCount(source, 1);
  for (const source of [
    '<div {...{role: "alert"}} role="button" />;',
    '<div role="alert" {...{role: "button"}} />;',
    '<div {...{role:"alert", role:"button"}} />;',
    '<div {...{role:"alert", ...{role:"button"}}} />;',
    '<div {...unknown} role="group" aria-live="off" />;',
    '<div {...{ role: "alert", ...unknown, role: "button" }} />;',
    '<div {...(flag ? {role:"button"} : {role:"group"})} />;',
    '<div {...(true ? {role:"button"} : {role:"alert"})} />;',
    '<div {...(false ? {role:"alert"} : {role:"button"})} />;',
    '<div {...(false && {role:"alert"})} />;',
    '<div {...(true || {role:"alert"})} />;',
    '<div {...(null ?? {role:"button"})} />;',
    '<div {...(false || {role:"button"})} />;',
    '<div {...(true && {role:"button"})} />;',
    '<div {...({role:"button"} ?? {role:"button"})} />;',
    'const p={id:"field"}; p.id="other"; <div {...p}/>;',
    'const a=b; const b=a; <div {...a}/>;',
    'let p={role:"alert"}; <div {...p}/>;',
    'const {p}=external; <div {...p}/>;',
    '<div {...{[key]: "alert"}} />;',
  ])
    expectCount(source, 0);
});

test('a trigger callback owns its nested spread; the outer wrapper has no invented live prop', () => {
  const source = `function Menu() {
    const p = {role: 'status'};
    return <Popover trigger={() => <span {...p} />} />;
  }`;
  const [message] = constructions(source);
  assert.equal(message.line, 3);
  assert.equal(message.column, source.split('\n')[2].indexOf('<span') + 1);
  expectCount(source, 1);
  expectCount('const p={role:"group"}; <Popover trigger={() => <span {...p} />} />;', 0);
  expectCount('<Popover trigger={(p) => <button {...p} />} />;', 1);
  expectCount('<Popover role="alert" trigger={() => <span role="status" />} />;', 2);
});

test('React named/default/namespace imports and const aliases identify actual construction', () => {
  for (const source of [
    'import {createElement} from "react"; createElement("button");',
    'import {createElement as h} from "react"; h("div", {role:"alert"});',
    'import React from "react"; React.createElement("button", null);',
    'import * as R from "react"; R.createElement(HelpText, {"aria-live":"polite"});',
    'import * as R from "react"; const ns=R; const h=ns.createElement; const make=h; make("button");',
    'import React from "react"; const {createElement: h}=React; h("p", {role:"status"});',
    'import {default as React} from "react"; const {createElement}=React; createElement("button");',
    'import React from "react"; React["createElement"]("button");',
    'import {createElement as h} from "react"; const props={role:"status"}; h(Control, props);',
    'import {createElement as h} from "react"; const tag="button"; h(tag, {});',
    'import {createElement as h} from "react"; h(flag ? "button" : "span", {});',
    'import {createElement as h} from "react"; h(Control, {role: flag ? "alert" : undefined});',
  ])
    expectCount(source, 1);
  for (const source of [
    'function createElement() {} createElement("button");',
    'import {createElement} from "other"; createElement("button");',
    'import {createElement as h} from "react"; function Page(h) { h("button"); }',
    'import React from "react"; function Page(React) { React.createElement("button"); }',
    'import React from "react"; { const React=other; React.createElement("button"); }',
    'const React = {createElement() {}}; React.createElement("button");',
    'import type React from "react"; React.createElement("button");',
    'import {type createElement as h} from "react"; h("button");',
    'import {cloneElement} from "react"; cloneElement("button");',
    'import {createElement as h} from "react"; h(Control, unknown);',
    'import {createElement as h} from "react"; h("div", {role:"alert", ...{role:"group"}});',
    'import React from "react"; React[key]("button");',
    'import React from "react"; let h=React.createElement; h("button");',
    'const a=b; const b=a; a("button");',
    'import React from "react"; const [h]=[React.createElement]; h("button");',
    'import React from "react"; const {...rest}=React; rest.createElement("button");',
  ])
    expectCount(source, 0);
  expectCount('import {createElement as h} from "react"; h("div", {role: <string>"alert"});', 1, {
    path: 'apps/web/src/Example.ts',
  });
});

test('document construction, element aliases and explicit setters retain scope truth', () => {
  for (const source of [
    'document.createElement("button");',
    'const doc=document; doc.createElement("button");',
    'const create=document.createElement; create("button");',
    'const {createElement:create}=document; create("button");',
    'document.createElement("p").setAttribute("role", "status");',
    'const node=document.createElement("p"); node.setAttribute("aria-live", "polite");',
    'const node=document.createElement("p"); const alias=node; alias.setAttribute("role", dynamic);',
    'const node=document.querySelector("p"); node?.setAttribute("role", "alert");',
    'document.getElementById("field")?.setAttribute("aria-live", "assertive");',
    'const node=document.createElement("p"); const set=node.setAttribute; set("role", "status");',
    'document.createElement("p")["setAttribute"]("role", flag ? "alert" : "button");',
    'const key="aria-live"; document.createElement("p").setAttribute(key, "polite");',
  ])
    expectCount(source, 1);
  for (const source of [
    'document.createElement("a");',
    'document.createElement(tag);',
    'document.createElement("p").setAttribute("aria-live", "off");',
    'document.createElement("p").setAttribute("role", "group");',
    'document.createElement("p").setAttribute("title", "alert");',
    'document.createElement("p").setAttribute("role");',
    'function Page(document) { document.createElement("button"); }',
    'const document=custom; document.createElement("button");',
    'import document from "custom"; document.createElement("button");',
    'function Page(node) { node.setAttribute("role", "alert"); }',
    'const node={setAttribute() {}}; node.setAttribute("role", "alert");',
    'window.document.createElement("button");',
    'document.createElement("p").setAttribute(key, "alert");',
    'const node=document.createElement("p"); node[method]("role", "alert");',
    'document.createElementNS(namespace, "button");',
    'const node=document.createElement("p"); node.role="alert";',
    'document.createElement();',
  ])
    expectCount(source, 0);
});

test('exact policy paths use actual cwd and repository root, including Windows separators', () => {
  assert.equal(
    noticeRepositoryPath('C:\\repo\\apps\\web\\src\\Page.tsx', 'C:\\repo'),
    'apps/web/src/Page.tsx',
  );
  assert.equal(
    noticeRepositoryPath('..\\apps\\web\\src\\Page.tsx', 'C:\\repo\\tooling', 'C:\\repo'),
    'apps/web/src/Page.tsx',
  );
  assert.equal(
    noticeRepositoryPath('C:/repo/apps/web/src/Page.tsx', 'C:/repo'),
    'apps/web/src/Page.tsx',
  );
  assert.equal(
    noticeRepositoryPath('/repo/apps/web/src/Page.tsx', '/repo/tooling', '/repo'),
    'apps/web/src/Page.tsx',
  );
  assert.equal(
    noticeRepositoryPath('/other/apps/web/src/Page.tsx', '/repo'),
    '../other/apps/web/src/Page.tsx',
  );
  assert.equal(
    noticeRepositoryPath('D:\\repo\\apps\\web\\src\\Page.tsx', 'C:\\repo'),
    'D:/repo/apps/web/src/Page.tsx',
  );
  for (const path of [
    'apps/web/src/components/ui/notice.tsx',
    'apps/web/src/components/ui/nested/field.tsx',
    'apps/web/src/Page.test.tsx',
    'apps/web/src/Page.spec.tsx',
    'apps/web/src/__tests__/Page.tsx',
    'apps/web/src/__fixtures__/Page.tsx',
    'apps/web/src/test/Page.tsx',
    'apps/web/e2e/Page.tsx',
    'packages/domain/src/Page.tsx',
  ])
    assert.deepEqual(lint('<button />;', { path }), [], path);
  const nativeButton = 'document.createElement("button");';
  assert.deepEqual(lint(nativeButton, { path: 'apps/web/src/Page.spec.ts' }), []);
  expectCount(nativeButton, 1, { path: 'apps/web/src/Page.ts' });
  for (const path of [
    'apps/web/src/Contest.tsx',
    'apps/web/src/latest/Page.tsx',
    'apps/web/src/Page.test-helper.tsx',
    'apps/web/src/components/ui-other/Page.tsx',
    'apps/web/src/fixtures/Page.tsx',
  ])
    expectCount('<button />;', 1, { path });
  assert.equal(shouldScanNotices('apps/web/src/style.css'), false);
  assert.equal(shouldScanNotices('apps/web/src/../elsewhere.tsx'), false);
  expectCount('<button />;', 1, { repositoryRoot: null });
  expectCount('<button />;', 1, { noOptions: true });
  assert.throws(() => lint('<button />;', { repositoryRoot: 'relative' }), /must be absolute/);
});

test('one reviewed named construction is accepted across formatting, not a file or declaration', () => {
  const source = 'function FieldError() { return <HelpText role="alert" id="name-error" />; }';
  const entry = exceptionFor(source);
  assert.deepEqual(lint(source, { exceptions: [entry] }), []);
  const formatted = `function FieldError() {
    // This comment grants no authority and is not part of the syntax identity.
    return (
      <HelpText
        role='alert'
        id='name-error'
      />
    );
  }`;
  assert.deepEqual(lint(formatted, { exceptions: [entry] }), []);
  const nearby = source.replace(
    'return <HelpText role="alert" id="name-error" />;',
    'return <><HelpText role="alert" id="name-error" /><p role="status" /></>;',
  );
  expectCount(nearby, 1, { exceptions: [entry] });
  const button = source.replace(
    'return <HelpText role="alert" id="name-error" />;',
    'return <><HelpText role="alert" id="name-error" /><button /></>;',
  );
  expectCount(button, 1, { exceptions: [entry] });
  const constOwner = 'export const FieldError = () => <HelpText role="alert" />;';
  assert.deepEqual(lint(constOwner, { exceptions: [exceptionFor(constOwner)] }), []);
  const nested =
    'function Form() { const render = () => <HelpText role="alert" />; return render(); }';
  assert.equal(exceptionFor(nested).owner, 'Form/render');
  assert.deepEqual(lint(nested, { exceptions: [exceptionFor(nested)] }), []);
  const method = 'class Form { render() { return <HelpText role="alert" />; } }';
  assert.equal(exceptionFor(method).owner, 'Form/render');
  const expression = 'consume(function FieldError() { return <HelpText role="alert" />; });';
  assert.equal(exceptionFor(expression).owner, 'FieldError');
});

test('stale, ambiguous, wrong-owner and incompatible-purpose exceptions fail visibly', () => {
  const source = 'function FieldError() { return <p role="alert" />; }';
  const entry = exceptionFor(source);
  for (const [code, exception, reason, count] of [
    [source.replace('alert', 'group'), entry, /stale/, 0],
    [source.replace('FieldError', 'OtherField'), entry, /wrong owner/, 1],
    [source, { ...entry, owner: 'OtherField' }, /wrong owner/, 1],
    [source, { ...entry, identity: `v1:${'0'.repeat(64)}` }, /stale/, 1],
    [source, { ...entry, category: 'domain-control' }, /purpose category/, 1],
    [
      'function FieldError() { return <><p role="alert" /><p role="alert" /></>; }',
      entry,
      /ambiguous/,
      2,
    ],
    ['function FieldError() { return null; }', entry, /stale/, 0],
  ]) {
    const messages = lint(code, { exceptions: [exception] });
    assert.equal(messages.filter((message) => message.messageId === 'construction').length, count);
    assert.match(messages.find((message) => message.messageId === 'exception').message, reason);
  }
  expectCount(source, 1, { exceptions: [{ ...entry, file: 'apps/web/src/Other.tsx' }] });
  const button = 'function CopyReply() { return <button type="button" />; }';
  const control = exceptionFor(button, 'domain-control');
  assert.deepEqual(lint(button, { exceptions: [control] }), []);
  assert.equal(
    lint(button, { exceptions: [{ ...control, category: 'ongoing-progress' }] }).length,
    2,
  );
  const viaProps = 'const props={role:"alert"}; function FieldError() { return <p {...props}/>; }';
  const spread = exceptionFor(viaProps);
  const changed = viaProps.replace('role:"alert"', 'role:"status"');
  assert.equal(lint(changed, { exceptions: [spread] }).length, 2);
});

test('malformed and duplicate exception specifications cannot grant a bypass', () => {
  const source = 'function FieldError() { return <p role="alert" />; }';
  const entry = exceptionFor(source);
  for (const invalid of [
    {},
    { ...entry, name: '' },
    { ...entry, name: '*' },
    { ...entry, purpose: '' },
    { ...entry, purpose: 'Because' },
    { ...entry, purpose: 'x'.repeat(30) },
    { ...entry, category: 'anything' },
    { ...entry, owner: '*' },
    { ...entry, identity: 'line:1' },
    { ...entry, identity: entry.identity.toUpperCase() },
    { ...entry, file: 'apps/web/src/*.tsx' },
    { ...entry, file: 'apps/web/src/Page?.tsx' },
    { ...entry, file: 'apps/web/src/[Page].tsx' },
    { ...entry, file: 'apps/web/src/Page[.tsx' },
    { ...entry, file: 'apps/web/src/Page].tsx' },
    { ...entry, file: 'apps/web/src/{Page}.tsx' },
    { ...entry, file: '/apps/web/src/Page.tsx' },
    { ...entry, file: 'apps/web/src/../Page.tsx' },
    { ...entry, file: 'apps/web/src//Page.tsx' },
    { ...entry, file: 'apps\\web\\src\\Page.tsx' },
    { ...entry, file: 'apps/web/src/components/ui/field.tsx' },
    { ...entry, file: 'apps/web/src/Page.test.tsx' },
    { ...entry, wholeFile: true },
    { ...entry, purpose: 42 },
  ])
    assert.throws(() => lint(source, { exceptions: [invalid] }), /Notice exceptions/);
  assert.throws(() => lint(source, { exceptions: [entry, entry] }), /Duplicate notice exception/);
  assert.throws(
    () => lint(source, { exceptions: [entry, { ...entry, name: 'another-name' }] }),
    /Duplicate/,
  );
  assert.throws(
    () => lint(source, { exceptions: [entry, { ...entry, owner: 'Another' }] }),
    /Duplicate/,
  );
});

test('whole-scan accounting names missing exception files without pretending to inspect them', () => {
  const entry = exceptionFor('function FieldError() { return <p role="alert" />; }');
  const other = { ...entry, name: 'other-field-error', file: 'apps/web/src/Other.tsx' };
  assert.deepEqual(findUnscannedNoticeExceptions([entry, other], [file]), ['other-field-error']);
  assert.deepEqual(findUnscannedNoticeExceptions([entry, other], [file, other.file]), []);
  assert.deepEqual(findUnscannedNoticeExceptions([entry], []), [entry.name]);
  assert.deepEqual(findUnscannedNoticeExceptions([], []), []);
  assert.throws(
    () => findUnscannedNoticeExceptions([{ ...entry, purpose: '' }], [file]),
    /Notice exceptions/,
  );
  assert.throws(() => findUnscannedNoticeExceptions([null], []), /Notice exceptions/);
});

test('irrelevant comments and ESLint suppression comments do not authorize sites under the policy config', () => {
  expectCount(
    '// notice-allow: FieldError\nfunction FieldError() { return <p role="alert"/>; }',
    1,
  );
  expectCount('/* notice-exception: shared-ui */ <button/>;', 1);
  expectCount('/* eslint-disable notices/construction */\n<button/>;', 1);
  const messages = lint('function Page() { return <div role=; }');
  assert.equal(
    messages.some((message) => message.fatal && message.severity === 2),
    true,
  );
  const [unnamed] = constructions('<button/>;');
  assert.match(unnamed.message, /unnamed; cannot be excepted/);
});

test('documented unsupported construction forms are not falsely claimed as detected', () => {
  for (const source of [
    'const ButtonTag="button"; <ButtonTag/>;',
    'import React from "react"; React.cloneElement(child, {role:"alert"});',
    'const props=makeProps(); <HelpText {...props}/>;',
    'const p={}; p.role="alert"; <div {...p}/>;',
    'const options={contentAttributes: {role:"alert"}}; new Editor(options);',
    'function render() { return {role:"alert"}; } <div {...render()}/>;',
    'node.innerHTML="<button>Copy</button>";',
    'const node=document.createElement("p"); const change=()=>node; change().setAttribute("role", "alert");',
  ])
    expectCount(source, 0);
});

test('same-owner constructions with distinct children require distinct exact exceptions', () => {
  const wrap = (children) => `function DecisionContext() { return <>${children}</>; }`;
  const first = '<p role="alert">Confirm <strong>{target}</strong> before replacing it.</p>';
  const second = '<p role="alert">Unfinished choices will be replaced: {heldChoices}.</p>';
  const purpose = 'Synthetic required-choice context used only to exercise exact site matching.';
  const a = {
    ...exceptionFor(wrap(first), 'control-announcement'),
    name: 'first-context',
    purpose,
  };
  const b = {
    ...exceptionFor(wrap(second), 'control-announcement'),
    name: 'second-context',
    purpose,
  };
  assert.equal(a.owner, 'DecisionContext');
  assert.equal(b.owner, a.owner);
  assert.notEqual(a.identity, b.identity);
  expectCount(wrap(first + second), 2);
  const remaining = lint(wrap(first + second), { exceptions: [a] });
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].messageId, 'construction');
  assert.match(remaining[0].message, new RegExp(b.identity));
  assert.deepEqual(lint(wrap(first + second), { exceptions: [a, b] }), []);
  const identical = lint(wrap(first + first), { exceptions: [a] });
  assert.equal(identical.filter((message) => message.messageId === 'construction').length, 2);
  assert.match(identical.find((message) => message.messageId === 'exception').message, /ambiguous/);
});

test('complete JSX identities preserve formatting, quotes, offsets and inert child comments', () => {
  const source =
    'function Review() { return <p role="alert">First choice <strong>{label}</strong> before continuing.</p>; }';
  const entry = {
    ...exceptionFor(source, 'control-announcement'),
    purpose: 'Synthetic review context for testing construction identity only.',
  };
  const formatted = `
    // Unrelated leading text changes offsets only.
    function Review() {
      return (
        <p
          role='alert'
        >
          {/* A child comment grants no exemption and renders no content. */}
          First
          choice <strong>{ label }</strong> before continuing.
        </p>
      );
    }
  `;
  assert.deepEqual(lint(formatted, { exceptions: [entry] }), []);
  assert.deepEqual(lint(formatted.replace(/\n/g, '\r\n'), { exceptions: [entry] }), []);
  assert.deepEqual(
    lint(source.replace('First choice', 'First\tchoice'), { exceptions: [entry] }),
    [],
  );
  const withInlineComment = source.replace('First choice', 'First {/* comment */}choice');
  assert.deepEqual(lint(withInlineComment, { exceptions: [entry] }), []);
  const duplicates = source
    .replace('return <p role="alert">', 'return <><p role="alert">')
    .replace(
      '</p>;',
      "</p><p role='alert'>First choice <strong>{label}</strong> before continuing.</p></>;",
    );
  const messages = lint(duplicates, { exceptions: [entry] });
  assert.equal(messages.filter((message) => message.messageId === 'construction').length, 2);
  assert.match(messages.find((message) => message.messageId === 'exception').message, /ambiguous/);
});

test('changed child text, expressions, nested markup and meaningful spaces invalidate an exception', () => {
  const source =
    'function Review() { return <p role="alert">First choice <strong>{label}</strong> before continuing.</p>; }';
  const entry = {
    ...exceptionFor(source, 'control-announcement'),
    purpose: 'Synthetic review context for testing construction identity only.',
  };
  for (const changed of [
    source.replace('First choice', 'Different choice'),
    source.replace('{label}', '{otherLabel}'),
    source.replace('<strong>', '<em>').replace('</strong>', '</em>'),
    source.replace('choice <strong>', 'choice<strong>'),
    source.replace('First choice', 'First  choice'),
    source.replace(' before continuing.', 'before continuing.'),
  ]) {
    const messages = lint(changed, { exceptions: [entry] });
    assert.equal(messages.filter((message) => message.messageId === 'construction').length, 1);
    assert.match(messages.find((message) => message.messageId === 'exception').message, /stale/);
  }
  const explicitSpace = 'function Review() { return <p role="alert">First{" "}choice</p>; }';
  const explicitEntry = exceptionFor(explicitSpace, 'control-announcement');
  const changedSpace = lint(explicitSpace.replace('{" "}', '{"  "}'), {
    exceptions: [explicitEntry],
  });
  assert.equal(changedSpace.filter((message) => message.messageId === 'construction').length, 1);
  assert.match(changedSpace.find((message) => message.messageId === 'exception').message, /stale/);
  const between = 'function Review() { return <p role="alert"><b>First</b> <b>choice</b></p>; }';
  const betweenEntry = exceptionFor(between, 'control-announcement');
  const removedSpace = lint(between.replace('</b> <b>', '</b><b>'), { exceptions: [betweenEntry] });
  assert.equal(removedSpace.filter((message) => message.messageId === 'construction').length, 1);
  assert.match(removedSpace.find((message) => message.messageId === 'exception').message, /stale/);
});
