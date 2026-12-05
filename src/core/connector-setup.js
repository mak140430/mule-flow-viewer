// A global configuration added by a connector drop comes out empty (<db:config name="Db_Config"/>), which does not
// deploy. For the connectors most projects use, a short form fills in its connection: each value goes into the
// project's property files as ${key} (one key per field, the same value in each environment's file, to change per
// environment), secrets as ${secure::key} and never written in plain text. Plain edits, kept as changes like the drop.
//
// The catalog has no connection parameters (they are in each connector's schema, inside its jar), so these are
// written out here for the common connectors; any other connector gets a notice to fill its connection in the XML.

import { unitOf } from './connectors.js';

const F = (name, label, extra = {}) => ({ name, label, ...extra });
const host = (d = '') => F('host', 'Host', { default: d, required: true });
const port = (d) => F('port', 'Port', { default: String(d), required: true });
const user = (name = 'user') => F(name, 'User', { required: true });
const secret = (name = 'password', label = 'Password') => F(name, label, { secret: true });

/**
 * `prefix:config-element` -> {connections: [{element, label, fields, inner?}], attrs?: [fields on the config itself]}.
 * inner(attrs) -> markup inside the connection element (JMS's factory), when its fields are not its own attributes.
 */
export const SETUPS = {
  'http:listener-config': { connections: [{ element: 'http:listener-connection', label: 'HTTP listener', fields: [host('0.0.0.0'), port(8081)] }] },
  'http:request-config': {
    attrs: [F('basePath', 'Base path', { default: '/' })],
    connections: [{ element: 'http:request-connection', label: 'HTTP request', fields: [F('protocol', 'Protocol', { default: 'HTTPS', choices: ['HTTPS', 'HTTP'] }), host(), port(443)] }],
  },
  'db:config': {
    connections: [
      { element: 'db:my-sql-connection', label: 'MySQL', fields: [host(), port(3306), user(), secret(), F('database', 'Database', { required: true })] },
      { element: 'db:oracle-connection', label: 'Oracle', fields: [host(), port(1521), user(), secret(), F('serviceName', 'Service name', { required: true })] },
      { element: 'db:mssql-connection', label: 'SQL Server', fields: [host(), port(1433), user(), secret(), F('databaseName', 'Database', { required: true })] },
      { element: 'db:generic-connection', label: 'Other (JDBC URL)', fields: [F('url', 'JDBC URL', { required: true }), F('driverClassName', 'Driver class', { required: true }), user(), secret()] },
    ],
  },
  'sftp:config': { connections: [{ element: 'sftp:connection', label: 'SFTP', fields: [host(), port(22), F('username', 'User', { required: true }), secret(), F('workingDir', 'Folder', { default: '/' })] }] },
  'ftp:config': { connections: [{ element: 'ftp:connection', label: 'FTP', fields: [host(), port(21), F('username', 'User', { required: true }), secret(), F('workingDir', 'Folder', { default: '/' })] }] },
  'file:config': { connections: [{ element: 'file:connection', label: 'File', fields: [F('workingDir', 'Folder', { required: true })] }] },
  'email:smtp-config': { connections: [{ element: 'email:smtp-connection', label: 'SMTP', fields: [host(), port(587), user(), secret()] }] },
  'email:imap-config': { connections: [{ element: 'email:imap-connection', label: 'IMAP', fields: [host(), port(993), user(), secret()] }] },
  'email:pop3-config': { connections: [{ element: 'email:pop3-connection', label: 'POP3', fields: [host(), port(995), user(), secret()] }] },
  'jms:config': {
    connections: [{
      element: 'jms:active-mq-connection', label: 'ActiveMQ', fields: [F('brokerUrl', 'Broker URL', { default: 'tcp://localhost:61616', required: true, inner: true }), F('username', 'User'), secret()],
      inner: (a) => `<jms:factory-configuration brokerUrl="${a.brokerUrl}"/>`,
    }],
  },
  'vm:config': {
    connections: [{ element: 'vm:queues', label: 'VM queue', fields: [F('queueName', 'Queue', { required: true, inner: true, literal: true })], inner: (a) => `<vm:queue queueName="${a.queueName}"/>` }],
  },
  'salesforce:sfdc-config': { connections: [{ element: 'salesforce:basic-connection', label: 'Username and password', fields: [F('username', 'User', { required: true }), secret(), secret('securityToken', 'Security token')] }] },
  'wsc:config': { connections: [{ element: 'wsc:connection', label: 'Web service', fields: [F('wsdlLocation', 'WSDL', { required: true }), F('service', 'Service', { required: true }), F('port', 'Port', { required: true }), F('address', 'Address', { required: true })] }] },
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The property key prefix for a configuration: its connector's prefix, then the config's name when that one is used. */
export function keyPrefix(entryPrefix, configName, taken) {
  const base = entryPrefix.replace(/[^\w-]/g, '');
  return taken(base) ? configName.toLowerCase().replace(/[^\w]+/g, '_') : base;
}

/**
 * The configuration's markup, filled in. key: `prefix:config-element`; values: {field: text}; props: whether values
 * go to properties (else written as they are); prefix: the property key prefix.
 * -> {markup, properties: [[key, value]], secure: [key]}
 */
export function configMarkup(key, name, docName, connection, values, { props = true, prefix }) {
  const setup = SETUPS[key];
  const properties = [];
  const secure = [];
  const ref = (f) => {
    const v = values[f.name] ?? f.default ?? '';
    if (f.literal || (!props && !f.secret)) return esc(v);
    const k = `${prefix}.${f.name}`;
    if (f.secret) { secure.push(k); return `\${secure::${k}}`; }
    properties.push([k, v]);
    return `\${${k}}`;
  };
  const attrs = (fields) => fields.filter((f) => !f.inner).map((f) => ` ${f.name}="${ref(f)}"`).join('');
  const own = attrs(setup.attrs || []);
  const innerValues = Object.fromEntries(connection.fields.filter((f) => f.inner).map((f) => [f.name, ref(f)]));
  const body = connection.inner ? connection.inner(innerValues) : '';
  const conn = body
    ? `<${connection.element}${attrs(connection.fields)}>\n\t\t${body}\n\t</${connection.element}>`
    : `<${connection.element}${attrs(connection.fields)}/>`;
  const markup = `<${key} name="${esc(name)}" doc:name="${esc(docName)}"${own}>\n\t${conn}\n</${key}>`;
  return { markup, properties, secure };
}

/** The empty configuration in the file replaced with markup, indented like it. -> text | null (not found as added). */
export function fillConfig(text, key, name, markup) {
  const re = new RegExp(`([ \\t]*)<${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+name="${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`);
  const m = re.exec(text);
  if (!m) return null;
  const ind = m[1];
  const unit = unitOf(text);
  const block = markup.split('\n').map((l, i) => (i ? ind : '') + l.replace(/^\t+/, (t) => unit.repeat(t.length))).join('\n');
  return text.slice(0, m.index) + ind + block + text.slice(m.index + m[0].length);
}

/** A property file with keys it does not have yet, at its end. format: 'yaml' | 'properties'. -> {text, added: [key]} */
export function withProperties(text, format, pairs, has) {
  const add = pairs.filter(([k]) => !has(k));
  if (!add.length) return { text, added: [] };
  const line = ([k, v]) => (format === 'yaml' ? `${k}: "${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : `${k}=${String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`);
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  return { text: `${text}${sep}${add.map(line).join('\n')}\n`, added: add.map(([k]) => k) };
}
