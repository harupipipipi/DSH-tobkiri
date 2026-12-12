// Test-only Cordis fixture, installed separately into the disposable Web profile.
// No RPCs. The parent test can advance this fixed sequence, not supply payloads.
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
export const inject = ['agents', 'sessions', 'goals', 'agentTeams', 'tools'];
export function apply(ctx) {
  const dir = process.env.PLAN_FIXTURE_DIR;
  if (!dir || !basename(dir).startsWith('work-plan-web-') || process.env.DSH_HOME !== join(dir, '.dsh')) return;
  const id = 'synthetic-a';
  const steps = [
    agent => {
      const goal = ctx.goals.get(agent);
      if (goal.activation !== 'disarmed' || goal.revision !== 1) throw Error('Unexpected Goal');
      ctx.goals.edit(agent, goal, { objective: '合成ゴール改訂' });
    },
    async agent => {
      const todo = agent.ctx.tools.get('todo_write', agent);
      if (!todo) throw Error('Missing Todo definition');
      await todo.execute({ todos: [{ content: '合成チェック次版', status: 'in_progress' }] },
        { agent, signal: new AbortController().signal });
    },
    agent => ctx.agentTeams.updateTask(agent, { taskId: 'task-1', expectedRevision: 1, action: 'claim' }),
    agent => ctx.goals.pause(agent, ctx.goals.get(agent)),
    agent => ctx.agentTeams.setEnabled(agent, false),
  ];
  let i = 0, busy = false;
  ctx.effect(() => {
    const timer = setInterval(async () => {
      if (busy || i >= steps.length || !existsSync(join(dir, 'advance-' + i))) return;
      busy = true;
      try {
        const agent = ctx.agents.get(id);
        if (!agent || agent.status !== 'idle' || agent.session.header.cwd !== join(dir, 'work')) throw Error('Not fixture');
        await steps[i](agent);
        await ctx.sessions.flush(agent.session);
        writeFileSync(join(dir, 'result-' + i), 'ok');
      } catch (error) {
        writeFileSync(join(dir, 'result-' + i), error.name + ': ' + String(error.message).slice(0, 150));
      } finally { i++; busy = false; }
    }, 50);
    return () => clearInterval(timer);
  });
}
