import { Router } from 'express'
import {
  reqGetConfig,
  reqImportPieces,
  reqAppendToPiece,
  reqListPieces,
  reqListPieceSummaries,
  reqRelated,
  reqSaveConfig,
  reqSavePiece,
  reqUploadWritingImage,
  reqGetWritingImage,
} from './writing.controllers'
import { asyncWrapper } from '../../utils/requests.js'

const router = Router()
router.route('/').get(asyncWrapper(reqListPieces, 200))
router.route('/import').post(asyncWrapper(reqImportPieces, 200))
// Before /:id, or "config" would be read as a piece id.
router
  .route('/config')
  .get(asyncWrapper(reqGetConfig, 200))
  .put(asyncWrapper(reqSaveConfig, 200))
router.route('/image').post(reqUploadWritingImage)
router.route('/image/:filename').get(reqGetWritingImage)
router.route('/related').post(asyncWrapper(reqRelated, 200))
router.route('/summary').get(asyncWrapper(reqListPieceSummaries, 200))
router.route('/:id/append').post(asyncWrapper(reqAppendToPiece, 200))
router.route('/:id').put(asyncWrapper(reqSavePiece, 200))
export default router
