import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

/**
 * A very small stand-in for the `ejs` package, used only when `ejs` is not installed, so the
 * admin templates can still be rendered in tests. It supports what the templates use:
 * <% code %>, <%= escaped %>, <%- raw %>, <%# comment %> and include(path, data).
 * Included files see the parent's data too, as in ejs.
 */
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;' }[c]));

async function compile(path) {
  const source = await readFile(path, 'utf8');
  let code = 'let __out = "";\n';
  let index = 0;
  const tag = /<%([=\-#]?)([\s\S]*?)%>/g;
  for (let match = tag.exec(source); match; match = tag.exec(source)) {
    code += `__out += ${JSON.stringify(source.slice(index, match.index))};\n`;
    const [, kind, body] = match;
    if (kind === '=') code += `__out += __escape(${body.trim()});\n`;
    else if (kind === '-') code += `__out += (${body.trim()});\n`;
    else if (kind === '#') { /* comment */ } else code += `${body}\n`;
    index = match.index + match[0].length;
  }
  code += `__out += ${JSON.stringify(source.slice(index))};\nreturn __out;`;
  // eslint-disable-next-line no-new-func
  return new Function('locals', '__escape', 'include', `with (locals) {\n${code}\n}`);
}

export async function renderFileLite(path, data = {}) {
  const fn = await compile(path);
  const pending = [];
  const include = (relative, extra = {}) => {
    const target = resolve(dirname(path), relative.endsWith('.ejs') ? relative : `${relative}.ejs`);
    // Rendering is async (file reads), so includes are resolved synchronously from a cache filled below.
    const cached = includeCache.get(target);
    if (cached === undefined) throw new Error(`include not preloaded: ${target}`);
    return renderSync(cached, target, { ...data, ...extra });
  };
  await preload(path);
  return fn({ ...data, locals: data }, escapeHtml, include);
}

const includeCache = new Map();

async function preload(path) {
  const source = await readFile(path, 'utf8');
  for (const match of source.matchAll(/include\(\s*(['"`])([^'"`]+)\1/g)) {
    const target = resolve(dirname(path), match[2].endsWith('.ejs') ? match[2] : `${match[2]}.ejs`);
    if (!includeCache.has(target)) {
      includeCache.set(target, await compile(target));
      await preload(target);
    }
  }
}

function renderSync(fn, path, data) {
  const include = (relative, extra = {}) => {
    const target = resolve(dirname(path), relative.endsWith('.ejs') ? relative : `${relative}.ejs`);
    return renderSync(includeCache.get(target), target, { ...data, ...extra });
  };
  return fn({ ...data, locals: data }, escapeHtml, include);
}
