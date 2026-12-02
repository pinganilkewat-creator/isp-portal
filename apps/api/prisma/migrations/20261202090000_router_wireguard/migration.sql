-- AlterTable
ALTER TABLE `routers` ADD COLUMN `wgTunnelIp` VARCHAR(45) NULL,
    ADD COLUMN `wgPublicKey` VARCHAR(64) NULL,
    ADD COLUMN `wgPrivateKeyEnc` VARCHAR(255) NULL,
    ADD COLUMN `wgCreatedAt` DATETIME(3) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `routers_wgTunnelIp_key` ON `routers`(`wgTunnelIp`);
