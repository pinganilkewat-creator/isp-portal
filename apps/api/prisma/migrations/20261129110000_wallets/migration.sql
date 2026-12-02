-- CreateTable
CREATE TABLE `wallets` (
    `id` VARCHAR(191) NOT NULL,
    `ownerType` ENUM('ISP', 'BRANCH', 'RESELLER', 'STAFF') NOT NULL,
    `ownerId` VARCHAR(30) NOT NULL DEFAULT '',
    `name` VARCHAR(120) NOT NULL,
    `status` ENUM('ACTIVE', 'SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
    `balance` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `creditLimit` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `lowBalanceAlert` DECIMAL(12, 2) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `wallets_ownerType_ownerId_key`(`ownerType`, `ownerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `wallet_txns` (
    `id` VARCHAR(191) NOT NULL,
    `walletId` VARCHAR(191) NOT NULL,
    `type` ENUM('TOPUP', 'TRANSFER_IN', 'TRANSFER_OUT', 'COLLECTION', 'REFUND', 'ADJUSTMENT', 'DAILY_CLOSE') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `balanceAfter` DECIMAL(12, 2) NOT NULL,
    `counterpartyId` VARCHAR(30) NULL,
    `paymentId` VARCHAR(30) NULL,
    `requestId` VARCHAR(30) NULL,
    `note` VARCHAR(255) NULL,
    `createdById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `wallet_txns_walletId_createdAt_idx`(`walletId`, `createdAt`),
    INDEX `wallet_txns_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `wallet_requests` (
    `id` VARCHAR(191) NOT NULL,
    `walletId` VARCHAR(191) NOT NULL,
    `kind` ENUM('TOPUP', 'CREDIT_LIMIT', 'DAILY_CLOSE') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `expected` DECIMAL(12, 2) NULL,
    `note` VARCHAR(255) NULL,
    `status` ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
    `createdById` VARCHAR(30) NULL,
    `decidedById` VARCHAR(30) NULL,
    `decidedAt` DATETIME(3) NULL,
    `decisionNote` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `wallet_requests_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `wallet_txns` ADD CONSTRAINT `wallet_txns_walletId_fkey` FOREIGN KEY (`walletId`) REFERENCES `wallets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wallet_requests` ADD CONSTRAINT `wallet_requests_walletId_fkey` FOREIGN KEY (`walletId`) REFERENCES `wallets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- The ISP's main wallet, and one wallet per existing reseller carrying its current balance.
INSERT INTO `wallets` (`id`, `ownerType`, `ownerId`, `name`, `balance`, `updatedAt`) VALUES (CONCAT('wisp', SUBSTRING(MD5(RAND()), 1, 20)), 'ISP', '', 'ISP main wallet', 0, NOW(3));
INSERT INTO `wallets` (`id`, `ownerType`, `ownerId`, `name`, `status`, `balance`, `updatedAt`)
  SELECT CONCAT('wrs', SUBSTRING(MD5(CONCAT(`id`, RAND())), 1, 20)), 'RESELLER', `id`, `name`, IF(`isActive`, 'ACTIVE', 'SUSPENDED'), `walletBalance`, NOW(3) FROM `resellers`;
