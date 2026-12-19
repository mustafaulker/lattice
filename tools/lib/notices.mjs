// Builds the third-party notices shipped in each VSIX. The bundles contain code from
// npm packages whose licenses require their copyright and permission notices to travel
// with it, so the text is collected from the installed packages at packaging time.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function readManifest(dir) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
}

function findPackage(name, from, root) {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dir === root || dir === dirname(dir)) return undefined;
  }
}

function personName(person) {
  return typeof person === 'string' ? person.replace(/\s*[<(].*$/, '') : person?.name;
}

/** License text of a package: its license file, else the license section of its README. */
export function licenseText(dir, manifest) {
  const files = readdirSync(dir).sort();
  const licenseFiles = files.filter((name) => /^(licen[cs]e|copying|notice)([.-]|$)/i.test(name));
  if (licenseFiles.length > 0) {
    return licenseFiles.map((name) => readFileSync(join(dir, name), 'utf8').trim()).join('\n\n');
  }

  const readme = files.find((name) => /^readme/i.test(name));
  const section = readme
    ? /^#+\s*licen[cs]e\s*$([\s\S]*?)(?=^#+\s|(?![\s\S]))/im
        .exec(readFileSync(join(dir, readme), 'utf8'))?.[1]
        .trim()
    : undefined;
  const text = section && /copyright/i.test(section) ? section : '';
  if (/permission is hereby granted/i.test(text)) return text;

  if (!manifest.license) throw new Error(`${manifest.name} declares no license`);
  const author = personName(manifest.author);
  const repository = manifest.repository?.url ?? manifest.repository;
  const source = repository
    ?.replace(/^git\+/, '')
    .replace(/^git:/, 'https:')
    .replace(/\.git$/, '');
  const declared = [
    `Declared license: ${manifest.license}`,
    author && `Author: ${author}`,
    source && `Source: ${source}`,
  ]
    .filter(Boolean)
    .join('\n');
  return [text || declared, manifest.license === 'MIT' ? MIT_TEXT : ''].filter(Boolean).join('\n\n');
}

/** Every npm package an extension can bundle: its runtime dependencies, transitively. */
export function collectPackages(extensionDir, root) {
  const found = new Map();
  const queue = [extensionDir];
  while (queue.length > 0) {
    const dir = queue.pop();
    const manifest = readManifest(dir);
    const optional = manifest.optionalDependencies ?? {};
    for (const name of Object.keys({ ...manifest.dependencies, ...optional })) {
      const location = findPackage(name, dir, root);
      if (!location) {
        if (name in optional) continue;
        throw new Error(`${name}, required by ${manifest.name}, is not installed; run npm ci`);
      }
      if (found.has(location)) continue;
      found.set(location, readManifest(location));
      queue.push(location);
    }
  }
  return [...found]
    .filter(([, manifest]) => !manifest.name.startsWith('@lattice/'))
    .map(([dir, manifest]) => ({
      name: manifest.name,
      version: manifest.version,
      license: manifest.license ?? 'see below',
      text: licenseText(dir, manifest).replace(/\r\n/g, '\n'),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function formatNotices(displayName, packages) {
  const rule = '-'.repeat(80);
  const header = `${displayName} is built with the third-party packages below. Each remains under its own license.`;
  const entries = packages.map(
    ({ name, version, license, text }) => `${rule}\n${name} ${version} (${license})\n${rule}\n\n${text}`,
  );
  return `${[header, ...entries].join('\n\n')}\n`;
}
