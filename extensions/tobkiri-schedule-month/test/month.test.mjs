import test from 'node:test'
import assert from 'node:assert/strict'
import { Temporal } from '@js-temporal/polyfill'
import { projectMonth, choices } from '../src/month.js'

const active = { id: 'a', title: 'Test', kind: 'at', scheduledAt: '2028-01-31T15:00:00.000Z', status: 'active' }
const date = iso => Temporal.PlainDate.from(iso)
const ny = 'America/New_York'
const tokyo = 'Asia/Tokyo'

test('half-open local month, leap day, statuses and Host admission floor', () => {
  const tasks = [active, { ...active, id: 'old', scheduledAt: '2028-01-31T14:59:59.999Z' },
    { ...active, id: 'moved', scheduledAt: '2028-01-01T00:00:00.000Z', deliveryFloorEndsAt: '2028-02-29T14:59:59.000Z' },
    { ...active, id: 'next', scheduledAt: '2028-02-29T15:00:00.000Z' },
    { ...active, id: 'p', status: 'paused' }, { ...active, id: 'e', status: 'ended' }]
  const { days, partial } = projectMonth(tasks, '2028-02', tokyo)
  assert.equal(partial, 0)
  assert.deepEqual([...days.keys()], ['2028-02-01', '2028-02-29'])
  assert.equal(days.get('2028-02-01')[0].clock, '00:00')
  assert.equal(days.get('2028-02-29')[0].task.id, 'moved')
  assert.equal(projectMonth([active], '2028-01', ny).days.get('2028-01-31')[0].clock, '10:00')
})

test('manual time resolution: gap, fold, ordinary and non-hour transition', () => {
  assert.deepEqual(choices(date('2028-03-12'), '02:30', ny), [])
  assert.deepEqual(choices(date('2028-11-05'), '01:30', ny), [
    { at: '2028-11-05T05:30:00.000Z', offset: '-04:00' },
    { at: '2028-11-05T06:30:00.000Z', offset: '-05:00' },
  ])
  assert.deepEqual(choices(date('2028-03-01'), '00:15', tokyo), [{ at: '2028-02-29T15:15:00.000Z', offset: '+09:00' }])
  assert.deepEqual(choices(date('2028-10-01'), '02:15', 'Australia/Lord_Howe'), [])
})

test('daily gap skipped, weekly earlier fold, use rule zone before viewer zone', () => {
  const daily = { ...active, kind: 'daily', time: '02:30:00.000', timeZone: ny }
  const march = projectMonth([daily], '2028-03', ny).days
  assert.equal(march.size, 30)
  assert.ok(!march.has('2028-03-12'))
  assert.equal(march.get('2028-03-13')[0].offset, '-04:00')
  const weekly = { ...daily, kind: 'weekly', weekdays: [7], time: '01:30:00.000' }
  const nov = projectMonth([weekly], '2028-11', tokyo).days
  assert.equal(nov.size, 4)
  assert.equal(nov.get('2028-11-05')[0].clock, '14:30')
  assert.equal(nov.get('2028-11-12')[0].clock, '15:30')
})

test('official RRULE uses last day in short months, respects exhaustion; Cron skips gap', () => {
  const task = { ...active, kind: 'rrule', scheduledAt: '2028-01-31T03:00:00.000Z',
    rrule: 'DTSTART;TZID=Asia/Tokyo:20280131T120000\nRRULE:FREQ=MONTHLY;BYMONTHDAY=31,-1;BYSETPOS=1;COUNT=2' }
  const leap = projectMonth([task], '2028-02', tokyo)
  assert.equal(leap.partial, 0)
  assert.equal(leap.days.get('2028-02-29')[0].clock, '12:00')
  assert.equal(projectMonth([task], '2028-03', tokyo).days.size, 0)
  const cron = { ...active, kind: 'cron', expression: '30 2 * * *', timeZone: ny }
  const march = projectMonth([cron], '2028-03', ny)
  assert.equal(march.partial, 0)
  assert.equal(march.days.size, 30)
  assert.ok(!march.days.has('2028-03-12'))
})

test('bounded dense rule, committed next preserved, new snapshot reflects edits', () => {
  const dense = { ...active, kind: 'every', everySeconds: 60, scheduledAt: '2008-01-01T00:00:00.000Z' }
  const month = projectMonth([dense], '2030-04', ny)
  assert.equal(month.days.size, 30)
  assert.ok([...month.days.values()].every(items => items.length === 1 && items[0].clock === '00:00'))
  const broken = projectMonth([{ ...active, kind: 'rrule', rrule: 'unsupported' }], '2028-02', tokyo)
  assert.equal(broken.partial, 1)
  assert.ok(broken.days.get('2028-02-01')[0].committed)
  assert.equal(projectMonth([{ ...active, scheduledAt: '2028-03-14T00:00:00.000Z' }], '2028-02', tokyo).days.size, 0)
})
