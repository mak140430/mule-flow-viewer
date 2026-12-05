// The owner's apps as one system: which app's HTTP requests reach which app's listeners and API resources. Built
// from each app's own files (no AI): its entry points and its HTTP request configurations, properties resolved for
// one environment, then each request matched to the route that serves it by method and path, and by the name of the
// app its host or property names. What matches nothing is an outside system, named by its host.
//
// The match is as good as the files: a URL built at run time, or one that goes through a gateway whose paths differ
// from the app's own, matches only as far as the literal parts and the property names tell.

import { entryPoints, outboundCalls } from './surface.js';
import { walkFlow } from './model.js';

const joinPath = (...parts) => `/${parts.map((p) => (p || '').replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** `${key}` resolved in `env`; what stays unresolved stays as it is. */
function resolve(project, text, env) {
  if (!text || !text.includes('${')) return text || '';
  return text.replace(/\$\{([^}]+)\}/g, (all, k) => {
    if (k.startsWith('secure::')) return all;
    const r = project.resolveProperty(k, env);
    return r && !/^!\[/.test(r.value) ? r.value : all;
  });
}

/** The literal parts of a path, with what is computed (#[...], ${...} left over, {param}) as {}; a listener's own * stays. */
export function pathPattern(path) {
  let p = String(path || '').trim();
  const expr = /^#\[([\s\S]*)\]$/.exec(p);
  if (expr) {
    // an expression: its string literals, joined by what is computed between them
    const code = expr[1].trim();
    const found = [...code.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)];
    const literals = found.map((m) => (m[1] ?? m[2]).replace(/\$\([^)]*\)/g, '\0'));
    // computed parts before the first literal or after the last are some value too: '/prices/' ++ vars.sku
    const last = found.at(-1);
    p = literals.length
      ? `${found[0].index > 0 ? '\0' : ''}${literals.join('\0')}${last.index + last[0].length < code.length ? '\0' : ''}`
      : '\0';
  }
  p = p.replace(/#\[[^\]]*\]/g, '\0').replace(/\$\{[^}]+\}/g, '\0').replace(/\{[^}]*\}|\([^)]*\)|:[A-Za-z_]\w*/g, '\0').split('?')[0];
  return joinPath(...p.split('/')).replace(/\0+/g, '{}').toLowerCase();
}

/**
 * Whether a request's path pattern reaches a route's: segment by segment, {} on either side matching anything in
 * that segment (a route's {} and a request's computed part are both "some value"); a route ending in /* takes
 * everything under it. -> 0 (no), 1 (through a wildcard or a computed part), 2 (exactly, parameters included).
 */
export function pathMatch(call, route) {
  const a = call.split('/').filter(Boolean);
  const b = route.split('/').filter(Boolean);
  const tail = b[b.length - 1] === '*' && route.endsWith('/*');
  if (tail) b.pop();
  if (tail ? a.length < b.length : a.length !== b.length) return 0;
  let exact = !tail;
  const re = (s) => new RegExp(`^${s.split(/\{\}|\*/).map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  for (let i = 0; i < b.length; i++) {
    if (a[i] === b[i]) continue;
    if (/\{\}|\*/.test(b[i]) && re(b[i]).test(a[i].replace(/\{\}/g, 'x'))) { exact = false; continue; }
    if (/\{\}/.test(a[i]) && re(a[i]).test(b[i])) { exact = false; continue; }
    return 0;
  }
  return exact ? 2 : 1;
}

/** Where a step is: its flow's file, its own line. */
const at = (flow, step) => ({ file: flow?.file || '', line: (step || flow)?.node?.line || 0 });

/**
 * One app's side of the map, from its loaded project: {name, routes: [{method, path, pattern, flow, file, line}],
 * calls: [{method, path, pattern, host, hint, config, flow, label, file, line}]}.
 */
