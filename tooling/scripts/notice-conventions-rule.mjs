import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';

/**
 * #626's bounded construction guard, not a semantic DOM or third-party renderer audit.
 * Inspects JSX, React createElement imports/const aliases and document-origin element
 * construction/setAttribute. Local const literals, props objects, aliases, conditional
 * alternatives and last writes are understood. Unknown spreads alone are not violations;
 * an unknown write after an explicit role/live prop makes that prop require review.
 *
 * No module loading, interprocedural execution, computed method/key discovery, object
 * mutation evaluation, JSX tag aliases, createPortal/cloneElement, innerHTML, framework
 * factories or inferred DOM types. Document-origin const aliases are supported, but
 * parameter/ref/let element receivers and window.document are outside this boundary.
 * Directly mutated or passed/returned const props retain their known keys as uncertain,
 * not proven safe. Arbitrary heap escapes and mutations are outside this boundary.
 *
 * Exceptions are reviewed configuration, never comments. Identity v1 hashes the parsed
 * complete JSX element/call and resolved relevant values, without offsets/raw spelling.
 * JSX child text retains meaningful spaces; indentation and line wrapping follow JSX
 * text folding. Distinct children distinguish sites, not their exception eligibility.
 * It permits formatting changes, not another matching site. Purpose is human-reviewed;
 * validation enforces a specific explanation and a compatible category, not its truth.
 * Integration must disable ESLint inline configuration for this policy and scan every
 * production file. findUnscannedNoticeExceptions completes per-file stale checking.
 */

const UNKNOWN = Symbol('unknown');
const ATTRIBUTES = ['role', 'aria-live'];
const CATEGORIES = [
  'domain-control',
  'field-validation',
  'control-announcement',
  'ongoing-progress',
];
const OMIT = new Set([
  'parent',
  'loc',
  'range',
  'start',
  'end',
  'raw',
  'tokens',
  'comments',
  'leadingComments',
  'trailingComments',
  'innerComments',
  'extra',
]);

/** Resolve against actual cwd/root; never search for an apps/web substring in an absolute path. */
export function noticeRepositoryPath(filename, cwd, repositoryRoot = cwd) {
  const paths = [cwd, repositoryRoot, filename].some((value) => /^[A-Za-z]:|\\/.test(value))
    ? win32
    : posix;
  const relative = paths.relative(paths.resolve(repositoryRoot), paths.resolve(cwd, filename));
  return relative.replace(/\\/g, '/');
}

/** Only these exact repository subtrees and conventional test suffixes are excluded. */
export function shouldScanNotices(file) {
  return (
    file.startsWith('apps/web/src/') &&
    !file.startsWith('apps/web/src/components/ui/') &&
    !file
      .split('/')
      .some((part) => ['.', '..', '__fixtures__', '__tests__', 'test'].includes(part)) &&
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) &&
    /\.[cm]?[jt]sx?$/.test(file)
  );
}

function validateExceptions(exceptions) {
  const names = new Set();
  const sites = new Set();
  for (const entry of exceptions) {
    const keys = ['name', 'file', 'owner', 'identity', 'category', 'purpose'];
    if (
      !entry ||
      typeof entry !== 'object' ||
      Object.keys(entry).length !== keys.length ||
      keys.some((key) => typeof entry[key] !== 'string') ||
      !/^[a-z][a-z0-9-]+$/.test(entry.name) ||
      !shouldScanNotices(entry.file) ||
      entry.file.includes('\\') ||
      entry.file.includes('//') ||
      /[*?[\]{}]/.test(entry.file) ||
      !/^[A-Za-z_$][\w$]*(?:\/[A-Za-z_$][\w$]*)*$/.test(entry.owner) ||
      !/^v1:[a-f0-9]{64}$/.test(entry.identity) ||
      !CATEGORIES.includes(entry.category) ||
      entry.purpose.trim().length < 20 ||
      !/\s/.test(entry.purpose.trim())
    ) {
      throw new Error(
        'Notice exceptions need an exact source file, named lexical owner, v1 identity, category and specific purpose (at least 20 characters).',
      );
    }
    const site = JSON.stringify([entry.file, entry.owner, entry.identity]);
    if (names.has(entry.name) || sites.has(site)) {
      throw new Error(`Duplicate notice exception: ${entry.name}`);
    }
    names.add(entry.name);
    sites.add(site);
  }
}

