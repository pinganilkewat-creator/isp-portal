-- CreateTable
CREATE TABLE `monitor_targets` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(8) NOT NULL,
    `refId` VARCHAR(30) NULL,
    `name` VARCHAR(64) NOT NULL,
    `host` VARCHAR(191) NOT NULL,
    `deviceType` VARCHAR(10) NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `state` VARCHAR(8) NOT NULL DEFAULT 'UNKNOWN',
    `since` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `failures` INTEGER NOT NULL DEFAULT 0,
    `lastCheckAt` DATETIME(3) NULL,
    `lastRttMs` DOUBLE NULL,
    `note` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `monitor_targets_kind_refId_key`(`kind`, `refId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `monitor_events` (
    `id` VARCHAR(191) NOT NULL,
    `targetId` VARCHAR(191) NOT NULL,
    `state` VARCHAR(8) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `detail` VARCHAR(255) NULL,

    INDEX `monitor_events_at_idx`(`at`),
    INDEX `monitor_events_targetId_at_idx`(`targetId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ip_networks` (
    `id` VARCHAR(191) NOT NULL,
    `cidr` VARCHAR(43) NOT NULL,
    `role` VARCHAR(16) NOT NULL,
    `gateway` VARCHAR(45) NULL,
    `vlan` INTEGER NULL,
    `description` VARCHAR(255) NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ip_networks_cidr_key`(`cidr`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ip_reservations` (
    `id` VARCHAR(191) NOT NULL,
    `networkId` VARCHAR(191) NOT NULL,
    `address` VARCHAR(45) NOT NULL,
    `label` VARCHAR(80) NOT NULL,
    `note` VARCHAR(255) NULL,
    `createdBy` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ip_reservations_networkId_address_key`(`networkId`, `address`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `monitor_events` ADD CONSTRAINT `monitor_events_targetId_fkey` FOREIGN KEY (`targetId`) REFERENCES `monitor_targets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ip_reservations` ADD CONSTRAINT `ip_reservations_networkId_fkey` FOREIGN KEY (`networkId`) REFERENCES `ip_networks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

