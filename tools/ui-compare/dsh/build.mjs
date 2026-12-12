// Only these checked-in sources enter DSH's client loader. User choices are data.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const css = read('../compare.css') + '\n' + read('tab.css');
const script = read('../scene.js') + '\n' + read('tab.js');
const inputs = [read('build.mjs'), css, script];
const revision = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
process.stdout.write(`(() => {
'use strict';
const revision = '${revision}';
const css = ${JSON.stringify(css)};
${script}
})();
`);
