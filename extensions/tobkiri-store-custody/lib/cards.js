export const inject = ['tobkiriStoreCustody'];
export function apply(ctx) {
  ctx.effect(() => ctx.tobkiriStoreCustody.mount('cards', '0.1.0', 'receipt-view/v1'),
    'receipt-cards: register local preference consumer');
}
