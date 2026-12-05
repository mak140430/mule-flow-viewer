// Mule configuration-properties files flattened to dotted keys, e.g. `pr.file.path.full`.
// Covers the YAML Mule projects actually use: nested maps, scalars, quotes, comments.

const YAML_ESC = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/', 0: '\0' };
const unquote = (v) => {
  v = v.trim();
  // "…" takes backslash escapes, '…' only '' for a quote; an escape YAML does not know is kept as written
  if (v.length > 1 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(.)/g, (m, c) => YAML_ESC[c] ?? m);
  if (v.length > 1 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v.replace(/\s+#.*$/, '');
};

const PROP_ESC = { n: '\n', t: '\t', r: '\r', f: '\f' };

export function parseYaml(text) {
  const out = {};
  const stack = []; // [{indent, key}]
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim() || /^\s*#/.test(raw) || /^\s*-\s/.test(raw)) return;
    const m = /^(\s*)("[^"]+"|'[^']+'|[^:#]+?)\s*:(?:\s+(.*))?$/.exec(raw);
    if (!m) return;
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const key = unquote(m[2]);
    const value = m[3] === undefined ? '' : unquote(m[3]);
    const full = [...stack.map((s) => s.key), key].join('.');
    if (value === '' || value === '|' || value === '>') stack.push({ indent, key });
    else out[full] = { value, line: i + 1 };
  });
  return out;
}

export function parseProperties(text) {
  const out = {};
  text.split(/\r?\n/).forEach((raw, i) => {
    const m = /^\s*([^#!=:\s][^=:]*?)\s*[=:]\s*(.*)$/.exec(raw);
    // Java properties: a backslash takes the next character as it is (\\n, \\t: their control characters)
    if (m) out[m[1]] = { value: m[2].replace(/\\(.)/g, (_, c) => PROP_ESC[c] ?? c), line: i + 1 };
  });
  return out;
}

/** `${a.b}` keys inside a string. */
export function placeholderKeys(s) {
  return [...s.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]);
}
