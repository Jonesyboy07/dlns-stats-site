import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import { parse as parseHtml } from 'parse5';
import { pythonExecutable } from './python-executable.js';

const TEXT_ATTRIBUTES = new Set([
  'alt', 'aria-label', 'placeholder', 'title', 'label',
]);
const JSX_TEXT_ATTRIBUTES = new Set([
  ...TEXT_ATTRIBUTES, 'subtitle', 'description', 'hint', 'empty', 'emptyText', 'sub', 'message',
]);
const TEXT_PROPERTIES = new Set([
  'label', 'title', 'description', 'placeholder', 'message', 'text', 'alt', 'short',
]);
const CONTENT_FIELDS = new Set([
  'badge', 'body', 'bullets', 'description', 'details', 'group', 'intro',
  'label', 'message', 'name', 'steps', 'title',
]);
const CONTENT_JSON_FILES = [
  'data/community.json', 'data/help_config.json', 'data/site_banner.json',
];
const CONTENT_MARKDOWN_FILES = ['data/update.md'];
const SCAN_ROOTS = [
  ['frontend/src', new Set(['.js', '.jsx'])],
  ['templates', new Set(['.html'])],
  ['public/js', new Set(['.js'])],
];
const PYTHON_SCANNER = fileURLToPath(new URL('./python_inventory.py', import.meta.url));

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function writeAtomic(filename, content) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    const mode = fs.existsSync(filename) ? fs.statSync(filename).mode & 0o777 : 0o666;
    fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode });
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(temporary, filename);
        break;
      } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * 2 ** attempt);
      }
    }
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function getCatalog(root) {
  const directory = path.join(root, 'localisation', 'en');
  const files = new Map();
  const value = {};
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const section = entry.name.slice(0, -5);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(section)) {
      throw new Error(`Invalid catalog filename: ${entry.name}`);
    }
    const filename = path.join(directory, entry.name);
    const source = fs.readFileSync(filename, 'utf8');
    const sectionValue = JSON.parse(source);
    if (!sectionValue || Array.isArray(sectionValue) || typeof sectionValue !== 'object') {
      throw new Error(`Catalog ${entry.name} must be a JSON object.`);
    }
    files.set(section, { filename, source });
    value[section] = sectionValue;
  }
  return { directory, files, value };
}

function catalogFile(catalog, section) {
  return catalog.files.get(section) || {
    filename: path.join(catalog.directory, `${section}.json`),
    source: null,
  };
}

function catalogFileUnchanged(file) {
  return file.source === null ? !fs.existsSync(file.filename) :
    fs.existsSync(file.filename) && fs.readFileSync(file.filename, 'utf8') === file.source;
}

export function sectionForSource(file) {
  const parts = file.split('/');
  if (parts[0] === 'frontend' && parts[1] === 'src') {
    const group = parts.length > 3 ? parts[2] : 'other';
    const subgroup = parts.length > 4 ? `_${parts[3]}` : '';
    return `frontend_${`${group}${subgroup}`.replace(/[^A-Za-z0-9_]/g, '_')}`;
  }
  if (parts[0] === 'backend') return 'backend';
  if (parts[0] === 'templates') return 'templates';
  return 'content';
}

function flattenCatalog(object, prefix = '', result = []) {
  for (const [key, value] of Object.entries(object)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      result.push({ type: 'catalog', key: fullKey, text: value });
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenCatalog(value, fullKey, result);
    } else {
      throw new Error(`Catalog entry ${fullKey} must be a string or object.`);
    }
  }
  return result;
}

function findCatalogEntry(catalog, key) {
  const parts = key.split('.');
  let object = catalog;
  for (const part of parts.slice(0, -1)) {
    if (!Object.hasOwn(object, part) || !object[part] ||
        typeof object[part] !== 'object' || Array.isArray(object[part])) {
      throw new Error(`Unknown catalog key: ${key}`);
    }
    object = object[part];
  }
  const last = parts.at(-1);
  if (!Object.hasOwn(object, last) || typeof object[last] !== 'string') {
    throw new Error(`Unknown catalog key: ${key}`);
  }
  return { object, last };
}

