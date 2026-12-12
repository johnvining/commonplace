import { Router } from 'express'
import {
  reqAddPageToScan,
  reqApproveAllScanDrafts,
  reqApproveScanDraft,
  reqCreateScanBatch,
  reqDeleteScan,
  reqDiscardScanDraft,
  reqExtractScan,
  reqGetScan,
  reqGetScanPageImage,
  reqListScansForWork,
  reqMergeScanDraft,
  reqRescanScanPage,
  reqSplitScanDraft,
  reqUpdateScanDraft,
} from './scan.controllers'
import { asyncWrapper } from '../../utils/requests.js'
import { requireObjectIdParam } from '../../utils/validateObjectId.js'

const router = Router()

router.route('/').post(asyncWrapper(reqCreateScanBatch, 201))
router
  .route('/work/:workId')
  .get(requireObjectIdParam('workId'), asyncWrapper(reqListScansForWork, 200))

router
  .route('/drafts/:draftId')
  .put(requireObjectIdParam('draftId'), asyncWrapper(reqUpdateScanDraft, 200))
  .delete(requireObjectIdParam('draftId'), asyncWrapper(reqDiscardScanDraft, 200))
router
  .route('/drafts/:draftId/split')
  .post(requireObjectIdParam('draftId'), asyncWrapper(reqSplitScanDraft, 200))
router
  .route('/drafts/:draftId/merge-next')
  .post(requireObjectIdParam('draftId'), asyncWrapper(reqMergeScanDraft, 200))
router
  .route('/drafts/:draftId/approve')
  .post(requireObjectIdParam('draftId'), asyncWrapper(reqApproveScanDraft, 201))

// Page image endpoints concatenate stored paths under imageStorePath;
// require ObjectIds like the note image routes do.
router
  .route('/:id/pages')
  .put(requireObjectIdParam('id'), reqAddPageToScan)
router
  .route('/:id/pages/:pageId/image')
  .get(requireObjectIdParam('id', 'pageId'), reqGetScanPageImage)
router
  .route('/:id/pages/:pageId/rescan')
  .post(requireObjectIdParam('id', 'pageId'), asyncWrapper(reqRescanScanPage, 200))

router
  .route('/:id/extract')
  .post(requireObjectIdParam('id'), asyncWrapper(reqExtractScan, 200))
router
  .route('/:id/approve-all')
  .post(requireObjectIdParam('id'), asyncWrapper(reqApproveAllScanDrafts, 200))

router
  .route('/:id')
  .get(requireObjectIdParam('id'), asyncWrapper(reqGetScan, 200))
  .delete(requireObjectIdParam('id'), asyncWrapper(reqDeleteScan, 200))

export default router
