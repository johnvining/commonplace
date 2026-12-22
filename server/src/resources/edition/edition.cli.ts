// Server CLI for edition. No UI button exists for this by design.
//
//   node dist/resources/edition/edition.cli.js regenerate [--date YYYY-MM-DD]
//
// Regenerate rebuilds that date's edition (default today),
// bypassing the weekday/holiday gate. Handled state and thumbs
// feedback on matching stories are preserved. Run from the
// server directory with the same environment as the server
// (Mongo connection comes from utils/db + config).

import mongoose from 'mongoose'
import { connect } from '../../utils/db.js'
import {
  editionDateKey,
  parseEditionCliArgs,
} from './edition.pure.js'
import {
  editionTimeZone,
  getSettings,
  regenerateEdition,
} from './edition.service.js'

async function main() {
  const { date } = parseEditionCliArgs(process.argv.slice(2))
  await connect()
  const dateKey =
    date ??
    editionDateKey(new Date(), editionTimeZone(await getSettings()))
  try {
    const { edition, failures } = await regenerateEdition(dateKey)
    console.log(
      `edition ${dateKey} regenerated: ${edition?.storyCount ?? 0} stories` +
        (failures.length ? `, ${failures.length} feed failures` : '')
    )
  } finally {
    await mongoose.disconnect()
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
