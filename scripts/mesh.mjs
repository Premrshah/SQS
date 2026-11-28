// Works out, for every person, who they are most likely to mesh with, using the Jev API
// (TypeSafe AI). The site then shows each signed-in member those people first.
//
//   npm run data:mesh                       ranks private/directory.json
//   npm run data:mesh -- public/demo.json   ranks any other file with the same shape
//   npm run data:mesh -- --dry-run          only says how many pairs it would score
//
// Needs TYPESAFE_API_KEY, in the environment or in a .env file next to package.json.
//
// What is sent to Jev: for each pair of people, their subject tags and intro text, labelled only
// "first" and "second". Names, handles, ages, locations, links and contact details are not sent
// as fields (an intro can of course mention them).
//
// Every pair is scored once. Scores are kept in private/ (which git ignores), so later runs only
// pay for pairs where somebody is new or has changed their intro.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const API_URL = process.env.TYPESAFE_API_URL || 'https://api.typesafe.ai/v1/systemone';
const MODEL = process.env.JEV_MODEL || 'jev-latest';
const KEEP = 25;        // how many people to rank for each person
const FLOOR = 0.4;      // pairs scoring below this are not treated as a match at all
const PARALLEL = 6;     // requests in flight at once
const RUBRIC = 1;       // bump when the questions below change, so every pair is scored again

// Two separate questions, because Jev judges one dimension at a time. Levels run low to high.
const QUESTIONS = {
  interests: {
    type: 'score',
    instructions: 'How close the interests of the first person and the second person are.',
    criteria: [
      'Their interests have nothing in common.',
      'Their interests sit in the same broad area, such as both scientific or both creative, but concern different subjects.',
      'They share a subject or field, though they work on different things within it.',
      'They are drawn to the same specific topic or the same kind of project.',
    ],
  },
  exchange: {
    type: 'score',
    instructions: 'Whether one of the two people is looking for something that the other one offers or does.',
    criteria: [
      'Neither mentions wanting or offering anything the other could help with.',
      'One of them could plausibly help with something the other mentions, though nobody asks for it.',
      'One of them asks for something specific, such as feedback, collaborators or advice, that the other explicitly offers or clearly does.',
    ],
  },
};
const WEIGHTS = { interests: 0.65, exchange: 0.35 };

// ---------- setup ----------

if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !(match[1] in process.env)) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const file = args.find((arg) => !arg.startsWith('--')) || 'private/directory.json';
// Scores are kept per ranked file, so ranking the demo data never discards the real scores.
const CACHE_FILE = file === 'private/directory.json' ? 'private/mesh-scores.json' : `private/mesh-scores.${basename(file, '.json')}.json`;

let directory;
try {
  directory = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`Could not read ${file}: ${error.message}`);
  process.exit(1);
}
const optOut = new Set(directory.optOut || []);
const people = (directory.students || []).filter((s) => s && s.id && !optOut.has(s.id) && !optOut.has(s.discord));

let cache = {};
try {
  cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
} catch {
  // No scores kept yet.
}

const profile = (person) => ({ subjects: person.subjects || [], intro: String(person.intro || '') });
const pairKey = (a, b) => `${a.id}|${b.id}`;
const fingerprint = (a, b) =>
  createHash('sha256').update(JSON.stringify([RUBRIC, profile(a), profile(b)])).digest('hex').slice(0, 16);

// Every unordered pair once, always with the smaller id first so the cache key is stable.
const pairs = [];
for (let i = 0; i < people.length; i++) {
  for (let j = i + 1; j < people.length; j++) {
    const [a, b] = people[i].id < people[j].id ? [people[i], people[j]] : [people[j], people[i]];
    pairs.push({ a, b, key: pairKey(a, b), print: fingerprint(a, b) });
  }
}
const todo = pairs.filter((pair) => !cache[pair.key] || cache[pair.key].print !== pair.print);
console.log(`${people.length} people, ${pairs.length} pairs: ${todo.length} to score, ${pairs.length - todo.length} already scored.`);
if (dryRun) process.exit(0);

if (todo.length && !process.env.TYPESAFE_API_KEY) {
  console.error('TYPESAFE_API_KEY is not set. Put it in .env (which git ignores) or in the environment.');
  process.exit(1);
}

// ---------- scoring ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function scorePair(pair) {
  const body = JSON.stringify({
    model: MODEL,
    state: { first: profile(pair.a), second: profile(pair.b) },
    questions: QUESTIONS,
  });
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(API_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.TYPESAFE_API_KEY}`, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      if (attempt >= 5) throw new Error(`Could not reach Jev: ${error.message}`);
      await sleep(500 * 2 ** attempt);
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt >= 5) throw new Error(`Jev kept answering ${response.status}.`);
      const wait = Number(response.headers.get('Retry-After')) * 1000 || 500 * 2 ** attempt;
      await sleep(Math.min(wait, 60_000));
      continue;
    }
    if (!response.ok) {
      throw new Error(`Jev answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    const answers = (await response.json()).answers || {};
    let total = 0;
    for (const [name, question] of Object.entries(QUESTIONS)) {
      const raw = answers[name] && answers[name].score;
      if (typeof raw !== 'number' || Number.isNaN(raw)) throw new Error(`Jev's answer has no score for "${name}".`);
      // A score is a position on the rubric, 0 to (levels - 1). Bring it to 0..1 before weighting.
      total += WEIGHTS[name] * Math.min(1, Math.max(0, raw / (question.criteria.length - 1)));
    }
    return Math.round(total * 1000) / 1000;
  }
}

function saveCache() {
  mkdirSync('private', { recursive: true });
  writeFileSync(CACHE_FILE, JSON.stringify(cache));
}

let done = 0;
let failure = null;
async function worker() {
  while (todo.length && !failure) {
    const pair = todo.shift();
    try {
      cache[pair.key] = { print: pair.print, score: await scorePair(pair) };
    } catch (error) {
      failure = error;
      return;
    }
    done++;
    if (done % 50 === 0) {
      saveCache();
      console.log(`  ${done} scored, ${todo.length} to go`);
    }
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker));
if (done) saveCache();
if (failure) {
  console.error(`Stopped after ${done} pairs: ${failure.message}\nNothing was written to ${file}. Scores so far are kept, so a rerun picks up where this stopped.`);
  process.exit(1);
}

// ---------- ranking ----------

// Drop cached scores for pairs that no longer exist, then give each person their ranking.
const current = new Set(pairs.map((pair) => pair.key));
for (const key of Object.keys(cache)) if (!current.has(key)) delete cache[key];
if (pairs.length) saveCache();

const scoreOf = (a, b) => (a.id < b.id ? cache[pairKey(a, b)] : cache[pairKey(b, a)]).score;
let withMatches = 0;
for (const person of people) {
  person.matches = people
    .filter((other) => other !== person && scoreOf(person, other) >= FLOOR)
    .sort((x, y) => scoreOf(person, y) - scoreOf(person, x) || (x.id < y.id ? -1 : 1))
    .slice(0, KEEP)
    .map((other) => other.id);
  if (person.matches.length) withMatches++;
}
writeFileSync(file, JSON.stringify(directory, null, 2) + '\n');
console.log(`Scored ${done} pairs. ${withMatches} of ${people.length} people now have a ranking, written to ${file}.`);
