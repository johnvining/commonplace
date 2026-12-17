import { Router } from 'express'
import {
  reqCreateArticle,
  reqCreateHighlight,
  reqCreateSaveToken,
  reqDeleteArticle,
  reqDeleteHighlight,
  reqDeleteSaveToken,
  reqGetArticle,
  reqGetArticleByWork,
  reqGetSaveToken,
  reqListArticles,
  reqRefetchArticle,
  reqUpdateArticle,
} from './article.controllers'
import {
  reqGetArticlePosition,
  reqPutArticlePosition,
} from './articlePosition.controllers.js'
import {
  reqGetArticleTts,
  reqGetArticleTtsAlignment,
  reqGetArticleTtsAudio,
  reqGetArticleTtsChunkAudio,
  reqPutArticleTtsPosition,
  reqStartArticleTts,
} from './articleTts.controllers.js'
import { asyncWrapper } from '../../utils/requests.js'

const router = Router()

router
  .route('/')
  .get(asyncWrapper(reqListArticles, 200))
  .post(asyncWrapper(reqCreateArticle, 201))

// Bookmarklet save-token management (authenticated, like the rest of
// this router). The public POST /save itself is mounted in server.ts,
// before auth — it must not be added here, or it would sit behind
// reqAuthenticate and the bookmarklet could never reach it.
router
  .route('/save-token')
  .get(asyncWrapper(reqGetSaveToken, 200))
  .post(asyncWrapper(reqCreateSaveToken, 201))
  .delete(asyncWrapper(reqDeleteSaveToken, 200))

// Before /:id, or "by-work" would be read as an article id.
router.route('/by-work/:workId').get(asyncWrapper(reqGetArticleByWork, 200))

router.route('/:id/refetch').post(asyncWrapper(reqRefetchArticle, 200))

// Listening (TTS): start/status, alignment, audio (Range), resume
// position. See articleTts.controllers.ts for the contract.
router
  .route('/:id/tts')
  .get(asyncWrapper(reqGetArticleTts, 200))
  .post(asyncWrapper(reqStartArticleTts, 202))
router.route('/:id/tts/alignment').get(asyncWrapper(reqGetArticleTtsAlignment, 200))
router.route('/:id/tts/audio').get(asyncWrapper(reqGetArticleTtsAudio, 200))
router
  .route('/:id/tts/chunks/:index/audio')
  .get(asyncWrapper(reqGetArticleTtsChunkAudio, 200))
router.route('/:id/tts/position').put(asyncWrapper(reqPutArticleTtsPosition, 200))
// Unified reading/listening position: one canonical spot, latest
// activity wins. See articlePosition.controllers.ts.
router
  .route('/:id/position')
  .get(asyncWrapper(reqGetArticlePosition, 200))
  .put(asyncWrapper(reqPutArticlePosition, 200))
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
