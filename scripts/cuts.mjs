// Checks the labels that let a member hide their age or location in the text of their intro.
// "cuts" labels the words of an intro that state the person's age or location, so they can hide
// them: { age: [[words, replacement], ...], location: [...], both: [...] }. Each piece of words
// must be in the intro exactly once. "both" is optional: wording used first when age and location
// are hidden together, for where the two separate pieces overlap or would not read right side by side.
export function cutProblems(student, who, isDemo) {
  const problems = [];
  const intro = typeof student.intro === 'string' ? student.intro : '';
  const cuts = student.cuts;
  const spans = {};
  if (cuts != null && (typeof cuts !== 'object' || Array.isArray(cuts))) {
    problems.push(`${who}: "cuts" must be an object with "age", "location" and optionally "both"`);
  } else if (cuts) {
    for (const kind of Object.keys(cuts)) {
      if (!['age', 'location', 'both'].includes(kind)) {
        problems.push(`${who}: "cuts.${kind}" is not a kind that can be hidden`);
        continue;
      }
      const list = cuts[kind];
      if (!Array.isArray(list) || list.some((pair) => !Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !pair[0] || typeof pair[1] !== 'string')) {
        problems.push(`${who}: "cuts.${kind}" must be a list of [words, replacement] pairs`);
        continue;
      }
      spans[kind] = [];
      for (const [words] of list) {
        const at = intro.indexOf(words);
        if (at === -1) problems.push(`${who}: "cuts.${kind}" names words that are not in the intro: ${JSON.stringify(words)}`);
        else if (intro.indexOf(words, at + 1) !== -1) problems.push(`${who}: "cuts.${kind}" words appear more than once in the intro, so label a longer piece: ${JSON.stringify(words)}`);
        else spans[kind].push([at, at + words.length]);
      }
    }
    const clash = (a, b) => a.some(([from, to], i) => b.some(([otherFrom, otherTo], j) => (a !== b || i < j) && from < otherTo && otherFrom < to));
    for (const kind of Object.keys(spans)) {
      if (clash(spans[kind], spans[kind])) problems.push(`${who}: two pieces in "cuts.${kind}" overlap`);
    }
    // Where an age piece and a location piece overlap, a "both" piece has to cover the two of them.
    for (const [ageFrom, ageTo] of spans.age || []) {
      for (const [placeFrom, placeTo] of spans.location || []) {
        if (!(ageFrom < placeTo && placeFrom < ageTo)) continue;
        const covered = (spans.both || []).some(([from, to]) => from <= Math.min(ageFrom, placeFrom) && to >= Math.max(ageTo, placeTo));
        if (!covered) problems.push(`${who}: "cuts.age" and "cuts.location" overlap, so add a "cuts.both" piece that covers both with the wording for hiding the two together`);
      }
    }
  }
  // Real entries are labelled before they go in: anyone with an age or a location under their
  // name must have the words that state it marked (or an empty list, if no words do).
  if (!isDemo) {
    for (const kind of ['age', 'location']) {
      const has = kind === 'age' ? student.age != null : Boolean(student.location);
      if (has && !(cuts && Array.isArray(cuts[kind]))) {
        problems.push(`${who}: has ${kind === 'age' ? 'an age' : 'a location'} but no "cuts.${kind}" saying which words of the intro state it (use [] if none do)`);
      }
    }
  }
  return problems;
}
