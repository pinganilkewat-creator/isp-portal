-- AlterTable
ALTER TABLE `device_profiles` ADD COLUMN `temperaturePath` VARCHAR(255) NULL;

-- AlterTable
ALTER TABLE `devices` ADD COLUMN `dataModel` VARCHAR(6) NULL,
    ADD COLUMN `temperatureC` DOUBLE NULL;

-- CreateTable
CREATE TABLE `acs_faults` (
    `id` VARCHAR(255) NOT NULL,
    `acsDeviceId` VARCHAR(191) NOT NULL,
    `channel` VARCHAR(64) NOT NULL,
    `code` VARCHAR(64) NOT NULL,
    `message` TEXT NOT NULL,
    `detail` TEXT NULL,
    `timestamp` DATETIME(3) NOT NULL,
    `retries` INTEGER NOT NULL DEFAULT 0,
    `firstSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `acs_faults_acsDeviceId_idx`(`acsDeviceId`),
    INDEX `acs_faults_timestamp_idx`(`timestamp`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

