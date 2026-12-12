import { authorize, createHome } from './lib/profile.mjs';
import { runProfile } from './lib/run.mjs';

const args = process.argv.slice(2);
try {
  if (args.length === 1 && args[0] === 'new-home') {
    createHome();
    console.log('専用ホームを新規作成しました。');
  } else if (args.length === 3 && args[0] === 'authorize') {
    authorize(args[1], args[2]);
    console.log('専用プロファイルと空の参照先を新規作成しました。');
  } else if (args.length === 3 && args[0] === 'check') {
    const { configured } = await runProfile(args[1], args[2]);
    console.log(JSON.stringify({ configured }));
  } else {
    console.error('new-home | authorize <alias> <model|search> | check <alias> <model|search>');
    process.exitCode = 2;
  }
} catch {
  console.error('専用プロファイルを利用できません。');
  process.exitCode = 1;
}
