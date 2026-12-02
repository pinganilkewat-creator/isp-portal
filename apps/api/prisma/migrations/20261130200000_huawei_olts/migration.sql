-- CreateTable
CREATE TABLE `olts` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `host` VARCHAR(191) NOT NULL,
    `sshPort` INTEGER NOT NULL DEFAULT 22,
    `model` VARCHAR(16) NOT NULL,
    `gponPorts` INTEGER NOT NULL DEFAULT 16,
    `uplinkPort` VARCHAR(16) NOT NULL DEFAULT '',
    `username` VARCHAR(64) NULL,
    `passwordEnc` VARCHAR(255) NULL,
    `hostKeySha256` VARCHAR(80) NULL,
    `viaRouterId` VARCHAR(30) NULL,
    `jumpHost` VARCHAR(191) NULL,
    `jumpPort` INTEGER NOT NULL DEFAULT 22,
    `jumpUsername` VARCHAR(64) NULL,
    `jumpPasswordEnc` VARCHAR(255) NULL,
    `jumpHostKeySha256` VARCHAR(80) NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `status` VARCHAR(20) NOT NULL DEFAULT 'UNKNOWN',
    `lastPollAt` DATETIME(3) NULL,
    `lastError` VARCHAR(300) NULL,
    `version` VARCHAR(80) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `olts_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `olt_onts` (
    `id` VARCHAR(191) NOT NULL,
    `oltId` VARCHAR(191) NOT NULL,
    `frame` INTEGER NOT NULL,
    `slot` INTEGER NOT NULL,
    `port` INTEGER NOT NULL,
    `ontId` INTEGER NOT NULL,
    `sn` VARCHAR(16) NOT NULL,
    `description` VARCHAR(64) NULL,
    `runState` VARCHAR(16) NOT NULL,
    `configState` VARCHAR(16) NOT NULL,
    `matchState` VARCHAR(16) NOT NULL,
    `customerId` VARCHAR(30) NULL,
    `lastSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `olt_onts_sn_idx`(`sn`),
    INDEX `olt_onts_customerId_idx`(`customerId`),
    UNIQUE INDEX `olt_onts_oltId_frame_slot_port_ontId_key`(`oltId`, `frame`, `slot`, `port`, `ontId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `olt_autofind` (
    `id` VARCHAR(191) NOT NULL,
    `oltId` VARCHAR(191) NOT NULL,
    `frame` INTEGER NOT NULL,
    `slot` INTEGER NOT NULL,
    `port` INTEGER NOT NULL,
    `sn` VARCHAR(16) NOT NULL,
    `vendorId` VARCHAR(16) NULL,
    `equipmentId` VARCHAR(40) NULL,
    `version` VARCHAR(40) NULL,
    `foundAt` VARCHAR(40) NULL,
    `seenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `olt_autofind_oltId_sn_key`(`oltId`, `sn`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `olt_service_ports` (
    `id` VARCHAR(191) NOT NULL,
    `oltId` VARCHAR(191) NOT NULL,
    `index` INTEGER NOT NULL,
    `vlan` INTEGER NOT NULL,
    `frame` INTEGER NOT NULL,
    `slot` INTEGER NOT NULL,
    `port` INTEGER NOT NULL,
    `ontId` INTEGER NOT NULL,
    `gemport` INTEGER NOT NULL,
    `flowType` VARCHAR(16) NOT NULL,
    `userVlan` VARCHAR(16) NOT NULL,
    `state` VARCHAR(10) NOT NULL,
    `seenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `olt_service_ports_oltId_frame_slot_port_ontId_idx`(`oltId`, `frame`, `slot`, `port`, `ontId`),
    UNIQUE INDEX `olt_service_ports_oltId_index_key`(`oltId`, `index`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `olt_actions` (
    `id` VARCHAR(191) NOT NULL,
    `oltId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `sn` VARCHAR(16) NULL,
    `frame` INTEGER NULL,
    `slot` INTEGER NULL,
    `port` INTEGER NULL,
    `ontId` INTEGER NULL,
    `vlans` JSON NOT NULL,
    `customerId` VARCHAR(30) NULL,
    `transcript` MEDIUMTEXT NOT NULL,
    `ok` BOOLEAN NOT NULL,
    `error` VARCHAR(300) NULL,
    `staffId` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `olt_actions_oltId_createdAt_idx`(`oltId`, `createdAt`),
    INDEX `olt_actions_sn_idx`(`sn`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `olt_onts` ADD CONSTRAINT `olt_onts_oltId_fkey` FOREIGN KEY (`oltId`) REFERENCES `olts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `olt_autofind` ADD CONSTRAINT `olt_autofind_oltId_fkey` FOREIGN KEY (`oltId`) REFERENCES `olts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `olt_service_ports` ADD CONSTRAINT `olt_service_ports_oltId_fkey` FOREIGN KEY (`oltId`) REFERENCES `olts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `olt_actions` ADD CONSTRAINT `olt_actions_oltId_fkey` FOREIGN KEY (`oltId`) REFERENCES `olts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

