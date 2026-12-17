import { Router } from 'express'
import fileUpload from 'express-fileupload'
import {
  reqCreatePdfHighlight,
  reqDeletePdf,
  reqDeletePdfHighlight,
  reqUpdatePdfHighlight,
  reqGetPdf,
  reqGetPdfFile,
  reqGetPdfPosition,
  reqImportPdfHighlights,
  reqIndexPdfText,
  reqListAllPdfs,
  reqListPdfHighlights,
  reqListPdfsForWork,
  reqMatchWorkHighlights,
  reqUpdatePdf,
  reqUpdatePdfPosition,
  reqUploadPdf,
} from './pdf.controllers.js'
import { asyncWrapper } from '../../utils/requests.js'
import { PDF_MAX_BYTES } from '../../utils/pdfStorage.js'

const router = Router()

// PDFs run far past the global 20 MB image-upload limit, so this
// router carries its own upload middleware and server.ts skips the
// global one for /api/pdf. Temp files, never memory: a 200 MB book
// must not sit in RAM.
const pdfUpload = fileUpload({
  createParentPath: true,
  limits: { fileSize: PDF_MAX_BYTES },
  abortOnLimit: true,
  useTempFiles: true,
})

router
  .route('/')
  .get(asyncWrapper(reqListAllPdfs, 200))
  .post(pdfUpload, asyncWrapper(reqUploadPdf, 201))

// Before /:id, or "by-work" would be read as a pdf id.
router.route('/index-text').post(asyncWrapper(reqIndexPdfText, 200))
router.route('/by-work/:workId').get(asyncWrapper(reqListPdfsForWork, 200))
router
  .route('/by-work/:workId/match-highlights')
  .post(asyncWrapper(reqMatchWorkHighlights, 200))

router.route('/:id/file').get(asyncWrapper(reqGetPdfFile, 200))
router
  .route('/:id/position')
  .get(asyncWrapper(reqGetPdfPosition, 200))
  .put(asyncWrapper(reqUpdatePdfPosition, 200))
router.route('/:id/highlights').get(asyncWrapper(reqListPdfHighlights, 200))
router
  .route('/:id/import-highlights')
  .post(asyncWrapper(reqImportPdfHighlights, 200))
router.route('/:id/highlight').post(asyncWrapper(reqCreatePdfHighlight, 201))
router
  .route('/:id/highlight/:highlightId')
  .put(asyncWrapper(reqUpdatePdfHighlight, 200))
  .delete(asyncWrapper(reqDeletePdfHighlight, 200))

router
  .route('/:id')
  .get(asyncWrapper(reqGetPdf, 200))
  .put(asyncWrapper(reqUpdatePdf, 200))
  .delete(asyncWrapper(reqDeletePdf, 200))

export default router
