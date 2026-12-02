-- CreateTable
CREATE TABLE `device_profiles` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `manufacturerPattern` VARCHAR(120) NOT NULL,
    `productClassPattern` VARCHAR(120) NULL,
    `dataModel` ENUM('TR098', 'TR181') NOT NULL DEFAULT 'TR098',
    `rxPowerPath` VARCHAR(255) NULL,
    `txPowerPath` VARCHAR(255) NULL,
    `rxUnit` VARCHAR(8) NOT NULL DEFAULT 'dbm',
    `wifi24SsidPath` VARCHAR(255) NULL,
    `wifi24PasswordPath` VARCHAR(255) NULL,
    `wifi5SsidPath` VARCHAR(255) NULL,
    `wifi5PasswordPath` VARCHAR(255) NULL,
    `hostsPath` VARCHAR(255) NULL,
    `pppUsernamePath` VARCHAR(255) NULL,
    `wanIpPath` VARCHAR(255) NULL,
    `uptimePath` VARCHAR(255) NULL,
    `priority` INTEGER NOT NULL DEFAULT 0,
    `builtIn` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `device_profiles_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `devices` (
    `id` VARCHAR(191) NOT NULL,
    `acsId` VARCHAR(191) NOT NULL,
    `serialNumber` VARCHAR(64) NOT NULL,
    `manufacturer` VARCHAR(120) NOT NULL,
    `oui` VARCHAR(12) NOT NULL,
    `productClass` VARCHAR(120) NOT NULL,
    `softwareVersion` VARCHAR(120) NULL,
    `hardwareVersion` VARCHAR(120) NULL,
    `lastInformAt` DATETIME(3) NULL,
    `registeredAt` DATETIME(3) NULL,
    `pppoeUsername` VARCHAR(64) NULL,
    `wanIp` VARCHAR(45) NULL,
    `rxPowerDbm` DOUBLE NULL,
    `txPowerDbm` DOUBLE NULL,
    `rxRaw` VARCHAR(40) NULL,
    `opticalAt` DATETIME(3) NULL,
    `ssid24` VARCHAR(64) NULL,
    `ssid5` VARCHAR(64) NULL,
    `uptimeSec` INTEGER NULL,
    `tags` JSON NULL,
    `profileId` VARCHAR(191) NULL,
    `customerId` VARCHAR(191) NULL,
    `missingSince` DATETIME(3) NULL,
    `syncedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `devices_acsId_key`(`acsId`),
    UNIQUE INDEX `devices_customerId_key`(`customerId`),
    INDEX `devices_serialNumber_idx`(`serialNumber`),
    INDEX `devices_pppoeUsername_idx`(`pppoeUsername`),
    INDEX `devices_rxPowerDbm_idx`(`rxPowerDbm`),
    INDEX `devices_lastInformAt_idx`(`lastInformAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `optical_readings` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `deviceId` VARCHAR(191) NOT NULL,
    `rxDbm` DOUBLE NOT NULL,
    `txDbm` DOUBLE NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `optical_readings_deviceId_at_idx`(`deviceId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `device_tasks` (
    `id` VARCHAR(191) NOT NULL,
    `deviceId` VARCHAR(191) NOT NULL,
    `type` VARCHAR(30) NOT NULL,
    `params` JSON NULL,
    `status` ENUM('QUEUED', 'DONE', 'FAULT', 'FAILED') NOT NULL,
    `acsTaskId` VARCHAR(64) NULL,
    `message` VARCHAR(255) NULL,
    `actorKind` VARCHAR(10) NOT NULL,
    `actorId` VARCHAR(30) NULL,
    `actorLabel` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,

    INDEX `device_tasks_deviceId_createdAt_idx`(`deviceId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `firmware_campaigns` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `fileId` VARCHAR(191) NOT NULL,
    `targetVersion` VARCHAR(120) NOT NULL,
    `manufacturerPattern` VARCHAR(120) NOT NULL,
    `productClassPattern` VARCHAR(120) NULL,
    `status` ENUM('DRAFT', 'RUNNING', 'PAUSED', 'DONE', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `batchSize` INTEGER NOT NULL DEFAULT 10,
    `createdById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `startedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `campaign_targets` (
    `id` VARCHAR(191) NOT NULL,
    `campaignId` VARCHAR(191) NOT NULL,
    `deviceId` VARCHAR(191) NOT NULL,
    `status` ENUM('PENDING', 'QUEUED', 'SUCCESS', 'FAILED', 'SKIPPED') NOT NULL DEFAULT 'PENDING',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `message` VARCHAR(255) NULL,
    `queuedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `campaign_targets_campaignId_status_idx`(`campaignId`, `status`),
    UNIQUE INDEX `campaign_targets_campaignId_deviceId_key`(`campaignId`, `deviceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `provision_templates` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `description` VARCHAR(255) NULL,
    `manufacturerPattern` VARCHAR(120) NULL,
    `productClassPattern` VARCHAR(120) NULL,
    `trigger` VARCHAR(10) NOT NULL DEFAULT 'BOOTSTRAP',
    `parameters` JSON NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `pushedAt` DATETIME(3) NULL,
    `pushError` VARCHAR(255) NULL,
    `createdById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `provision_templates_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `devices` ADD CONSTRAINT `devices_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `device_profiles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `devices` ADD CONSTRAINT `devices_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `optical_readings` ADD CONSTRAINT `optical_readings_deviceId_fkey` FOREIGN KEY (`deviceId`) REFERENCES `devices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `device_tasks` ADD CONSTRAINT `device_tasks_deviceId_fkey` FOREIGN KEY (`deviceId`) REFERENCES `devices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `campaign_targets` ADD CONSTRAINT `campaign_targets_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `firmware_campaigns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `campaign_targets` ADD CONSTRAINT `campaign_targets_deviceId_fkey` FOREIGN KEY (`deviceId`) REFERENCES `devices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

