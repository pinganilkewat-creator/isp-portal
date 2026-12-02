-- CreateTable
CREATE TABLE `telegram_bots` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `botUsername` VARCHAR(64) NULL,
    `tokenEnc` VARCHAR(255) NOT NULL,
    `tokenTail` VARCHAR(8) NOT NULL,
    `webhookSecret` VARCHAR(64) NOT NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `mode` VARCHAR(10) NOT NULL DEFAULT 'off',
    `updateOffset` BIGINT NOT NULL DEFAULT 0,
    `lastError` VARCHAR(300) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_rules` (
    `id` VARCHAR(191) NOT NULL,
    `taskKey` VARCHAR(32) NOT NULL,
    `taskLabel` VARCHAR(80) NOT NULL,
    `botId` VARCHAR(191) NULL,
    `chatId` VARCHAR(40) NOT NULL DEFAULT '',
    `threadId` INTEGER NULL,
    `isEnabled` BOOLEAN NOT NULL DEFAULT false,
    `scheduleTime` VARCHAR(5) NULL,
    `powerThresholdDbm` DECIMAL(5, 2) NOT NULL DEFAULT -27.00,
    `lastRunAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `notification_rules_taskKey_key`(`taskKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_logs` (
    `id` VARCHAR(191) NOT NULL,
    `taskKey` VARCHAR(32) NOT NULL,
    `direction` VARCHAR(16) NOT NULL,
    `botId` VARCHAR(30) NULL,
    `chatId` VARCHAR(40) NULL,
    `messageSummary` VARCHAR(500) NOT NULL,
    `status` VARCHAR(8) NOT NULL,
    `errorMessage` VARCHAR(300) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `notification_logs_createdAt_idx`(`createdAt`),
    INDEX `notification_logs_taskKey_createdAt_idx`(`taskKey`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `notification_rules` ADD CONSTRAINT `notification_rules_botId_fkey` FOREIGN KEY (`botId`) REFERENCES `telegram_bots`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

