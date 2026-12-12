// Developer-only, offline. No plugin startup, dynamic solver or report-supplied input.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { TRANSPORT, homescreen, viewport } from '../../plugin/lib/index.js';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const nonempty = value => typeof value === 'string' && value.length > 0;
const revision = value => Number.isSafeInteger(value) && value > 0;
const taskFields = ['id', 'version', 'operation', 'evaluator', 'fixture', 'demoFixture', 'expected'];

// These are the pure seams also exercised in plugin/test/index.test.mjs. No
// generated HTML is rendered and no script inside that HTML is evaluated.
const operations = new Map([
  ['viewport', {
    evaluator: 'exact-markup@1',
    valid: (input, expected) => nonempty(input) && nonempty(expected),
    check: (input, expected) => viewport(input) === expected,
  }],
  ['transport', {
    evaluator: 'exact-structure@1',
    valid: (input, expected) => input === null && nonempty(expected?.kind) && nonempty(expected?.name)
      && typeof expected.value?.ownsHost === 'boolean' && Object.keys(expected.value).length === 1
      && Object.keys(expected).length === 3,
    check: (_, expected) => isDeepStrictEqual(TRANSPORT, expected),
  }],
  ['homescreen', {
    evaluator: 'each-link-once@1',
    valid: (input, expected) => nonempty(input) && Array.isArray(expected)
      && expected.length > 0 && expected.every(nonempty),
    check(input, expected) {
      const html = homescreen(input);
      return expected.every(tag => html.split(tag).length === 2);
    },
  }],
]);

function loadRecipe(profile) {
  if (!['desktop', 'missing-head-demo'].includes(profile)) throw new Error();
  const recipe = JSON.parse(source('./recipe.json'));
  const ids = new Set();
  // Bound the set so even a full report fits the replay input limit.
  if (!revision(recipe.version) || Object.keys(recipe).length !== 2 || !Array.isArray(recipe.cases)
      || !recipe.cases.length || recipe.cases.length > 64) throw new Error();
  for (const task of recipe.cases) {
    const { id, version, operation, fixture, expected } = task;
    const op = operations.get(operation);
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id) || ids.has(id)
        || Object.keys(task).some(key => !taskFields.includes(key))
        || !revision(version) || !op || op.evaluator !== task.evaluator || !op.valid(fixture, expected)
        || ('demoFixture' in task && !op.valid(task.demoFixture, expected))) throw new Error();
    ids.add(id);
  }
  const node = process.versions.node;
  const sha256 = digest([profile, recipe, node, source('./run.mjs'), source('../../plugin/lib/index.js')]);
  const cases = recipe.cases.map(task => ({
    ...task, inputField: profile === 'missing-head-demo' && 'demoFixture' in task ? 'demoFixture' : 'fixture',
  }));
  return { header: { profile, version: recipe.version, node, sha256 }, cases };
}

// Reconstruct the entire public shape from finite verdicts, not from raw
// outputs, exception messages, file paths, arbitrary metadata or input text.
function report({ header, cases }, selection, verdicts) {
  if (!['all', 'failed-only'].includes(selection)) throw new Error();
  const counts = { passed: 0, failed: 0, not_run: 0 };
  const failedCaseIds = [];
  const results = cases.map((task, index) => {
    const reason = verdicts[index];
    if (!['match', 'mismatch', 'operation-error', 'not-selected'].includes(reason)
        || (selection === 'all' && reason === 'not-selected')) throw new Error();
    const status = reason === 'not-selected' ? 'not_run' : reason === 'match' ? 'passed' : 'failed';
    counts[status]++;
    if (status === 'failed') failedCaseIds.push(task.id);
    return {
      id: task.id, taskVersion: task.version, operation: task.operation,
      evaluator: task.evaluator,
      evidenceRef: 'scripts/local-eval/recipe.json#/cases/' + index,
      inputField: task.inputField,
      status, reason,
    };
  });
  const body = {
    schema: 'dsh-local-eval/1', scope: 'offline-synthetic', device: false, liveApi: false,
    recipe: header, selection, counts, failedCaseIds, results,
  };
  return { ...body, reportSha256: digest(body) };
}

async function priorReport() {
  if (process.stdin.isTTY) throw new Error();
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    text += chunk;
    if (text.length > 65536) throw new Error();
  }
  return JSON.parse(text);
}

async function main(args) {
  if (args.length > 1 || (args.length && !['--demo', '--failed-only'].includes(args[0]))) {
    console.error('Usage: node scripts/local-eval/run.mjs [--demo | --failed-only < report.json]');
    return 2;
  }
  const replay = args[0] === '--failed-only';
  const previous = replay ? await priorReport() : null;
  const profile = replay ? previous.recipe.profile : args[0] === '--demo' ? 'missing-head-demo' : 'desktop';
  const recipe = loadRecipe(profile);
  let selected;
  if (replay) {
    // Check the versions, digest, IDs, order, counts and verdicts *before*
    // invoking any case. A zero-length selection never means "run everything".
    const saved = report(recipe, previous.selection, previous.results.map(row => row.reason));
    if (!isDeepStrictEqual(previous, saved)) throw new Error();
    selected = new Set(saved.failedCaseIds);
  }
  const verdicts = recipe.cases.map(task => {
    if (selected && !selected.has(task.id)) return 'not-selected';
    try {
      return operations.get(task.operation).check(task[task.inputField], task.expected) ? 'match' : 'mismatch';
    } catch {
      return 'operation-error';
    }
  });
  const result = report(recipe, replay ? 'failed-only' : 'all', verdicts);
  console.log(JSON.stringify(result, null, 2));
  return result.counts.failed ? 1 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch {
  console.error('Invalid local recipe or replay report. Use the original version or run the full suite again.');
  process.exitCode = 2;
}
