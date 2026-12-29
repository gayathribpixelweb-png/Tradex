import pool from "../config/db.js";

export const listAssetNetworkMappings = async () => {
    const result = await pool.query(
        `
        SELECT
            an.id,
            an."assetId",
            a.symbol AS "assetSymbol",
            a.name AS "assetName",
            an."networkId",
            n."networkCode",
            n.name AS "networkName",
            n."isActive" AS "networkActive",
            an."depositEnabled",
            an."withdrawalEnabled",
            an."minimumDeposit",
            an."minimumWithdrawal",
            an."withdrawalFee",
            an."requiredConfirmations"
        FROM "AssetNetwork" an
        JOIN "Asset" a ON a.id = an."assetId"
        JOIN "Network" n ON n.id = an."networkId"
        ORDER BY a.symbol, n."networkCode"
        `
    );
    return result.rows;
};

export const upsertAssetNetworkMapping = async (adminId, data) => {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query(
            `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
            ["asset-network-mapping", `${data.assetId}:${data.networkId}`]
        );

        const owners = await client.query(
            `
            SELECT a.id AS "assetId", n.id AS "networkId"
            FROM "Asset" a
            CROSS JOIN "Network" n
            WHERE a.id = $1 AND n.id = $2
            FOR SHARE OF a, n
            `,
            [data.assetId, data.networkId]
        );
        if (owners.rowCount === 0) {
            const error = new Error("Asset or network not found");
            error.statusCode = 404;
            throw error;
        }

        const existing = await client.query(
            `
            SELECT id
            FROM "AssetNetwork"
            WHERE "assetId" = $1 AND "networkId" = $2
            FOR UPDATE
            `,
            [data.assetId, data.networkId]
        );

        let mapping;
        const values = [
            data.depositEnabled,
            data.withdrawalEnabled,
            data.minimumDeposit,
            data.minimumWithdrawal,
            data.withdrawalFee,
            data.requiredConfirmations,
        ];

        if (existing.rowCount > 0) {
            const result = await client.query(
                `
                UPDATE "AssetNetwork"
                SET "depositEnabled" = $1,
                    "withdrawalEnabled" = $2,
                    "minimumDeposit" = $3,
                    "minimumWithdrawal" = $4,
                    "withdrawalFee" = $5,
                    "requiredConfirmations" = $6,
                    "updatedAt" = CURRENT_TIMESTAMP
                WHERE id = $7
                RETURNING *
                `,
                [...values, existing.rows[0].id]
            );
            mapping = result.rows[0];
        } else {
            const result = await client.query(
                `
                INSERT INTO "AssetNetwork" (
                    "assetId",
                    "networkId",
                    "depositEnabled",
                    "withdrawalEnabled",
                    "minimumDeposit",
                    "minimumWithdrawal",
                    "withdrawalFee",
                    "requiredConfirmations"
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                RETURNING *
                `,
                [data.assetId, data.networkId, ...values]
            );
            mapping = result.rows[0];
        }

        await client.query(
            `
            INSERT INTO "AuditLog" (
                "actorUserId", action, "entityType", "entityId", details
            )
            VALUES ($1, 'ASSET_NETWORK_MAPPING_SAVED', 'AssetNetwork', $2, $3)
            `,
            [
                adminId,
                mapping.id,
                JSON.stringify({
                    assetId: data.assetId,
                    networkId: data.networkId,
                    depositEnabled: data.depositEnabled,
                    withdrawalEnabled: data.withdrawalEnabled,
                    minimumDeposit: data.minimumDeposit,
                    minimumWithdrawal: data.minimumWithdrawal,
                    withdrawalFee: data.withdrawalFee,
                    requiredConfirmations: data.requiredConfirmations,
                }),
            ]
        );

        await client.query("COMMIT");
        return mapping;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

export const createAssetSimulationNetwork = async (adminId, assetId) => {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const assetResult = await client.query(
            `
            SELECT id, symbol, name
            FROM "Asset"
            WHERE id = $1
            FOR SHARE
            `,
            [assetId]
        );
        if (assetResult.rowCount === 0) {
            const error = new Error("Asset not found");
            error.statusCode = 404;
            throw error;
        }

        const asset = assetResult.rows[0];
        const networkCode = `${asset.symbol.toUpperCase()}_SIM`;
        await client.query(
            `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
            ["asset-simulation-network", networkCode]
        );

        let networkResult = await client.query(
            `
            SELECT *
            FROM "Network"
            WHERE "networkCode" = $1
            FOR UPDATE
            `,
            [networkCode]
        );

        let network;
        if (networkResult.rowCount > 0) {
            network = networkResult.rows[0];
            if (
                String(network.nativeAssetSymbol).toUpperCase() !==
                asset.symbol.toUpperCase()
            ) {
                const error = new Error(
                    `Network code ${networkCode} is already assigned to another asset`
                );
                error.statusCode = 409;
                throw error;
            }
        } else {
            networkResult = await client.query(
                `
                INSERT INTO "Network" (
                    name,
                    "networkCode",
                    "chainId",
                    "nativeAssetSymbol",
                    "isActive"
                )
                VALUES ($1, $2, NULL, $3, TRUE)
                RETURNING *
                `,
                [
                    `${asset.name} Simulation`,
                    networkCode,
                    asset.symbol.toUpperCase(),
                ]
            );
            network = networkResult.rows[0];
        }

        const existingMapping = await client.query(
            `
            SELECT id
            FROM "AssetNetwork"
            WHERE "assetId" = $1 AND "networkId" = $2
            FOR UPDATE
            `,
            [asset.id, network.id]
        );
        if (existingMapping.rowCount > 0) {
            await client.query("COMMIT");
            return { network, mappingId: existingMapping.rows[0].id, duplicate: true };
        }

        const mappingResult = await client.query(
            `
            INSERT INTO "AssetNetwork" (
                "assetId",
                "networkId",
                "depositEnabled",
                "withdrawalEnabled",
                "minimumDeposit",
                "minimumWithdrawal",
                "withdrawalFee",
                "requiredConfirmations"
            )
            VALUES ($1, $2, TRUE, TRUE, 0, 0, 0, 0)
            RETURNING id
            `,
            [asset.id, network.id]
        );
        const mappingId = mappingResult.rows[0].id;

        await client.query(
            `
            INSERT INTO "AuditLog" (
                "actorUserId", action, "entityType", "entityId", details
            )
            VALUES ($1, 'DEMO_ASSET_NETWORK_CREATED', 'AssetNetwork', $2, $3)
            `,
            [
                adminId,
                mappingId,
                JSON.stringify({
                    assetId: asset.id,
                    networkId: network.id,
                    networkCode,
                    simulated: true,
                }),
            ]
        );

        await client.query("COMMIT");
        return { network, mappingId, duplicate: false };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};
