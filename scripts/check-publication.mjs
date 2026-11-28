// Check the Git index so partially staged files are checked exactly as they will be committed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';

const demoFingerprint = '701c0a5d5215bc24f837a35994a46042f61eacc7776907d35659f755c7cd5a6b';
const assetExtension = /\.(?:html|css|m?js|svg|png|jpe?g|gif|webp|avif|ico|woff2?)$/i;
const textAsset = /\.(?:html|css|m?js|svg)$/i;

function stagedText(path) {
  return execFileSync('git', ['show', ':' + path], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function checkDemo(text) {
  const doc = JSON.parse(text);
  const ids = new Set(doc.students.map(student => student.id));
  for (const student of doc.students) {
    if ('matches' in student && !(Array.isArray(student.matches) && student.matches.every(id => ids.has(id)))) {
      throw new Error('Demo rankings must reference demo profiles.');
    }
    delete student.matches;
  }
  // Rankings can change on every scoring run. Review changes to the fictional source data separately.
  const digest = createHash('sha256').update(JSON.stringify(doc)).digest('hex');
  if (digest !== demoFingerprint) throw new Error('The demo differs from the reviewed fictional profiles.');
}

const entries = execFileSync('git', ['ls-files', '--stage', '-z'], { encoding: 'utf8' });
for (const entry of entries.split('\0').filter(Boolean)) {
  const path = entry.slice(entry.indexOf('\t') + 1);
  const isExample = path === '.dev.vars.example' || path === '.env.example';
  let reason;
  if (isExample) {
    const blank = stagedText(path).split(/\r?\n/).every(line => /^\s*(?:#.*|[A-Z_][A-Z0-9_]*=\s*)?$/.test(line));
    if (!blank) reason = 'Keep example configuration values blank.';
  } else if (/^(?:\.env|\.dev\.vars)(?:\.|$)/i.test(basename(path)) || path.split('/').includes('private')) {
    reason = 'Keep credentials and private data outside Git.';
  } else if (path.startsWith('public/')) {
    if (!entry.startsWith('100644 ') && !entry.startsWith('100755 ')) {
      reason = 'Public assets must be regular files.';
    } else if (path === 'public/demo.json') {
      try {
        checkDemo(stagedText(path));
      } catch {
        reason = 'Only the reviewed fictional dataset and rankings of its members belong in the demo.';
      }
    } else if (!assetExtension.test(path)) {
      reason = 'Keep data exports out of public assets.';
    } else if (textAsset.test(path) && /[,{]\s*(?:["']intro["']|intro)\s*:\s*["'\x60]/.test(stagedText(path))) {
      reason = 'This asset contains an embedded profile record.';
    }
  }
  if (reason) {
    console.error(path + ' — ' + reason);
    process.exitCode = 1;
  }
}
