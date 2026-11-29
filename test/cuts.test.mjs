import test from 'node:test';
import assert from 'node:assert/strict';
import { cutProblems } from '../scripts/cuts.mjs';
import { introWithout } from '../public-view.js';

const maya = (cuts, extra = {}) => ({ id: '1', name: 'Maya', age: 17, location: 'Toronto', intro: "Hey, I'm Maya, 17, from Toronto. I build things.", cuts, ...extra });
const problems = (student, isDemo = false) => cutProblems(student, 'Maya', isDemo);

test('labels have to point at words that are in the intro exactly once', () => {
  assert.deepEqual(problems(maya({ age: [[', 17', '']], location: [[', from Toronto', '']], both: [[', 17, from Toronto', '']] })), []);
  assert.match(problems(maya({ age: [[', 71', '']], location: [] }))[0], /not in the intro/);
  assert.match(problems(maya({ age: [[',', '']], location: [] }))[0], /more than once/);
  assert.match(problems(maya({ age: [', 17'], location: [] }))[0], /pairs/);
  assert.match(problems(maya({ age: [[', 17', '']], location: [], name: [['Maya', '']] }))[0], /not a kind/);
  assert.match(problems(maya('age'))[0], /must be an object/);
});

test('age and location labels may overlap only where a combined label covers them', () => {
  // ", 17," and ", from Toronto" share a comma.
  const overlapping = { age: [[' 17,', '']], location: [[', from Toronto', '']] };
  assert.match(problems(maya(overlapping))[0], /overlap/);
  assert.deepEqual(problems(maya({ ...overlapping, both: [[', 17, from Toronto', '']] })), []);
  // A combined label that does not reach both pieces does not count.
  assert.match(problems(maya({ ...overlapping, both: [['17, from', '']] }))[0], /overlap/);
  // Two pieces of the same kind must not overlap each other.
  assert.match(problems(maya({ age: [[', 17', ''], ['17, from', 'from']], location: [] }))[0], /overlap/);
});

test('a real entry with an age or location must be labelled; demo entries need not be', () => {
  const unlabelled = maya(undefined);
  assert.equal(problems(unlabelled).length, 2);
  assert.match(problems(unlabelled).join(' '), /has an age.*has a location/);
  assert.deepEqual(problems(unlabelled, true), []);
  // An empty list says "no words state it", and that is enough.
  assert.deepEqual(problems(maya({ age: [], location: [] })), []);
  // Nothing to hide, nothing to label.
  assert.deepEqual(problems({ id: '2', name: 'Lukas', intro: 'I like maps.' }), []);
});

test('taking words out leaves no doubled space or emptied line, and touches nothing else', () => {
  const read = (intro, cuts, kinds) => introWithout({ intro, cuts }, kinds);
  // In the middle of a sentence.
  assert.equal(read('I am 17 and I  build things.', { age: [['17 and ', '']] }, ['age']), 'I am I  build things.');
  // A whole sentence inside a paragraph.
  assert.equal(read('First. I live in Toronto. Last.', { location: [['I live in Toronto.', '']] }, ['location']), 'First. Last.');
  // A whole line between two others, and a whole paragraph.
  assert.equal(read('One\nI live in Toronto.\nThree', { location: [['I live in Toronto.', '']] }, ['location']), 'One\nThree');
  assert.equal(read('One\n\nI live in Toronto.\n\nThree', { location: [['I live in Toronto.', '']] }, ['location']), 'One\n\nThree');
  // At the end of a line, and at the very start.
  assert.equal(read('I am Maya, from Toronto\nNext', { location: [[', from Toronto', '']] }, ['location']), 'I am Maya\nNext');
  assert.equal(read('17. Building things.\n  - indented stays', { age: [['17.', '']] }, ['age']), 'Building things.\n  - indented stays');
  // With both hidden the combined wording goes first, and the other pieces still apply elsewhere.
  const cuts = { age: [[' 17,', ''], [' at 16', '']], location: [[', from Toronto', '']], both: [[', 17, from Toronto', '']] };
  const intro = 'I am Maya, 17, from Toronto. I started at 16.';
  assert.equal(read(intro, cuts, ['age']), 'I am Maya, from Toronto. I started.');
  assert.equal(read(intro, cuts, ['location']), 'I am Maya, 17. I started at 16.');
  assert.equal(read(intro, cuts, ['age', 'location']), 'I am Maya. I started.');
  assert.equal(read(intro, cuts, []), intro);
  // A replacement that looks like a pattern is put in as written.
  assert.equal(read('I am 17 now.', { age: [['17', '$&$1']] }, ['age']), 'I am $&$1 now.');
});
