// Fails when package-lock.json contains a package that does not come from the public npm registry.
// Usage: node scripts/check-registry.mjs [path to lockfile]
import { readFileSync } from 'node:fs';

const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';
const lockfilePath = process.argv[2] ?? 'package-lock.json';

function findProblem(path, entry) {
  // The root project and the workspaces are local folders, not downloads.
  const isLocal = !path.includes('node_modules/') || entry.link === true;
  // A bundled package is inside its parent's download, so it has no URL of its own.
  if (isLocal || entry.inBundle === true) return null;
  if (!entry.resolved) return 'has no download URL';
  if (entry.resolved.startsWith(PUBLIC_REGISTRY)) return null;
  // Print only the host: the full URL could contain a token.
  const host = URL.canParse(entry.resolved) ? new URL(entry.resolved).host : 'an unknown source';
  return `comes from ${host || 'a local file'}`;
}

let packages;
try {
  packages = JSON.parse(readFileSync(lockfilePath, 'utf8')).packages;
} catch (error) {
  console.error(`Cannot read ${lockfilePath}: ${error.message}`);
  process.exit(1);
}
if (!packages) {
  console.error(`${lockfilePath} has no "packages" section.`);
  process.exit(1);
}

const problems = Object.entries(packages)
  .map(([path, entry]) => ({ path, problem: findProblem(path, entry) }))
  .filter(({ problem }) => problem !== null);

if (problems.length > 0) {
  console.error(`Packages not from ${PUBLIC_REGISTRY}:`);
  for (const { path, problem } of problems) console.error(`- ${path} ${problem}`);
  process.exit(1);
}
console.log(`${lockfilePath}: every package comes from ${PUBLIC_REGISTRY}`);