function getVerification(root) {
  const filename = path.join(root, 'localisation', 'verification.json');
  const source = fs.existsSync(filename) ? fs.readFileSync(filename, 'utf8') : null;
  const value = source === null ? { verified: {}, origins: {} } : JSON.parse(source);
  if (!value || !value.verified || typeof value.verified !== 'object' ||
      Array.isArray(value.verified)) {
    throw new Error('Verification file must contain a verified object.');
  }
  if (value.origins === undefined) value.origins = {};
  if (!value.origins || typeof value.origins !== 'object' || Array.isArray(value.origins)) {
    throw new Error('Verification file origins must be an object.');
  }
  return { filename, source, value };
}

export function setVerification(root, key, expected, verified) {
  if (typeof key !== 'string' || typeof expected !== 'string' || typeof verified !== 'boolean') {
    throw new Error('Invalid verification request.');
  }
  const catalog = getCatalog(root);
  const entry = findCatalogEntry(catalog.value, key);
  const file = catalogFile(catalog, key.split('.')[0]);
  if (entry.object[entry.last] !== expected) {
    throw new Error('This text changed on disk. Refresh before verifying it.');
  }
  const state = getVerification(root);
  if (verified) state.value.verified[key] = hash(expected);
  else delete state.value.verified[key];
  if (!catalogFileUnchanged(file) || !catalogFileUnchanged(state)) {
    throw new Error('The catalog or verification queue changed on disk. Refresh and try again.');
  }
  writeAtomic(state.filename, `${JSON.stringify(state.value, null, 2)}\n`);
}

function contentFile(root, relative, allowed) {
  if (!allowed.includes(relative)) throw new Error('This content file is not editable.');
  return path.join(root, ...relative.split('/'));
}

function inspectContent(root, items, warnings) {
  for (const relative of CONTENT_JSON_FILES) {
    const filename = contentFile(root, relative, CONTENT_JSON_FILES);
    if (!fs.existsSync(filename)) continue;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(filename, 'utf8'));
    } catch (error) {
      warnings.push(`${relative}: ${error.message}`);
      continue;
    }
    function walk(value, parts, field) {
      if (typeof value === 'string' && CONTENT_FIELDS.has(field)) {
        items.push({
          type: 'data',
          file: relative,
          dataPath: parts,
          text: value,
          kind: 'Dynamic content',
        });
      } else if (Array.isArray(value)) {
        value.forEach((item, index) => walk(item, [...parts, index], field));
      } else if (value && typeof value === 'object') {
        Object.entries(value).forEach(([key, item]) => walk(item, [...parts, key], key));
      }
    }
    walk(data, [], '');
  }
  for (const relative of CONTENT_MARKDOWN_FILES) {
    const filename = contentFile(root, relative, CONTENT_MARKDOWN_FILES);
    if (!fs.existsSync(filename)) continue;
    items.push({
      type: 'data', file: relative, dataPath: [], text: fs.readFileSync(filename, 'utf8'),
      kind: 'Markdown content',
    });
  }
}

