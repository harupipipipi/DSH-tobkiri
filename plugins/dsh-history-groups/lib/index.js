import schema from '@deepseek-ai/schemastery';

// Keep the last wire value intact even if incompatible: only the client
// codec can admit a layout, and only an explicit save may replace one.
export const Config = schema.object({ layout: schema.any().volatile() });

export function apply(ctx) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
}
