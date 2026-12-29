
import pool from '../config/db.js'

class KycError extends Error {
  constructor(message, statusCode = 400) {
    super(message)
    this.statusCode = statusCode
  }
}

export async function submitKyc(userId, data) {
  const client = await pool.connect()

  try {
    await client.query('BEGIN')

    // Lock the user's row to avoid simultaneous duplicate submissions.
    const userResult = await client.query(
      `
      SELECT "id", "kycStatus"
      FROM "User"
      WHERE "id" = $1
      FOR UPDATE
      `,
      [userId]
    )

    if (userResult.rows.length === 0) {
      throw new KycError('User not found', 404)
    }

    const currentStatus = userResult.rows[0].kycStatus

    if (currentStatus === 'APPROVED') {
      throw new KycError('Your KYC is already approved', 409)
    }

    if (currentStatus === 'PENDING') {
      throw new KycError('Your KYC is already under review', 409)
    }

    const pendingRecord = await client.query(
      `
      SELECT "id"
      FROM "KycRecord"
      WHERE "userId" = $1
        AND "status" = 'PENDING'
      FOR UPDATE
      LIMIT 1
      `,
      [userId]
    )

    if (pendingRecord.rows.length > 0) {
      throw new KycError('Your KYC is already under review', 409)
    }

    const kycResult = await client.query(
      `
      INSERT INTO "KycRecord" (
        "id",
        "userId",
        "fullName",
        "dateOfBirth",
        "country",
        "documentType",
        "documentNumber",
        "documentFrontUrl",
        "documentBackUrl",
        "selfieUrl",
        "status",
        "createdAt",
        "updatedAt"
      )
      VALUES (
        gen_random_uuid(),
        $1, $2, $3, $4, $5, $6, $7, $8, $9,
        'PENDING',
        NOW(),
        NOW()
      )
      RETURNING
        "id",
        "userId",
        "fullName",
        "dateOfBirth",
        "country",
        "documentType",
        "status",
        "createdAt"
      `,
      [
        userId,
        data.fullName,
        data.dateOfBirth || null,
        data.country,
        data.documentType,
        data.documentNumber || null,
        data.documentFrontUrl || null,
        data.documentBackUrl || null,
        data.selfieUrl || null
      ]
    )

    await client.query(
      `
      UPDATE "User"
      SET "kycStatus" = 'PENDING',
          "updatedAt" = NOW()
      WHERE "id" = $1
      `,
      [userId]
    )

    await client.query('COMMIT')

    return kycResult.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function getUserKycStatus(userId) {
  const result = await pool.query(
    `
    SELECT
      "kycStatus"
    FROM "User"
    WHERE "id" = $1
    `,
    [userId]
  )

  if (result.rows.length === 0) {
    throw new KycError('User not found', 404)
  }

  const recordResult = await pool.query(
    `
    SELECT
      "id",
      "fullName",
      "country",
      "documentType",
      "status",
      "reviewedAt",
      "rejectionReason",
      "createdAt",
      "updatedAt"
    FROM "KycRecord"
    WHERE "userId" = $1
    ORDER BY "createdAt" DESC
    LIMIT 1
    `,
    [userId]
  )

  return {
    kycStatus: result.rows[0].kycStatus,
    latestRecord: recordResult.rows[0] || null
  }
}

export async function getPendingKycRecords() {
  const result = await pool.query(
    `
    SELECT
      "id",
      "userId",
      "fullName",
      "dateOfBirth",
      "country",
      "documentType",
      "documentNumber",
      "documentFrontUrl",
      "documentBackUrl",
      "selfieUrl",
      "status",
      "createdAt"
    FROM "KycRecord"
    WHERE "status" = 'PENDING'
    ORDER BY "createdAt" ASC
    `
  )

  return result.rows
}

export async function reviewKycRecord(
  recordId,
  adminUserId,
  decision,
  rejectionReason
) {
  const client = await pool.connect()

  try {
    await client.query('BEGIN')

    const recordResult = await client.query(
      `
      SELECT "id", "userId", "status"
      FROM "KycRecord"
      WHERE "id" = $1
      FOR UPDATE
      `,
      [recordId]
    )

    if (recordResult.rows.length === 0) {
      throw new KycError('KYC record not found', 404)
    }

    const record = recordResult.rows[0]

    if (record.status !== 'PENDING') {
      throw new KycError('This KYC record has already been reviewed', 409)
    }

    if (record.userId === adminUserId) {
      throw new KycError('You cannot review your own KYC', 403)
    }

    const finalReason =
      decision === 'REJECTED' ? rejectionReason : null

    await client.query(
      `
      UPDATE "KycRecord"
      SET
        "status" = $1,
        "reviewedBy" = $2,
        "reviewedAt" = NOW(),
        "rejectionReason" = $3,
        "updatedAt" = NOW()
      WHERE "id" = $4
      `,
      [decision, adminUserId, finalReason, recordId]
    )

    await client.query(
      `
      UPDATE "User"
      SET "kycStatus" = $1,
          "updatedAt" = NOW()
      WHERE "id" = $2
      `,
      [decision, record.userId]
    )

    await client.query(
      `
      INSERT INTO "AuditLog" (
        "actorUserId",
        "action",
        "entityType",
        "entityId",
        "details"
      )
      VALUES (
        $1,
        $2,
        'KycRecord',
        $3,
        $4
      )
      `,
      [
        adminUserId,
        `KYC_${decision}`,
        recordId,
        JSON.stringify({
          reviewedUserId: record.userId,
          rejectionReason: finalReason,
        }),
      ]
    )

    await client.query('COMMIT')

    return {
      id: recordId,
      status: decision
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
