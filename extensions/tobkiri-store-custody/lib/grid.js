export const inject = ['tobkiriStoreCustody'];
export function apply(ctx) {
  ctx.effect(() => ctx.tobkiriStoreCustody.mount('grid', '0.1.0', 'receipt-view/v1'),
    'receipt-grid: register local preference consumer');
}
