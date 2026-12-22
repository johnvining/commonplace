import { Router } from 'express'
import {
  reqArchive,
  reqCreateFeed,
  reqDeleteFeed,
  reqDeleteHighlight,
  reqDismiss,
  reqEditionByDate,
  reqMarkEmailOpened,
  reqPaywallQueue,
  reqFillStory,
  reqMarkLooseEnds,
  reqExportOpml,
  reqFetchNow,
  reqGetSettings,
  reqFollowTopic,
  reqHighlight,
  reqIntake,
  reqImportOpml,
  reqListFeeds,
  reqFeedback,
  reqMarkRead,
  reqReadNow,
  reqReadLater,
  reqReassignSection,
  reqResetFeedback,
  reqStory,
  reqToday,
  reqUnfollowTopic,
  reqUndoReadLater,
  reqUpdateFeed,
  reqUpdateSettings,
} from './edition.controllers.js'
import { asyncWrapper } from '../../utils/requests.js'

const router = Router()

router.route('/today').get(asyncWrapper(reqToday, 200))
router.route('/archive').get(asyncWrapper(reqArchive, 200))
router.route('/settings')
  .get(asyncWrapper(reqGetSettings, 200))
  .put(asyncWrapper(reqUpdateSettings, 200))
// API-only manual fetch; no UI button by design.
router.route('/fetch').post(asyncWrapper(reqFetchNow, 200))
router.route('/intake').post(asyncWrapper(reqIntake, 200))
router.route('/topics/follow').post(asyncWrapper(reqFollowTopic, 200))
router.route('/topics/unfollow').post(asyncWrapper(reqUnfollowTopic, 200))

router.route('/feeds')
  .get(asyncWrapper(reqListFeeds, 200))
  .post(asyncWrapper(reqCreateFeed, 201))
router.route('/feeds/opml').post(asyncWrapper(reqImportOpml, 200))
router.route('/feeds.opml').get(asyncWrapper(reqExportOpml, 200))
router.route('/feeds/:id')
  .put(asyncWrapper(reqUpdateFeed, 200))
  .delete(asyncWrapper(reqDeleteFeed, 200))

router.route('/paywall-queue').get(asyncWrapper(reqPaywallQueue, 200))
router.route('/story/:id').get(asyncWrapper(reqStory, 200))
router.route('/story/:id/fill').post(asyncWrapper(reqFillStory, 200))
router.route('/story/:id/read').post(asyncWrapper(reqMarkRead, 200))
router.route('/story/:id/read-now').post(asyncWrapper(reqReadNow, 200))
router.route('/story/:id/dismiss').post(asyncWrapper(reqDismiss, 200))
router.route('/story/:id/email').post(asyncWrapper(reqMarkEmailOpened, 200))
router.route('/story/:id/loose-ends').post(asyncWrapper(reqMarkLooseEnds, 200))
router.route('/story/:id/read-later')
  .post(asyncWrapper(reqReadLater, 200))
  .delete(asyncWrapper(reqUndoReadLater, 200))
router.route('/story/:id/highlight').post(asyncWrapper(reqHighlight, 201))
router
  .route('/story/:id/highlight/:highlightId')
  .delete(asyncWrapper(reqDeleteHighlight, 200))
router.route('/story/:id/feedback').post(asyncWrapper(reqFeedback, 200))
router.route('/story/:id/section').post(asyncWrapper(reqReassignSection, 200))
router.route('/feedback/reset').post(asyncWrapper(reqResetFeedback, 200))

// Last: /:date would swallow the named routes above.
router.route('/:date').get(asyncWrapper(reqEditionByDate, 200))

export default router
