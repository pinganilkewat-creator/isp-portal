-- CreateTable
CREATE TABLE `tickets` (
    `id` VARCHAR(191) NOT NULL,
    `number` VARCHAR(30) NOT NULL,
    `customerId` VARCHAR(191) NULL,
    `subject` VARCHAR(160) NOT NULL,
    `category` VARCHAR(20) NOT NULL,
    `priority` ENUM('LOW', 'NORMAL', 'HIGH', 'URGENT') NOT NULL DEFAULT 'NORMAL',
    `status` ENUM('OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED') NOT NULL DEFAULT 'OPEN',
    `source` VARCHAR(10) NOT NULL,
    `assignedToId` VARCHAR(30) NULL,
    `createdKind` VARCHAR(10) NOT NULL,
    `createdById` VARCHAR(30) NULL,
    `dueAt` DATETIME(3) NULL,
    `firstResponseAt` DATETIME(3) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `closedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tickets_number_key`(`number`),
    INDEX `tickets_status_priority_idx`(`status`, `priority`),
    INDEX `tickets_assignedToId_status_idx`(`assignedToId`, `status`),
    INDEX `tickets_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ticket_messages` (
    `id` VARCHAR(191) NOT NULL,
    `ticketId` VARCHAR(191) NOT NULL,
    `authorKind` VARCHAR(10) NOT NULL,
    `authorId` VARCHAR(30) NULL,
    `authorName` VARCHAR(120) NULL,
    `body` TEXT NOT NULL,
    `internal` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ticket_messages_ticketId_createdAt_idx`(`ticketId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `installations` (
    `id` VARCHAR(191) NOT NULL,
    `number` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `phone` VARCHAR(20) NOT NULL,
    `address` VARCHAR(255) NOT NULL,
    `location` VARCHAR(120) NULL,
    `planId` VARCHAR(191) NULL,
    `status` ENUM('REQUESTED', 'SURVEYED', 'SCHEDULED', 'INSTALLED', 'ACTIVATED', 'CANCELLED') NOT NULL DEFAULT 'REQUESTED',
    `assignedToId` VARCHAR(30) NULL,
    `scheduledAt` DATETIME(3) NULL,
    `installedAt` DATETIME(3) NULL,
    `customerId` VARCHAR(191) NULL,
    `notes` TEXT NULL,
    `cancelReason` VARCHAR(255) NULL,
    `createdById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `installations_number_key`(`number`),
    UNIQUE INDEX `installations_customerId_key`(`customerId`),
    INDEX `installations_status_scheduledAt_idx`(`status`, `scheduledAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `inventory_items` (
    `id` VARCHAR(191) NOT NULL,
    `sku` VARCHAR(40) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `category` VARCHAR(12) NOT NULL,
    `unit` VARCHAR(8) NOT NULL DEFAULT 'pcs',
    `trackSerials` BOOLEAN NOT NULL DEFAULT false,
    `quantity` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `reorderLevel` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `unitCost` DECIMAL(12, 2) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `inventory_items_sku_key`(`sku`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `inventory_serials` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `serial` VARCHAR(64) NOT NULL,
    `status` ENUM('IN_STOCK', 'ASSIGNED', 'FAULTY', 'RETIRED') NOT NULL DEFAULT 'IN_STOCK',
    `customerId` VARCHAR(30) NULL,
    `installationId` VARCHAR(30) NULL,
    `assignedAt` DATETIME(3) NULL,
    `note` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `inventory_serials_serial_key`(`serial`),
    INDEX `inventory_serials_itemId_status_idx`(`itemId`, `status`),
    INDEX `inventory_serials_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_movements` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `serial` VARCHAR(64) NULL,
    `change` DECIMAL(12, 2) NOT NULL,
    `reason` VARCHAR(10) NOT NULL,
    `customerId` VARCHAR(30) NULL,
    `installationId` VARCHAR(30) NULL,
    `note` VARCHAR(255) NULL,
    `staffId` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `stock_movements_itemId_createdAt_idx`(`itemId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sms_messages` (
    `id` VARCHAR(191) NOT NULL,
    `toNumber` VARCHAR(20) NOT NULL,
    `body` TEXT NOT NULL,
    `purpose` VARCHAR(16) NOT NULL,
    `customerId` VARCHAR(30) NULL,
    `dedupeKey` VARCHAR(191) NULL,
    `status` ENUM('SENT', 'FAILED', 'SKIPPED') NOT NULL,
    `provider` VARCHAR(10) NOT NULL,
    `providerRef` VARCHAR(64) NULL,
    `error` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `sms_messages_dedupeKey_key`(`dedupeKey`),
    INDEX `sms_messages_createdAt_idx`(`createdAt`),
    INDEX `sms_messages_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `incidents` (
    `id` VARCHAR(191) NOT NULL,
    `source` VARCHAR(12) NOT NULL,
    `externalId` VARCHAR(120) NULL,
    `host` VARCHAR(191) NULL,
    `title` VARCHAR(255) NOT NULL,
    `severity` VARCHAR(12) NOT NULL,
    `state` ENUM('OPEN', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
    `routerId` VARCHAR(30) NULL,
    `details` JSON NULL,
    `notifiedAt` DATETIME(3) NULL,
    `notifiedCount` INTEGER NOT NULL DEFAULT 0,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `resolvedAt` DATETIME(3) NULL,

    INDEX `incidents_state_startedAt_idx`(`state`, `startedAt`),
    UNIQUE INDEX `incidents_source_externalId_key`(`source`, `externalId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tickets` ADD CONSTRAINT `tickets_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ticket_messages` ADD CONSTRAINT `ticket_messages_ticketId_fkey` FOREIGN KEY (`ticketId`) REFERENCES `tickets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_serials` ADD CONSTRAINT `inventory_serials_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `inventory_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_movements` ADD CONSTRAINT `stock_movements_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `inventory_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

