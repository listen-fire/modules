#!/usr/bin/env node
// Serves a checkout's list/ folder on this machine, as GitHub serves the
// list's files, so `listen-fire add` can read this checkout's entries:
// LF_MODULES_LIST is set to the address it prints.
//
//   node scripts/serve-list.mjs <checkout>
//
// It listens on 127.0.0.1 at a port the system picks, prints
// `listening http://127.0.0.1:<port>/list` once it answers, and ends on
// SIGTERM or when its parent ends. It answers a GET of a plain file inside
// list/ with 200 (a role entry too: `GET /list/limiter=@acme/postgres.json`, the
// path the program asks for), and anything else with 404: it follows no link and serves
// nothing outside list/.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve, sep } from 'node:path';

const [checkout, extra] = process.argv.slice(2);
if (checkout === undefined || extra !== undefined) {
  console.error('usage: node scripts/serve-list.mjs <checkout>');
  process.exit(2);
}
const list = realpathSync(join(resolve(checkout), 'list'));

function fileFor(urlPath) {
  if (!urlPath.startsWith('/list/')) return undefined;
  let wanted;
  try {
    wanted = decodeURIComponent(urlPath.slice('/list/'.length));
  } catch {
    return undefined;
  }
  if (wanted.split('/').some((part) => part === '' || part === '.' || part === '..') || wanted.includes('\\') || wanted.includes('\0')) return undefined;
  const path = join(list, wanted);
  if (!path.startsWith(list + sep)) return undefined;
  try {
    // Every folder on the way and the file itself must be what it says, not a link to elsewhere.
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) return undefined;
  } catch {
    return undefined;
  }
  return path;
}

const server = createServer((request, response) => {
  const path = request.method === 'GET' ? fileFor(new URL(request.url ?? '/', 'http://list').pathname) : undefined;
  if (path === undefined) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return response.end('404: Not Found');
  }
  const body = readFileSync(path);
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': body.length });
  response.end(body);
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  process.stdout.write(`listening http://127.0.0.1:${address.port}/list\n`);
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
// A parent that was killed cannot signal this process, and a check must never leave it running.
const parent = process.ppid;
setInterval(() => {
  if (process.ppid !== parent) process.exit(0);
}, 500).unref();
