// Deferred year filling follows the embedding-freshness shape:
// a model hook notices a brand-new (or freshly renamed) record
// with missing years and schedules the fill in the background, so
// no creation path — endpoint, importer, merge — has to remember.
// The fill itself lives in fillYears.ts and is dynamic-imported
// here, the way embeddingFreshness avoids its cycle.
import type { Schema } from 'mongoose'
import type { YearsRecordKind } from './fillYears.js'

export function scheduleYearsFillOnCreate(
  schema: Schema,
  kind: YearsRecordKind,
  yearFields: string[]
) {
  schema.pre('save', function () {
    const missing = yearFields.some((f) => this.get(f) == null)
    if (!this.isNew && this.isModified('name')) {
      // A new name is a new dating question: let it be asked again.
      this.set('yearsCheckedAt', undefined)
    }
    ;(this as any)._fillYearsAfterSave =
      (this.isNew || this.isModified('name')) && missing
  })
  schema.post('save', function (doc: any) {
    if (!doc?._fillYearsAfterSave) return
    import('./fillYears.js')
      .then((m) => m.scheduleYearsFill(kind, doc._id))
      .catch((e) => console.error('[years] could not schedule a fill', e))
  })
}