/**
 * Pure final-scan accounting. Pass only successfully parsed, policy-scanned repository
 * files, not a glob's intended inputs. An isolated Linter invocation cannot certify them.
 * Per-file stale/ambiguous/purpose checks are performed by the rule itself.
 */
export function findUnscannedNoticeExceptions(exceptions, scannedFiles) {
  validateExceptions(exceptions);
  const scanned = new Set(scannedFiles);
  return exceptions.filter((entry) => !scanned.has(entry.file)).map((entry) => entry.name);
}

function unwrap(node) {
  while (
    node &&
    [
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSNonNullExpression',
      'TSTypeAssertion',
      'ChainExpression',
    ].includes(node.type)
  ) {
    node = node.expression;
  }
  return node;
}

function propertyName(node, computed) {
  if (!computed && ['Identifier', 'JSXIdentifier'].includes(node.type)) return node.name;
  return node.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
}

/** Fold JSX indentation/line breaks without collapsing meaningful inline spaces. */
function jsxText(value) {
  const lines = value.split(/\r\n|\n|\r/);
  const lastContent = Math.max(
    0,
    lines.findLastIndex((line) => /[^ \t]/.test(line)),
  );
  let text = '';
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index].replace(/\t/g, ' ');
    if (index > 0) line = line.replace(/^ +/, '');
    if (index < lines.length - 1) line = line.replace(/ +$/, '');
    if (line) text += line + (index < lastContent ? ' ' : '');
  }
  return text;
}

function canonical(value) {
  if (Array.isArray(value)) {
    const result = [];
    for (const item of value) {
      if (item?.type === 'JSXExpressionContainer' && item.expression.type === 'JSXEmptyExpression')
        continue;
      const normalized = canonical(item);
      if (normalized?.type === 'JSXText') {
        if (!normalized.value) continue;
        const previous = result.at(-1);
        if (previous?.type === 'JSXText') {
          previous.value += normalized.value;
          continue;
        }
      }
      result.push(normalized);
    }
    return result;
  }
  if (value && typeof value === 'object') {
    if (value.type === 'JSXText') return { type: 'JSXText', value: jsxText(value.value) };
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => !OMIT.has(key))
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return typeof value === 'bigint' ? `${value}n` : value;
}

function ownerOf(node) {
  const names = [];
  for (let current = node.parent; current; current = current.parent) {
    if (['FunctionDeclaration', 'ClassDeclaration'].includes(current.type) && current.id) {
      names.push(current.id.name);
    } else if (current.type === 'VariableDeclarator' && current.id.type === 'Identifier') {
      names.push(current.id.name);
    } else if (
      current.type === 'FunctionExpression' &&
      current.id &&
      current.parent.type !== 'VariableDeclarator'
    ) {
      names.push(current.id.name);
    } else if (
      current.type === 'MethodDefinition' &&
      !current.computed &&
      current.key.type === 'Identifier'
    ) {
      names.push(current.key.name);
    }
  }
  return names.reverse().join('/');
}

function shape() {
  return { props: new Map(), unknown: false };
}

function spreadInto(target, source) {
  if (source.unknown) {
    for (const [key, entry] of target.props) target.props.set(key, { ...entry, values: [UNKNOWN] });
    target.unknown = true;
  }
  for (const [key, entry] of source.props) {
    const previous = target.props.get(key);
    target.props.set(key, {
      values: entry.optional
        ? [...entry.values, ...(previous?.values ?? [target.unknown ? UNKNOWN : undefined])]
        : entry.values,
      optional: entry.optional && (!previous || previous.optional),
    });
  }
  return target;
}

