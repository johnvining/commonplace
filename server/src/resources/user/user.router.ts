import { Router } from 'express'
import {
  reqRegisterUser,
  reqAuthorizeUser,
  reqChangePassword,
  reqAuthenticate,
  reqCheckAuth,
  reqLogout,
  reqLogoutEverywhere,
  reqCreateApiToken,
  reqListApiTokens,
  reqRevokeApiToken,
} from './user.controllers'
import { authRateLimiter } from '../../utils/rateLimits.js'
import { asyncWrapper } from '../../utils/requests.js'
import { requireObjectIdParam } from '../../utils/validateObjectId.js'

const router = Router()

router.route('/').put(authRateLimiter, reqRegisterUser)
router.route('/changepass').put(authRateLimiter, reqChangePassword)
router.route('/auth').post(authRateLimiter, reqAuthorizeUser)
router.route('/me').get(reqAuthenticate, reqCheckAuth)
router.route('/logout').post(reqAuthenticate, reqLogout)
router.route('/logout-everywhere').post(reqAuthenticate, reqLogoutEverywhere)
router
  .route('/api-tokens')
  .post(reqAuthenticate, asyncWrapper(reqCreateApiToken, 201))
  .get(reqAuthenticate, asyncWrapper(reqListApiTokens, 200))
router
  .route('/api-tokens/:id')
  .delete(requireObjectIdParam('id'), reqAuthenticate, asyncWrapper(reqRevokeApiToken, 200))

export default router
