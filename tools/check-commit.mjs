// Validates a commit message or pull request title against Conventional Commits 1.0.0.
import { readFileSync } from 'node:fs';
import { parseCommitMessage } from './lib/release.mjs';

const args = process.argv.slice(2);
let message;
if (args[0] === '--file') {
  if (!args[1]) {
    console.error('usage: node tools/check-commit.mjs --file <path> | "<message>"');
    process.exit(2);
  }
  message = readFileSync(args[1], 'utf8')
    .split('\n')
    .filter((line) => !line.startsWith('#'))
    .join('\n')
    .trim();
} else {
  message = args.join(' ');
}
if (!message) {
  console.error('usage: node tools/check-commit.mjs --file <path> | "<message>"');
  process.exit(2);
}
const result = parseCommitMessage(message);
if (!result.valid) {
  console.error('Commit message does not follow Conventional Commits 1.0.0:');
  for (const error of result.errors) console.error(`  - ${error}`);
  console.error('Expected: type(scope)!: imperative summary');
  process.exit(1);
}
