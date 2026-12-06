import express from 'express'
import { getStats, getRecentItems, getTimeline } from './stats.controllers'

const router = express.Router()

router.get('/', getStats)
router.get('/timeline', getTimeline)
router.get('/recent/:type', getRecentItems)

export default router
