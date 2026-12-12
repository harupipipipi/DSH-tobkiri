export const inject = ['profileContext', 'appReady', 'appExit']

export function apply(ctx) {
  if (ctx.profileContext.name !== 'web') throw Error('Expected Web profile')
  ctx.effect(() => ctx.appReady.onReady(() => {
    console.log('Web fixture ready')
    ctx.appExit(0)
  }))
}
