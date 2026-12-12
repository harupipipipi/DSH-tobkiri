import schema from '@deepseek-ai/schemastery';
import { z } from 'zod';

export const inject = ['sessionProjections'];

// Only explicit user pins live in settings. Automatic topics belong to the
// per-session projection; they never touch configuration or the event log.
export const Config = schema.object({
  pins: schema.dict(schema.string()).default({}).volatile(),
});

const icons = z.enum(['chat', 'code', 'document', 'research', 'design', 'math']);
const rules = [
  ['code', /コード|実装|バグ|デバッグ|プログラム|リファクタ|プルリク|\b(?:code|coding|bug(?:s|fix)?|debug(?:ging)?|refactor(?:ing)?|api|git|python|javascript|typescript|rust|sql|pull request)\b/u],
  ['document', /文書|文章|資料|記事|議事録|スライド|翻訳|原稿|\b(?:docs?|documents?|documentation|readme|report|slides?|writing|translation|translate|draft|essay)\b/u],
  ['research', /調査|検索|リサーチ|研究|比較|調べ|論文|\b(?:research|search|compare|comparison|investigate|survey|papers?|sources?)\b/u],
  ['design', /デザイン|イラスト|絵画|画像|配色|ロゴ|\b(?:design|illustration|logo|images?|layout|ui|ux|palette)\b/u],
  ['math', /数学|方程式|証明|積分|微分|三角関数|\b(?:maths?|algebra|calculus|geometry|equations?|proof)\b/u],
];

// First matching phrase wins; the rule order resolves equal offsets.
// This keeps "Research Python" distinct from "Python research".
export function classify(title) {
  if (typeof title !== 'string') return 'chat';
  const text = title.normalize('NFKC').toLowerCase();
  let result = 'chat', first = Infinity;
  for (const [id, pattern] of rules) {
    const offset = text.search(pattern);
    if (offset >= 0 && offset < first) {
      first = offset;
      result = id;
    }
  }
  return result;
}

export async function apply(ctx) {
  await ctx.sessionProjections.register({
    key: 'tobkiriTopicIcon',
    // Bump when either the ID vocabulary or classification changes.
    stateVersion: 1,
    stateSchema: icons,
    init: () => 'chat',
    apply: (id, event) => event.type === 'session/title' ? classify(event.data?.title) : id,
    wire: { summary: true, viewSchema: icons, view: id => id },
  });
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
}
