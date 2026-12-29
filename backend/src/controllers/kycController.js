
import {
  submitKyc,
  getUserKycStatus,
  getPendingKycRecords,
  reviewKycRecord
} from '../services/kycService.js'

export async function submitKycController(req, res, next) {
  try {
    const result = await submitKyc(req.user.id, req.body)

    return res.status(201).json({
      success: true,
      message: 'KYC submitted successfully. It is now under review.',
      data: result
    })
  } catch (error) {
    next(error)
  }
}

export async function getKycStatusController(req, res, next) {
  try {
    const result = await getUserKycStatus(req.user.id)

    return res.status(200).json({
      success: true,
      data: result
    })
  } catch (error) {
    next(error)
  }
}

export async function getPendingKycController(req, res, next) {
  try {
    const records = await getPendingKycRecords()

    return res.status(200).json({
      success: true,
      count: records.length,
      data: records
    })
  } catch (error) {
    next(error)
  }
}

export async function reviewKycController(req, res, next) {
  try {
    const { decision, rejectionReason } = req.body

    const result = await reviewKycRecord(
      req.params.id,
      req.user.id,
      decision,
      rejectionReason
    )

    return res.status(200).json({
      success: true,
      message: `KYC ${decision.toLowerCase()} successfully`,
      data: result
    })
  } catch (error) {
    next(error)
  }
}
