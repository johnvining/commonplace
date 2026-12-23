import { Router } from 'express'
import {
  reqGetConfig,
  reqImportPieces,
  reqListPieces,
  reqSaveConfig,
  reqSavePiece,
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
router.route('/:id').put(asyncWrapper(reqSavePiece, 200))
export default router
