import { Router } from 'express'
import {
  reqCreateArticle,
  reqCreateHighlight,
  reqDeleteArticle,
  reqDeleteHighlight,
  reqGetArticle,
  reqListArticles,
  reqRefetchArticle,
  reqUpdateArticle,
} from './article.controllers'
import { asyncWrapper } from '../../utils/requests.js'

const router = Router()

router
  .route('/')
  .get(asyncWrapper(reqListArticles, 200))
  .post(asyncWrapper(reqCreateArticle, 201))

router.route('/:id/refetch').post(asyncWrapper(reqRefetchArticle, 200))
router.route('/:id/highlight').post(asyncWrapper(reqCreateHighlight, 201))
router
  .route('/:id/highlight/:highlightId')
  .delete(asyncWrapper(reqDeleteHighlight, 200))

router
  .route('/:id')
  .get(asyncWrapper(reqGetArticle, 200))
  .put(asyncWrapper(reqUpdateArticle, 200))
  .delete(asyncWrapper(reqDeleteArticle, 200))

export default router