export function surfaceOf(name, project, env) {
  const routes = [];
  for (const e of entryPoints(project)) {
    // a listener an APIkit router sits behind is reached through its resources, not as /api/*
    if (e.kind === 'api' || (e.kind === 'http' && !e.routes?.length)) {
      routes.push({ method: e.method, path: resolve(project, e.path, env), pattern: pathPattern(resolve(project, e.path, env)), flow: e.flow.name, ...at(e.flow, e.kind === 'api' ? null : e.source) });
    }
  }
  const calls = [];
  for (const c of outboundCalls(project)) {
    if (c.config.key !== 'http:request-config') continue;
    const cfg = c.config.node;
    const conn = cfg.children.find((x) => x.local === 'request-connection')?.attrs || {};
    const rawHost = conn.host || '';
    const host = resolve(project, rawHost, env);
    const base = resolve(project, cfg.attrs.basePath || '', env);
    for (const u of c.uses) {
      const a = u.processor.node.attrs;
      if (u.processor.key !== 'http:request') continue;
      let path = resolve(project, a.path || '', env);
      let callHost = host;
      if (a.url) {
        const url = resolve(project, a.url, env);
        const m = /^[a-z]+:\/\/([^/:]+)(?::\d+)?(\/[^?#]*)?/i.exec(url);
        if (m) { callHost = m[1]; path = m[2] || '/'; } else path = url;
      }
      const full = /^#\[/.test(path) && base ? `${base}/${path}` : joinPath(base, path);
      const method = (a.method || 'GET').includes('#[') ? 'ANY' : (a.method || 'GET').toUpperCase();
      // what names the app called: its host, else the property its host comes from (orders.api.host)
      const hint = [callHost, ...[...rawHost.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]), c.config.name].join(' ');
      // an expression's pattern still sits under the config's basePath
      const pattern = /^#\[/.test(path) ? joinPath(pathPattern(base || '/'), pathPattern(path)) : pathPattern(full);
      calls.push({ method, path: /^#\[/.test(path) ? path : full, pattern, host: /\$\{/.test(callHost) ? '' : callHost, hint,
        config: c.config.name, flow: u.flow.name, label: u.label, ...at(u.flow, u.processor) });
    }
  }
  return { name, routes, calls };
}

/** How strongly a call's host or property names an app: 2 (the host has its name), 1 (a property does), 0. */
function names(call, app) {
  const n = squash(app.name);
  if (n.length < 3) return 0;
  if (squash(call.host).includes(n)) return 2;
  return squash(call.hint).includes(n) ? 1 : 0;
}

/**
 * The map of every app: {apps: [surface], edges: [{from, call, to, route, sure}], outside: [{host, calls: [call],
 * from}]}. An edge is sure when the host names the app, or when one app alone has a route the call matches exactly.
 */
export function buildServiceMap(surfaces) {
  const edges = [];
  const outside = new Map();
  for (const app of surfaces) {
    for (const call of app.calls) {
      let best = null;
      for (const other of surfaces) {
        if (other === app) continue;
        const named = names(call, other);
        for (const route of other.routes) {
          if (call.method !== 'ANY' && route.method !== 'ANY' && !route.method.split(', ').includes(call.method)) continue;
          const m = pathMatch(call.pattern, route.pattern);
          if (!m) continue;
          // the longest name a host has wins: orders-api-v2.host is orders-api-v2's, not orders-api's
          const score = named * 10 + m + (named ? squash(other.name).length / 1000 : 0);
          if (!best || score > best.score) best = { score, named, exact: m === 2, to: other, route, ties: 0 };
          else if (score === best.score && other !== best.to) best.ties++;
        }
      }
      // a path alone, with nothing naming the app and another app's route as good: not a match
      if (best && (best.named || (best.exact && !best.ties))) {
        edges.push({ from: app, call, to: best.to, route: best.route, sure: best.named === 2 || (best.exact && !best.ties) });
      } else {
        const host = call.host || call.config;
        const key = `${app.name}\n${host}`;
        if (!outside.has(key)) outside.set(key, { host, from: app, calls: [] });
        outside.get(key).calls.push(call);
      }
    }
  }
  return { apps: surfaces, edges, outside: [...outside.values()] };
}

/**
 * The part of the map a request to `app`'s entry point `start` (a route, or null for every route of the app) goes
 * through: the edges from the flows it reaches, then from the routes those reach, and so on.
 * reaches(app, flowName) -> Set of flow names that flow runs (its own references).
 */
export function scenarioFrom(map, app, start, reaches) {
  const seen = new Set();
  const edges = [];
  const outside = [];
  const queue = (start ? [[app, start.flow]] : app.routes.map((r) => [app, r.flow]));
  while (queue.length) {
    const [a, flow] = queue.shift();
    const key = `${a.name}\n${flow}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const flows = reaches(a, flow);
    for (const e of map.edges) {
      if (e.from === a && flows.has(e.call.flow) && !edges.includes(e)) { edges.push(e); queue.push([e.to, e.route.flow]); }
    }
    for (const o of map.outside) {
      if (o.from === a && o.calls.some((c) => flows.has(c.flow)) && !outside.includes(o)) outside.push(o);
    }
  }
  return { edges, outside };
}

/** The flows a flow runs: itself and every flow it references, transitively. */
export function flowsReached(project, name) {
  const out = new Set();
  const visit = (n) => {
    if (out.has(n)) return;
    const flow = project.flows.get(n);
    if (!flow) return;
    out.add(n);
    walkFlow(flow, (p) => { if (p.kind === 'flow-ref' && p.node.attrs.name && !p.node.attrs.name.includes('#[')) visit(p.node.attrs.name); });
  };
  visit(name);
  return out;
}

/** The map in words, one call a line, for the model: who calls what, from which flow and line, served by which flow. */
export function describeMap({ edges, outside }) {
  const lines = edges.map((e) => `- ${e.from.name} (${e.call.flow}, ${e.call.file}:${e.call.line}) calls ${e.call.method} ${e.call.path} -> ${e.to.name} ${e.route.method} ${e.route.path} (${e.route.flow})${e.sure ? '' : ' [matched by path only]'}`)
    .concat(outside.map((o) => `- ${o.from.name} calls an outside system ${o.host}: ${[...new Set(o.calls.map((c) => `${c.method} ${c.path}`))].join(', ')}`));
  return `# How these apps call each other (matched from their files)\n\n${lines.join('\n') || 'No HTTP call between them was matched.'}\n`;
}

const label = (s) => String(s).replace(/"/g, "'");

/** A Mermaid flowchart of edges (and outside systems): apps as boxes, outside systems as rounded ones. */
export function mermaidOf({ edges, outside }) {
  const lines = ['flowchart LR'];
  // ids by a counter, per kind: an app named "ext-orders" and the host "orders" stay two boxes
  const ids = new Map();
  const node = (key, text, shape) => {
    if (!ids.has(key)) { ids.set(key, `n${ids.size}`); lines.push(`  ${ids.get(key)}${shape[0]}"${label(text)}"${shape[1]}`); }
    return ids.get(key);
  };
  // one arrow per app, route and kind: a route called from many flows is one line (×n), and Mermaid has an edge limit
  const arrows = new Map();
  for (const e of edges) {
    const a = node(`app:${e.from.name}`, e.from.name, ['[', ']']);
    const b = node(`app:${e.to.name}`, e.to.name, ['[', ']']);
    const text = `${e.call.method === 'ANY' ? e.route.method : e.call.method} ${e.route.path}${e.sure ? '' : ' ?'}`;
    const k = `${a}|${b}|${text}`;
    arrows.set(k, { a, b, text, n: (arrows.get(k)?.n || 0) + 1 });
  }
  for (const { a, b, text, n } of arrows.values()) lines.push(`  ${a} -->|"${label(text)}${n > 1 ? ` ×${n}` : ''}"| ${b}`);
  for (const o of outside) {
    const a = node(`app:${o.from.name}`, o.from.name, ['[', ']']);
    const key = node(`host:${o.host}`, o.host, ['(', ')']);
    const what = [...new Set(o.calls.map((c) => `${c.method} ${c.path}`))];
    lines.push(`  ${a} -.->|"${label(what.slice(0, 2).join(', ') + (what.length > 2 ? ` +${what.length - 2}` : ''))}"| ${key}`);
  }
  return lines.join('\n');
}