export function updateContent(root, candidate, value) {
  if (!candidate || candidate.type !== 'data' || typeof value !== 'string' ||
      typeof candidate.text !== 'string' || !Array.isArray(candidate.dataPath)) {
    throw new Error('Invalid content edit.');
  }
  const isMarkdown = CONTENT_MARKDOWN_FILES.includes(candidate.file);
  const filename = contentFile(root, candidate.file, isMarkdown ? CONTENT_MARKDOWN_FILES : CONTENT_JSON_FILES);
  const source = fs.readFileSync(filename, 'utf8');
  let changed;
  if (isMarkdown) {
    if (candidate.dataPath.length || source !== candidate.text) {
      throw new Error('The content changed on disk. Refresh the inventory and try again.');
    }
    changed = value;
  } else {
    JSON.parse(source);
    const field = candidate.dataPath.filter((part) => typeof part === 'string').at(-1);
    if (!CONTENT_FIELDS.has(field)) {
      throw new Error('This content field is not editable.');
    }
    let node = parse(`(${source})`, { sourceType: 'script' }).program.body[0].expression;
    for (const part of candidate.dataPath) {
      if (typeof part === 'number' && Number.isInteger(part) && node?.type === 'ArrayExpression') {
        node = node.elements[part];
      } else if (typeof part === 'string' && node?.type === 'ObjectExpression') {
        const properties = node.properties.filter((property) =>
          property.type === 'ObjectProperty' && property.key.value === part);
        if (properties.length !== 1) throw new Error('This content field is missing or duplicated.');
        node = properties[0].value;
      } else {
        throw new Error('The content changed on disk. Refresh the inventory and try again.');
      }
    }
    if (node?.type !== 'StringLiteral' || node.value !== candidate.text) {
      throw new Error('The content changed on disk. Refresh the inventory and try again.');
    }
    changed = `${source.slice(0, node.start - 1)}${JSON.stringify(value)}${source.slice(node.end - 1)}`;
  }
  if (fs.readFileSync(filename, 'utf8') !== source) {
    throw new Error('The content changed on disk. Refresh the inventory and try again.');
  }
  writeAtomic(filename, changed);
}

export function updateCatalog(root, key, expected, value) {
  if (typeof key !== 'string' || typeof expected !== 'string' || typeof value !== 'string') {
    throw new Error('Catalog edits require a key, original text and replacement text.');
  }
  const catalog = getCatalog(root);
  const entry = findCatalogEntry(catalog.value, key);
  const file = catalogFile(catalog, key.split('.')[0]);
  if (entry.object[entry.last] !== expected) {
    throw new Error('This text changed on disk. Refresh the inventory before editing it.');
  }
  entry.object[entry.last] = value;
  if (!catalogFileUnchanged(file)) {
    throw new Error('The catalog changed on disk. Refresh and try again.');
  }
  writeAtomic(file.filename, `${JSON.stringify(catalog.value[key.split('.')[0]], null, 2)}\n`);
}

function filesIn(directory, extensions) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...filesIn(filename, extensions));
    else if (entry.isFile() && extensions.has(path.extname(entry.name)) &&
        !/\.test\.[^.]+$/.test(entry.name)) files.push(filename);
  }
  return files;
}

function location(source, offset) {
  return source.slice(0, offset).split('\n').length;
}

function helperImport(root, filename, tree, source) {
  const helper = path.join(root, 'frontend', 'src', 'utils', 'siteText.js');
  let relative = path.relative(path.dirname(filename), helper).split(path.sep).join('/');
  if (!relative.startsWith('.')) relative = `./${relative}`;
  const existing = tree.program.body.some((node) =>
    node.type === 'ImportDeclaration' && node.source.value === relative &&
    node.specifiers.some((specifier) =>
      specifier.type === 'ImportSpecifier' &&
      specifier.imported.name === 'siteText' &&
      specifier.local.name === '__dlnsSiteText'));
  return {
    relative,
    existing,
    safe: existing || (!/\b__dlnsSiteText\b/.test(source) &&
      !(tree.program.directives || []).length),
  };
}

function addCandidate(results, root, filename, source, start, end, text, kind, migratable) {
  if (!text || !/[\p{L}\p{Extended_Pictographic}]/u.test(text)) return;
  results.push({
    type: 'source',
    file: path.relative(root, filename).split(path.sep).join('/'),
    line: location(source, start),
    start,
    end,
    text,
    kind,
    migratable,
    sourceHash: hash(source),
  });
}

function jsxTextValue(value) {
  const lines = value.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  for (let index = 0; index < lines.length; index++) {
    if (/[^ \t]/.test(lines[index])) lastNonEmpty = index;
  }
  return lines.map((line, index) => {
    let text = line.replace(/\t/g, ' ');
    if (index > 0) text = text.replace(/^ +/, '');
    if (index < lines.length - 1) text = text.replace(/ +$/, '');
    return text && index !== lastNonEmpty ? `${text} ` : text;
  }).join('');
}

