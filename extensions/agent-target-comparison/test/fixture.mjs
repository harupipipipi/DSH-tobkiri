// Only in an isolated DSH Web fixture. Count registration, catalog activity,
// candidate activation and any attempted model/workflow-like invocation.
import { appendFileSync } from 'node:fs';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { scopeOf } from '@deepseek-ai/dsh-scope';

export const inject = ['llm'];
export function apply(ctx) {
  const file = process.env.COMPARISON_TRACE;
  if (!file || !process.env.BLOCKED_LOG) throw Error('Isolated fixture required');
  const count = k => appendFileSync(file, k + '\n');
  if (scopeOf(ctx)) {
    count('candidate-apply');
    return;
  }
  count('provider-apply');
  ctx.on('agent/created', () => { count('agent-created'); });
  ctx.on('agent/status', ({ status }) => { if (status === 'running') count('agent-running'); });
  class Catalog extends LlmAdapter {
    async listModels(provider) {
      count('list');
      return Promise.all(['standard', 'chat'].map(id => this.resolveModel(provider, id)));
    }
    async resolveModel(provider, id) {
      count('resolve');
      return { provider, id, name: 'Synthetic ' + id, context: { contextWindow: 8192 } };
    }
    async *stream() {
      count('stream');
      throw Error('No inference in this test');
    }
  }
  ctx.llm.registerAdapter(['fixture-34'], new Catalog());
}
