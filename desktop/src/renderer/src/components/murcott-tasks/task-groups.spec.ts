import { expect, it } from 'vitest'
import { groupTasks } from './task-groups'
import { usableSeats } from './SeatSelect'
import type { TaskDetail, TaskLineState, TaskStage } from './task-contract'

const summary = (
  id: string,
  stage: TaskStage,
  needsMe = false
): TaskLineState['tasks'][number] => ({ id, title: id, stage, needsMe })

const state = (more: Partial<TaskLineState>): TaskLineState => ({
  available: true,
  project: { id: 'p', name: 'p', checks: { commands: ['node --test'], auto: true } },
  setup: [],
  recycle: { days: 7 },
  seats: [],
  tasks: [],
  queues: { decide: [], anomalies: [], review: [] },
  ...more
})

const readAt = (id: string, at: string): [string, TaskDetail] => [
  id,
  {
    task: { id, title: id, acceptance: null, stage: 'working', needsMe: false },
    composer: { to: [], modes: [], at: [] },
    cards: [
      {
        id: `${id}.rule`,
        type: 'rule',
        at,
        by: 'owner',
        rev: 1,
        text: 'x',
        current: true,
        replaces: null
      }
    ]
  }
]

it('puts every task in exactly one of the four groups', () => {
  const groups = groupTasks(
    state({
      tasks: [
        summary('decide', 'deciding', true),
        summary('stopped', 'working'),
        summary('faulty', 'todo'),
        summary('busy', 'working'),
        summary('returned', 'returned'),
        summary('todo', 'todo'),
        summary('done', 'accepted')
      ],
      queues: {
        decide: [{ task: 'stopped', ref: 'd1', kind: 'stopped', text: null }],
        anomalies: [
          { task: 'faulty', ref: 'd2', kind: 'delivery', text: null },
          { task: null, ref: null, kind: 'denied', text: null }
        ],
        review: []
      }
    }),
    new Map()
  )
  const ids = Object.fromEntries(
    Object.entries(groups).map(([group, rows]) => [group, rows.map((row) => row.task.id)])
  )
  expect(ids).toEqual({
    needsYou: ['decide', 'stopped', 'faulty'],
    working: ['busy'],
    resting: ['returned', 'todo'],
    accepted: ['done']
  })
})

it('puts the task that moved last first', () => {
  const groups = groupTasks(
    state({ tasks: [summary('old', 'working'), summary('new', 'working')] }),
    new Map([
      readAt('old', '2026-12-24T10:00:00+08:00'),
      readAt('new', '2026-12-24T11:00:00+08:00')
    ])
  )
  expect(groups.working.map((row) => row.task.id)).toEqual(['new', 'old'])
})

it('offers only the seats the host does not name as broken', () => {
  const seat = (id: string, name: string): TaskLineState['seats'][number] => ({
    id,
    name,
    vendor: id,
    state: 'idle'
  })
  const seats = [seat('claude', 'Claude Code'), seat('codex', 'Codex'), seat('grok', 'Grok')]
  const setup = [
    { code: 'seat_cli_missing', seat: 'Codex', path: '/bin/codex' },
    { code: 'seat_env_unknown', seat: 'Grok' }
  ]
  expect(usableSeats(state({ seats, setup })).map((entry) => entry.id)).toEqual(['claude', 'grok'])
})