function inspectJavaScript(root, filename, source, results) {
  const tree = parse(source, {
    sourceType: 'unambiguous',
    plugins: ['jsx'],
    errorRecovery: false,
  });
  const isReactSource = filename.startsWith(path.join(root, 'frontend', 'src') + path.sep);
  const canImport = isReactSource && helperImport(root, filename, tree, source).safe;

  function walk(node, parent, rendered = false, protectedContext = false, childText = false) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'JSXElement' && node.openingElement.name.type === 'JSXIdentifier') {
      const tag = node.openingElement.name.name;
      protectedContext ||= ['script', 'style', 'textarea'].includes(tag) ||
        (tag === 'option' && !node.openingElement.attributes.some((attribute) =>
          attribute.type === 'JSXAttribute' && attribute.name.name === 'value'));
    }
    if (node.type === 'JSXText') {
      const safe = canImport && !protectedContext;
      addCandidate(results, root, filename, source, node.start, node.end,
        jsxTextValue(node.value), 'JSX text', safe);
    } else if (node.type === 'JSXAttribute' && node.name.type === 'JSXIdentifier' &&
        JSX_TEXT_ATTRIBUTES.has(node.name.name) && node.value?.type === 'StringLiteral') {
      const raw = source.slice(node.value.start, node.value.end);
      const safe = canImport && !protectedContext && !/[\r\n]/.test(raw);
      const count = results.length;
      addCandidate(results, root, filename, source, node.value.start, node.value.end,
        node.value.value, `JSX ${node.name.name}`, safe);
      if (results.length > count) {
        results.at(-1).nativeAttribute = parent?.type === 'JSXOpeningElement' &&
          parent.name.type === 'JSXIdentifier' && /^[a-z]/.test(parent.name.name);
      }
    } else if (node.type === 'StringLiteral' && parent?.type === 'ObjectProperty' &&
        parent.value === node && !parent.computed &&
        TEXT_PROPERTIES.has(parent.key.name || parent.key.value)) {
      addCandidate(results, root, filename, source, node.start, node.end,
        node.value, 'JavaScript property', canImport && !/^(?:text|bg|border)-[a-z0-9-]+$/i.test(node.value));
    } else if (node.type === 'StringLiteral' && rendered) {
      const count = results.length;
      addCandidate(results, root, filename, source, node.start, node.end,
        node.value, 'JSX expression text', canImport && !protectedContext);
      if (results.length > count) results.at(-1).childText = childText;
    } else if (node.type === 'TemplateLiteral' && node.expressions.length &&
        (rendered || (parent?.type === 'ObjectProperty' && parent.value === node &&
          !parent.computed && TEXT_PROPERTIES.has(parent.key.name || parent.key.value)))) {
      const parts = node.quasis.map((part) => part.value.cooked);
      const valid = parts.every((part) => typeof part === 'string' && !/\{\{value\d+\}\}/.test(part));
      const display = valid ? parts.reduce((result, part, index) =>
        result + (index ? `{{value${index}}}` : '') + part, '') : source.slice(node.start, node.end);
      const size = results.length;
      addCandidate(results, root, filename, source, node.start, node.end,
        display, 'Dynamic JavaScript template', canImport && valid && !protectedContext);
      if (results.length > size && valid) {
        results.at(-1).templateParts = parts;
        results.at(-1).templateExpressions = node.expressions.map((expr) => source.slice(expr.start, expr.end));
        results.at(-1).childText = childText;
      }
    } else if (node.type === 'JSXExpressionContainer' &&
        parent?.type !== 'JSXAttribute' &&
        ['Identifier', 'MemberExpression', 'OptionalMemberExpression', 'CallExpression'].includes(node.expression.type) &&
        !(node.expression.type === 'CallExpression' && node.expression.callee.type === 'Identifier' &&
          node.expression.callee.name === '__dlnsSiteText')) {
      addCandidate(results, root, filename, source, node.expression.start, node.expression.end,
        source.slice(node.expression.start, node.expression.end), 'Dynamic JSX expression', false);
    } else if (node.type === 'StringLiteral' &&
        parent?.type !== 'JSXAttribute' &&
        !['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'Directive'].includes(parent?.type) &&
        !(parent?.type === 'ObjectProperty' && parent.key === node) &&
        !/^(?:https?:|\/|#|\.\/|\.\.\/)/i.test(node.value) &&
        (/^[A-Z][a-z]{2,}$/.test(node.value) || /[A-Za-z]\s+[A-Za-z]/.test(node.value))) {
      addCandidate(results, root, filename, source, node.start, node.end,
        node.value, 'JavaScript string (review)', false);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'tokens' || key === 'comments') continue;
      let childRendered = false;
      let nestedChildText = false;
      if (node.type === 'JSXExpressionContainer' && key === 'expression') {
        childRendered = parent?.type !== 'JSXAttribute' ||
          (parent.name.type === 'JSXIdentifier' && JSX_TEXT_ATTRIBUTES.has(parent.name.name));
        nestedChildText = parent?.type !== 'JSXAttribute';
      } else if (rendered && node.type === 'ConditionalExpression') {
        childRendered = key === 'consequent' || key === 'alternate';
        nestedChildText = childText;
      } else if (rendered && node.type === 'LogicalExpression') {
        childRendered = key === 'right';
        nestedChildText = childText;
      }
      if (Array.isArray(value)) value.forEach((child) => walk(child, node, childRendered, protectedContext, nestedChildText));
      else if (value && typeof value === 'object') walk(value, node, childRendered, protectedContext, nestedChildText);
    }
  }
  walk(tree, null);
}