function alternativeShapes(left, right) {
  const result = shape();
  result.unknown = left.unknown || right.unknown;
  for (const key of new Set([...left.props.keys(), ...right.props.keys()])) {
    const a = left.props.get(key);
    const b = right.props.get(key);
    result.props.set(key, {
      values: [
        ...(a?.values ?? [left.unknown ? UNKNOWN : undefined]),
        ...(b?.values ?? [right.unknown ? UNKNOWN : undefined]),
      ],
      optional: !a || !b || a.optional || b.optional,
    });
  }
  return result;
}

function requiresReview(key, values) {
  return values.some(
    (value) =>
      value === UNKNOWN ||
      (typeof value === 'string' &&
        (key === 'role'
          ? value
              .trim()
              .split(/\s+/)
              .some((role) => ['alert', 'status'].includes(role))
          : ['polite', 'assertive'].includes(value.trim()))),
  );
}

function createResolver(sourceCode) {
  const variable = (node) => {
    for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
      if (scope.set.has(node.name)) return scope.set.get(node.name);
    }
    return null;
  };
  const constant = (node) => {
    const binding = variable(node);
    const definition = binding?.defs.length === 1 ? binding.defs[0] : null;
    if (
      definition?.type !== 'Variable' ||
      definition.parent.kind !== 'const' ||
      binding.references.some((reference) => reference.isWrite() && !reference.init)
    )
      return null;
    return { binding, declaration: definition.node };
  };
  const stableObject = (binding, seen = new Set()) => {
    if (seen.has(binding)) return true;
    seen.add(binding);
    return binding.references.every((reference) => {
      const id = reference.identifier;
      const parent = id.parent;
      if (parent.type === 'VariableDeclarator' && parent.init === id) {
        return sourceCode.getDeclaredVariables(parent).every((alias) => stableObject(alias, seen));
      }
      if (
        parent.type === 'CallExpression' ||
        parent.type === 'NewExpression' ||
        parent.type === 'ReturnStatement'
      )
        return false;
      if (parent.type !== 'MemberExpression' || parent.object !== id) return true;
      const use = parent.parent;
      return !(
        (use.type === 'AssignmentExpression' && use.left === parent) ||
        use.type === 'UpdateExpression' ||
        (use.type === 'UnaryExpression' && use.operator === 'delete') ||
        (use.type === 'CallExpression' && use.callee === parent)
      );
    });
  };
  const values = (input, seen = new Set()) => {
    const node = unwrap(input);
    if (!node) return [undefined];
    if (seen.has(node)) return [UNKNOWN];
    const next = new Set(seen).add(node);
    if (node.type === 'Literal') return [node.value];
    if (node.type === 'TemplateLiteral' && node.expressions.length === 0)
      return [node.quasis[0].value.cooked];
    if (node.type === 'Identifier') {
      const binding = variable(node);
      if (node.name === 'undefined' && (!binding || binding.defs.length === 0)) return [undefined];
      const local = constant(node);
      return local?.declaration.id.type === 'Identifier'
        ? values(local.declaration.init, next)
        : [UNKNOWN];
    }
    if (node.type === 'ConditionalExpression') {
      const condition = values(node.test, next);
      if (condition.every((value) => value !== UNKNOWN && Boolean(value)))
        return values(node.consequent, next);
      if (condition.every((value) => value !== UNKNOWN && !value))
        return values(node.alternate, next);
      return [...values(node.consequent, next), ...values(node.alternate, next)];
    }
    if (node.type === 'LogicalExpression') {
      return values(node.left, next).flatMap((value) => {
        if (value === UNKNOWN) return [UNKNOWN, ...values(node.right, next)];
        const useRight =
          node.operator === '&&' ? Boolean(value) : node.operator === '||' ? !value : value == null;
        return useRight ? values(node.right, next) : [value];
      });
    }
    return [UNKNOWN];
  };
  const object = (input, seen = new Set()) => {
    const node = unwrap(input);
    if (!node || node.type === 'Literal') return shape();
    if (seen.has(node)) return { ...shape(), unknown: true };
    const next = new Set(seen).add(node);
    if (node.type === 'Identifier') {
      const local = constant(node);
      if (local?.declaration.id.type === 'Identifier') {
        const result = object(local.declaration.init, next);
        if (!stableObject(local.binding)) {
          result.unknown = true;
          for (const [key, entry] of result.props)
            result.props.set(key, { ...entry, values: [UNKNOWN] });
        }
        return result;
      }
    }
    if (node.type === 'ConditionalExpression') {
      const condition = values(node.test);
      if (condition.every((value) => value !== UNKNOWN && Boolean(value)))
        return object(node.consequent, next);
      if (condition.every((value) => value !== UNKNOWN && !value))
        return object(node.alternate, next);
      return alternativeShapes(object(node.consequent, next), object(node.alternate, next));
    }
    if (node.type === 'LogicalExpression') {
      const left = values(node.left);
      const usesRight = (value) =>
        node.operator === '&&' ? Boolean(value) : node.operator === '||' ? !value : value == null;
      if (left.every((value) => value !== UNKNOWN && usesRight(value)))
        return object(node.right, next);
      if (left.every((value) => value !== UNKNOWN && !usesRight(value)))
        return object(node.left, next);
      return alternativeShapes(object(node.left, next), object(node.right, next));
    }
    if (node.type !== 'ObjectExpression') return { ...shape(), unknown: true };
    const result = shape();
    for (const property of node.properties) {
      if (property.type === 'SpreadElement') spreadInto(result, object(property.argument, next));
      else {
        const key = propertyName(property.key, property.computed);
        if (key === null) spreadInto(result, { ...shape(), unknown: true });
        else if (ATTRIBUTES.includes(key))
          result.props.set(key, {
            values:
              property.kind === 'init' && !property.method ? values(property.value) : [UNKNOWN],
            optional: false,
          });
      }
    }
    return result;
  };
  const memberOrigin = (base, key) => {
    if (base === 'react' && key === 'createElement') return 'react-create';
    if (base === 'document' && key === 'createElement') return 'dom-create';
    if (base === 'document' && ['querySelector', 'getElementById'].includes(key))
      return 'dom-query';
    if (base === 'element' && key === 'setAttribute') return 'dom-set';
    return null;
  };
  const origin = (input, seen = new Set()) => {
    const node = unwrap(input);
    if (!node || seen.has(node)) return null;
    const next = new Set(seen).add(node);
    if (node.type === 'Identifier') {
      const binding = variable(node);
      if (node.name === 'document' && (!binding || binding.defs.length === 0)) return 'document';
      const definition = binding?.defs.length === 1 ? binding.defs[0] : null;
      if (
        definition?.type === 'ImportBinding' &&
        definition.parent.source.value === 'react' &&
        definition.parent.importKind !== 'type' &&
        definition.node.importKind !== 'type'
      ) {
        if (definition.node.type !== 'ImportSpecifier') return 'react';
        const imported = propertyName(definition.node.imported, false);
        if (imported === 'default') return 'react';
        return imported === 'createElement' ? 'react-create' : null;
      }
      const local = constant(node);
      if (!local) return null;
      if (local.declaration.id.type === 'Identifier') return origin(local.declaration.init, next);
      if (local.declaration.id.type === 'ObjectPattern') {
        const property = local.declaration.id.properties.find(
          (item) => item.type === 'Property' && item.value === definition.name,
        );
        if (property)
          return memberOrigin(
            origin(local.declaration.init, next),
            propertyName(property.key, property.computed),
          );
      }
      return null;
    }
    if (node.type === 'MemberExpression')
      return memberOrigin(origin(node.object, next), propertyName(node.property, node.computed));
    if (
      node.type === 'CallExpression' &&
      ['dom-create', 'dom-query'].includes(origin(node.callee, next))
    )
      return 'element';
    return null;
  };
  return { values, object, origin };
}

