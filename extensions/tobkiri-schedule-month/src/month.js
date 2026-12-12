import { Temporal } from '@js-temporal/polyfill'
import { Cron, RRule, resolveLocalInstant } from '@deepseek-ai/dsh-util-time'

export const localInstant = (ms, zone) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone)
const midnight = (date, zone) => date.toZonedDateTime(zone).epochMilliseconds

// A gap has no round-trip. A fold needs the operator to choose an offset;
// save an absolute At instead of silently changing the second into the first.
export function choices(date, time, zone) {
  if (!time) return []
  const local = date.toPlainDateTime(time)
  const instants = new Map()
  for (const disambiguation of ['earlier', 'later']) {
    const z = local.toZonedDateTime(zone, { disambiguation })
    if (z.toPlainDateTime().equals(local)) {
      const at = new Date(z.epochMilliseconds).toISOString()
      instants.set(at, { at, offset: z.offset })
    }
  }
  return [...instants.values()]
}

// First rule occurrence on/after a viewer-day boundary. Jump directly over
// whole days, never iterate each missed tick of a minute-frequency schedule.
function successors(task, anchor) {
  switch (task.kind) {
    case 'at':
    case 'after':
      return () => Infinity
    case 'every': {
      const interval = task.everySeconds * 1000
      if (!Number.isSafeInteger(interval) || interval < 60000) throw Error('Invalid interval')
      return start => anchor + Math.ceil((start - anchor) / interval) * interval
    }
    case 'daily':
    case 'weekly':
      return start => {
        const date = localInstant(start, task.timeZone).toPlainDate()
        // Seven days to the next selected weekday; allow a second week
        // if that wall clock is absent on the first due date.
        for (let i = 0; i <= 14; i++) {
          const day = date.add({ days: i })
          if (task.kind === 'weekly' && !task.weekdays.includes(day.dayOfWeek)) continue
          const epoch = resolveLocalInstant(day.toPlainDateTime(task.time), task.timeZone)
          if (epoch !== undefined && epoch >= start) return epoch
        }
        throw Error('No matching local time')
      }
    case 'rrule':
    case 'cron': {
      const result = task.kind === 'cron' ? Cron.parse(task.expression, task.timeZone) : RRule.parse(task.rrule)
      if (result.kind !== 'accepted') throw Error('Unrecognised schedule rule')
      return start => {
        const next = result.rule.next(start - 1)
        return next === undefined ? Infinity : Date.parse(next)
      }
    }
    default: throw Error('Unknown schedule kind')
  }
}

// At most one row per task per viewer day. Only the first target is committed;
// subsequent projections are not delivery receipts or execution promises.
export function projectMonth(tasks, month, zone) {
  const firstDay = Temporal.PlainDate.from(month + '-01')
  const start = midnight(firstDay, zone)
  const end = midnight(firstDay.add({ months: 1 }), zone)
  const days = new Map()
  let partial = 0
  for (const task of tasks) {
    if (task.status !== 'active') continue
    try {
      const anchor = Date.parse(task.scheduledAt)
      const first = Math.max(anchor, Date.parse(task.deliveryFloorEndsAt ?? task.scheduledAt))
      if (!Number.isFinite(first)) throw Error('Invalid scheduledAt')
      let at = first
      let next
      while (at < end) {
        let boundary = start
        if (at >= start) {
          const local = localInstant(at, zone)
          const date = local.toPlainDate()
          const key = date.toString()
          if (!days.has(key)) days.set(key, [])
          const precision = local.millisecond ? 'millisecond' : local.second ? 'second' : 'minute'
          days.get(key).push({ task, at, clock: local.toPlainTime().toString({ smallestUnit: precision }),
            offset: local.offset, committed: at === first })
          boundary = midnight(date.add({ days: 1 }), zone)
        }
        if (boundary >= end) break
        next ??= successors(task, anchor)
        const candidate = next(boundary)
        if (!(candidate >= boundary && candidate > at)) throw Error('Non-advancing rule')
        at = candidate
      }
    } catch {
      // Keep any authoritative occurrence; never guess the missing dates.
      partial++
    }
  }
  for (const rows of days.values()) rows.sort((a, b) => a.at - b.at)
  return { days, partial }
}
