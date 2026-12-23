import { Router } from 'express'
import { reqImportPieces, reqListPieces, reqSavePiece } from './writing.controllers'
import { asyncWrapper } from '../../utils/requests.js'

const router = Router()
router.route('/').get(asyncWrapper(reqListPieces, 200))
router.route('/import').post(asyncWrapper(reqImportPieces, 200))
router.route('/:id').put(asyncWrapper(reqSavePiece, 200))
export default router
