// Use a local, pinned DSH checkout. No package download or live profile.
import { strictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
function source(file, blob) {
  if (!process.env.DSH_SOURCE) throw Error('Set DSH_SOURCE to the local bb6cdc38 deepseek-harness checkout');
  const body = readFileSync(join(process.env.DSH_SOURCE, 'packages/client', file));
  strictEqual(createHash('sha1').update('blob ' + body.length + '\0').update(body).digest('hex'), blob, file);
  return body.toString();
}

const core = source('ui-slots/src/client/index.ts', '74ad0c31dfddf82cd81f52050feccb4bb939c3d5');
const machine = source('ui-conversation/src/client/input/machine.ts', '8545f964e5f005807f4058424d8bd415048fbffc');
const rootErrors = source('ui-renderer/src/client/root-errors.ts', 'd1b9f6f03320c2e5554fdcf33f1af241c3b7effc');
const slots = source('ui-renderer/src/client/scoped-slots.tsx', '84685a8230ac6bfd51465ddea77fbf78b49b5fce');
const facade = source('ui-conversation/src/client/input/facade.ts', '6d1af8da779e94c191fd246ba981adb8f9943fd1');

// Project the real error boundary, translating its single JSX expression;
// use the real initialization/CAS policy against the synthetic editor.
const boundary = slots.slice(slots.indexOf('class SlotErrorBoundary extends Component'),
  slots.indexOf('/** Contain one Factory occurrence')).replace(
  '<Anchor data-plugin="" data-slot-error={this.props.slotKey} />',
  'React.createElement(Anchor, {"data-plugin":"","data-slot-error":this.props.slotKey})');
const policy = facade.slice(facade.indexOf('function frozen('), facade.indexOf('/** Whether two projections')) +
  'class Policy {\n' + facade.slice(facade.indexOf('  requestDraftInitialization(options:'),
    facade.indexOf('/** Whether the Session lets features')) + '}';
const projection = [core, machine, rootErrors, boundary, policy].map(code =>
  stripTypeScriptTypes(code, { mode: 'transform' }).replace(/^export \* from .*$/gm, '').replace(/^export /gm, '')
).join('\n');

const react = [
  ['scheduler', 'scheduler'], ['react', 'react'], ['react-dom', 'react-dom'],
  ['react-dom/client', 'react-dom-client'],
].map(([id, file]) => {
  const dir = dirname(require.resolve(id.split('/')[0] + '/package.json'));
  const src = readFileSync(join(dir, 'cjs', file + '.production.js'), 'utf8');
  return 'libs["' + id + '"] = {}; (function(exports,require){\n' + src +
    '\n})(libs["' + id + '"], id => libs[id]);';
}).join('\n');

export const runtime = 'const libs={};\n' + react +
  '\nconst React = libs.react, Component = React.Component; class SlotAssemblyError {} class HocContentError {}\n' +
  projection;
