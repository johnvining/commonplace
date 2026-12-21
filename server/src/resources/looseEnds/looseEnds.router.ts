import { Router } from 'express'
import {
  reqSendToLooseEnds,
  reqUndoLooseEnds,
} from './looseEnds.controllers.js'
import { asyncWrapper } from '../../utils/requests.js'

const router = Router()

router.route('/').post(asyncWrapper(reqSendToLooseEnds, 201))
router.route('/:id').delete(asyncWrapper(reqUndoLooseEnds, 200))

export default router