export const noticeConventionsRule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require shared Notice/controls or a reviewed exact construction-site exception.',
    },
    schema: [
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          repositoryRoot: { type: 'string' },
          exceptions: { type: 'array', items: { type: 'object' } },
        },
      },
    ],
    messages: {
      construction:
        'Use Notice/the shared control, or review this exact {{kinds}} construction. Owner: {{owner}}; identity: {{identity}}.',
      exception: 'Notice exception {{name}} is {{reason}} in this file; review or remove it.',
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const exceptions = options.exceptions ?? [];
    validateExceptions(exceptions);
    if (
      options.repositoryRoot &&
      !posix.isAbsolute(options.repositoryRoot) &&
      !win32.isAbsolute(options.repositoryRoot)
    ) {
      throw new Error(
        'Notice repositoryRoot must be absolute. Otherwise the actual ESLint cwd is used.',
      );
    }
    const file = noticeRepositoryPath(
      context.filename,
      context.cwd,
      options.repositoryRoot ?? context.cwd,
    );
    if (!shouldScanNotices(file)) return {};
    const resolver = createResolver(context.sourceCode);
    const sites = [];
    const add = (node, button, props) => {
      const kinds = button ? ['button'] : [];
      for (const [key, entry] of props.props)
        if (requiresReview(key, entry.values)) kinds.push(key);
      if (kinds.length === 0) return;
      kinds.sort();
      const facts = [...props.props]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [
          key,
          [
            ...new Set(
              entry.values
                .map((value) => (value === UNKNOWN ? ['unknown'] : [typeof value, String(value)]))
                .map((value) => JSON.stringify(value)),
            ),
          ].sort(),
          entry.optional,
        ]);
      const construction = node.type === 'JSXOpeningElement' ? node.parent : node;
      const identity = `v1:${createHash('sha256')
        .update(JSON.stringify([canonical(construction), kinds, facts]))
        .digest('hex')}`;
      sites.push({ node, owner: ownerOf(node), identity, kinds });
    };
    return {
      JSXOpeningElement(node) {
        const props = shape();
        for (const attribute of node.attributes) {
          if (attribute.type === 'JSXSpreadAttribute')
            spreadInto(props, resolver.object(attribute.argument));
          else if (ATTRIBUTES.includes(attribute.name.name)) {
            const value =
              attribute.value?.type === 'JSXExpressionContainer'
                ? attribute.value.expression
                : attribute.value;
            props.props.set(attribute.name.name, {
              values: value ? resolver.values(value) : [true],
              optional: false,
            });
          }
        }
        add(node, node.name.type === 'JSXIdentifier' && node.name.name === 'button', props);
      },
      CallExpression(node) {
        const origin = resolver.origin(node.callee);
        if (origin === 'react-create') {
          add(
            node,
            resolver.values(node.arguments[0]).includes('button'),
            resolver.object(node.arguments[1]),
          );
        } else if (origin === 'dom-create') {
          add(node, resolver.values(node.arguments[0]).includes('button'), shape());
        } else if (origin === 'dom-set') {
          const props = shape();
          for (const key of resolver.values(node.arguments[0])) {
            if (ATTRIBUTES.includes(key))
              props.props.set(key, { values: resolver.values(node.arguments[1]), optional: false });
          }
          add(node, false, props);
        }
      },
      'Program:exit'(program) {
        const allowed = new Set();
        for (const entry of exceptions.filter((item) => item.file === file)) {
          const matches = sites.filter(
            (site) => site.owner === entry.owner && site.identity === entry.identity,
          );
          let reason;
          if (matches.length === 0) reason = 'stale or bound to the wrong owner';
          else if (matches.length > 1) reason = 'ambiguous (matches more than one construction)';
          else if ((entry.category === 'domain-control') !== matches[0].kinds.includes('button'))
            reason = 'incompatible with its purpose category';
          if (reason)
            context.report({
              node: program,
              messageId: 'exception',
              data: { name: entry.name, reason },
            });
          else allowed.add(matches[0]);
        }
        for (const site of sites) {
          if (!allowed.has(site))
            context.report({
              node: site.node,
              messageId: 'construction',
              data: {
                kinds: site.kinds.join('/'),
                owner: site.owner || '(unnamed; cannot be excepted)',
                identity: site.identity,
              },
            });
        }
      },
    };
  },
};

export default noticeConventionsRule;
