
import { Router } from 'express'
import { z } from 'zod'

import { authenticateToken, authorizeRoles } from '../middleware/authMiddleware.js'

import {
  submitKycController,
  getKycStatusController,
  getPendingKycController,
  reviewKycController
} from '../controllers/kycController.js'

const router = Router()

const submitKycSchema = z.object({
  fullName: z.string().trim().min(2).max(150),
  dateOfBirth: z.string().date().optional().nullable(),
  country: z.string().trim().min(2).max(100),
  documentType: z.string().trim().min(2).max(50),
  documentNumber: z.string().trim().max(100).optional(),
  documentFrontUrl: z.string().url().max(2000).optional(),
  documentBackUrl: z.string().url().max(2000).optional(),
  selfieUrl: z.string().url().max(2000).optional()
})

const reviewKycSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  rejectionReason: z.string().trim().max(1000).optional()
}).refine(
  (data) => {
    if (data.decision === 'REJECTED') {
      return Boolean(data.rejectionReason)
    }

    return true
  },
  {
    message: 'A rejection reason is required when rejecting KYC',
    path: ['rejectionReason']
  }
)

function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body)

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: result.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message
        }))
      }).strict()
    }

    req.body = result.data
    next()
  }
}

// All KYC routes require a valid access token.
router.use(authenticateToken)

// User routes
router.post(
  '/submit',
  validateBody(submitKycSchema),
  submitKycController
)

router.get(
  '/status',
  getKycStatusController
)

// Admin routes
router.get(
  '/admin/pending',
  authorizeRoles('SUPER_ADMIN'),
  getPendingKycController
)

router.patch(
  '/admin/:id/review',
  authorizeRoles('SUPER_ADMIN'),
  validateBody(reviewKycSchema),
  reviewKycController
)

export default router