function inspectHtml(root, filename, source, results) {
  const tree = parseHtml(source, { sourceCodeLocationInfo: true });
  const excluded = [...source.matchAll(/{%\s*raw\s*%}[\s\S]*?{%\s*endraw\s*%}|{#[\s\S]*?#}/g)]
    .map((match) => [match.index, match.index + match[0].length]);
  const canEditAt = (offset) => !excluded.some(([start, end]) => offset >= start && offset < end);
  function walk(node, parent, protectedContext = false) {
    protectedContext ||= ['script', 'style', 'textarea'].includes(node.tagName) ||
      (node.tagName === 'option' && !(node.attrs || []).some((attr) => attr.name === 'value'));
    if (node.nodeName === '#text' && parent &&
        !['script', 'style'].includes(parent.tagName) && node.sourceCodeLocation) {
      const { startOffset, endOffset } = node.sourceCodeLocation;
      const raw = source.slice(startOffset, endOffset);
      if (!/[{}%]/.test(raw)) {
        const leading = raw.length - raw.trimStart().length;
        const trailing = raw.length - raw.trimEnd().length;
        const safe = canEditAt(startOffset) && !protectedContext;
        addCandidate(results, root, filename, source, startOffset + leading, endOffset - trailing,
          node.value.trim(), 'Template text', safe);
      } else if (raw.replace(/\{\{\s*site_text\s*\[[^\n]*?\]\s*\}\}/g, '').includes('{{')) {
        addCandidate(results, root, filename, source, startOffset, endOffset,
          raw.trim(), 'Dynamic template text', false);
      }
    }
    if (node.attrs && node.sourceCodeLocation?.attrs) {
      for (const attr of node.attrs) {
        if (!TEXT_ATTRIBUTES.has(attr.name) || /[{}%]/.test(attr.value)) continue;
        const loc = node.sourceCodeLocation.attrs[attr.name];
        if (loc) {
          const raw = source.slice(loc.startOffset, loc.endOffset);
          const match = raw.match(/=\s*(["'])([\s\S]*)\1$/);
          const safe = Boolean(match && canEditAt(loc.startOffset) && !protectedContext && !/[{}%]/.test(match[2]));
          const start = safe ? loc.endOffset - 1 - match[2].length : loc.startOffset;
          const end = safe ? loc.endOffset - 1 : loc.endOffset;
          addCandidate(results, root, filename, source, start, end,
            attr.value, `Template ${attr.name}`, safe);
        }
      }
    }
    for (const child of node.childNodes || []) walk(child, node, protectedContext);
    if (node.content) walk(node.content, node, protectedContext);
  }
  walk(tree, null);
}

export function scanSourceFile(root, relative) {
  if (typeof relative !== 'string' || relative.includes('\\') ||
      relative.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Invalid source path.');
  }
  const allowed = SCAN_ROOTS.find(([directory, extensions]) =>
    relative.startsWith(`${directory}/`) && extensions.has(path.extname(relative)));
  if (!allowed || /\.test\.[^.]+$/.test(relative)) throw new Error('Source file is not scannable.');
  const filename = path.join(root, ...relative.split('/'));
  if (!fs.lstatSync(filename).isFile()) throw new Error('Source file is not a regular file.');
  const source = fs.readFileSync(filename, 'utf8');
  const items = [];
  if (path.extname(filename) === '.html') inspectHtml(root, filename, source, items);
  else inspectJavaScript(root, filename, source, items);
  return items.map((item) => ({ ...item, section: sectionForSource(item.file) }));
}

export function scanInventory(root) {
  const verification = getVerification(root).value;
  const items = flattenCatalog(getCatalog(root).value).map((item) => ({
    ...item,
    file: `localisation/en/${item.key.split('.')[0]}.json`,
    verified: verification.verified[item.key] === hash(item.text),
    origin: verification.origins[item.key] || null,
  }));
  const warnings = [];
  inspectContent(root, items, warnings);
  for (const [directory, extensions] of SCAN_ROOTS) {
    for (const filename of filesIn(path.join(root, directory), extensions)) {
      const source = fs.readFileSync(filename, 'utf8');
      try {
        if (path.extname(filename) === '.html') inspectHtml(root, filename, source, items);
        else inspectJavaScript(root, filename, source, items);
      } catch (error) {
        warnings.push(`${path.relative(root, filename)}: ${error.message}`);
      }
    }
  }
  if (fs.existsSync(path.join(root, 'backend', 'app'))) {
    const result = spawnSync(pythonExecutable(root), [PYTHON_SCANNER, root], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      warnings.push(`Python inventory failed: ${result.error?.message || result.stderr.trim() || `exit ${result.status}`}`);
    } else {
      try {
        const backend = JSON.parse(result.stdout);
        items.push(...backend.items);
        warnings.push(...backend.warnings);
      } catch (error) {
        warnings.push(`Python inventory returned invalid output: ${error.message}`);
      }
    }
  }
  return {
    items: items.map((item) => item.type === 'source' ?
      { ...item, section: sectionForSource(item.file) } : item),
    warnings,
  };
}

export function migrateText(root, candidate, name, value = candidate?.text, section = 'content') {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
    throw new Error('Use a key starting with a letter, followed by letters, numbers or underscores.');
  }
  if (!candidate || candidate.type !== 'source' || !candidate.migratable || typeof candidate.file !== 'string') {
    throw new Error('This text cannot be migrated automatically.');
  }
  if (typeof value !== 'string') throw new Error('Replacement text must be a string.');
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(section) ||
      ![sectionForSource(candidate.file), 'content'].includes(section)) {
    throw new Error('Invalid catalog section for this source.');
  }
  const candidates = SCAN_ROOTS.some(([directory]) => candidate.file.startsWith(`${directory}/`)) ?
    scanSourceFile(root, candidate.file) : scanInventory(root).items;
  const current = candidates.find((item) =>
    item.type === 'source' && item.file === candidate.file &&
    item.start === candidate.start && item.end === candidate.end &&
    item.sourceHash === candidate.sourceHash && item.text === candidate.text &&
    item.kind === candidate.kind && item.migratable);
  if (!current) throw new Error('The source changed. Refresh the inventory before migrating.');
  const filename = path.resolve(root, current.file);
  const source = fs.readFileSync(filename, 'utf8');
  const catalog = getCatalog(root);
  const file = catalogFile(catalog, section);
  if (catalog.value[section] === undefined) catalog.value[section] = {};
  const content = catalog.value[section];
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new Error('The catalog content section must be an object.');
  }
  if (Object.hasOwn(content, name)) throw new Error(`Catalog key ${section}.${name} already exists.`);
  content[name] = value;

  let replacement;
  let prefix = '';
  if (['Python response text', 'Dynamic Python text'].includes(current.kind)) {
    const values = current.kind === 'Dynamic Python text' ?
      `, {${current.templateExpressions.map((expr, index) => `"value${index + 1}": ${expr}`).join(', ')}}` : '';
    const expression = `__dlns_site_text(${JSON.stringify(`${section}.${name}`)}${values})`;
    const body = `${source.slice(0, current.start)}${expression}${source.slice(current.end)}`;
    if (current.pythonHasImport) {
      prefix = '';
      replacement = body;
    } else {
      const newline = source.includes('\r\n') ? '\r\n' : '\n';
      replacement = `${body.slice(0, current.pythonImportOffset)}from backend.app.localisation import site_text as __dlns_site_text${newline}${body.slice(current.pythonImportOffset)}`;
    }
  } else if (current.kind.startsWith('Template ')) {
    const quote = current.kind !== 'Template text' && source[current.start - 1] === "'" ? '"' : "'";
    replacement = `{{ site_text[${quote}${section}${quote}][${quote}${name}${quote}] }}`;
  } else {
    const tree = parse(source, { sourceType: 'unambiguous', plugins: ['jsx'] });
    const helper = helperImport(root, filename, tree, source);
    const values = current.kind === 'Dynamic JavaScript template' ?
      `, { ${current.templateExpressions.map((expr, index) => `value${index + 1}: \`\${${expr}}\``).join(', ')} }` : '';
    const expression = `__dlnsSiteText(${JSON.stringify(`${section}.${name}`)}${values})`;
    prefix = helper.existing ? '' :
      `import { siteText as __dlnsSiteText } from ${JSON.stringify(helper.relative)};\n`;
    replacement = ['JSX expression text', 'JavaScript property', 'Dynamic JavaScript template'].includes(current.kind) ?
      expression : `{${expression}}`;
  }
  const changed = ['Python response text', 'Dynamic Python text'].includes(current.kind) ? replacement :
    `${prefix}${source.slice(0, current.start)}${replacement}${source.slice(current.end)}`;

  if (!catalogFileUnchanged(file) ||
      hash(fs.readFileSync(filename, 'utf8')) !== current.sourceHash) {
    throw new Error('The catalog or source changed on disk. Refresh and try again.');
  }
  const updatedCatalog = `${JSON.stringify(content, null, 2)}\n`;
  writeAtomic(file.filename, updatedCatalog);
  try {
    if (hash(fs.readFileSync(filename, 'utf8')) !== current.sourceHash) {
      throw new Error('The source changed on disk. Refresh and try again.');
    }
    writeAtomic(filename, changed);
  } catch (error) {
    if (fs.readFileSync(file.filename, 'utf8') !== updatedCatalog) {
      throw new Error(`The source could not be updated and the catalog changed concurrently. Review ${section}.${name}: ${error.message}`);
    }
    if (file.source === null) fs.unlinkSync(file.filename);
    else writeAtomic(file.filename, file.source);
    throw error;
  }
  const key = `${section}.${name}`;
  try {
    const state = getVerification(root);
    state.value.origins[key] = { file: current.file, line: current.line };
    if (!catalogFileUnchanged(state)) throw new Error('Verification file changed on disk.');
    writeAtomic(state.filename, `${JSON.stringify(state.value, null, 2)}\n`);
  } catch (error) {
    throw new Error(`Text was migrated as ${key}, but its source location could not be recorded: ${error.message}`);
  }
  return key;
}
