import { describe, it, expect } from 'vitest'
import { visibleMaintenanceTasks } from '../Maintenance'

const task = (id: string, pending: boolean) => ({ id, pending })

describe('visibleMaintenanceTasks (#425)', () => {
  it('hides done tasks and keeps pending ones in order', () => {
    const tasks = [task('a', false), task('b', true), task('c', false), task('d', true)]
    expect(visibleMaintenanceTasks(tasks, {}).map((t) => t.id)).toEqual(['b', 'd'])
  })

  it('keeps a just-finished task visible while its job output is on screen', () => {
    const tasks = [task('a', false), task('b', true)]
    expect(visibleMaintenanceTasks(tasks, { a: { status: 'done' } }).map((t) => t.id))
      .toEqual(['a', 'b'])
  })

  it('is empty when everything is done or nothing has loaded', () => {
    expect(visibleMaintenanceTasks([task('a', false)], {})).toEqual([])
    expect(visibleMaintenanceTasks(null, {})).toEqual([])
  })
})
