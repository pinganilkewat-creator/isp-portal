-- CreateTable
CREATE TABLE `customer_equipment` (
    `id` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(30) NOT NULL,
    `kind` VARCHAR(10) NOT NULL,
    `itemId` VARCHAR(30) NULL,
    `itemName` VARCHAR(120) NULL,
    `serial` VARCHAR(64) NULL,
    `quantity` DECIMAL(10, 2) NOT NULL DEFAULT 1,
    `status` VARCHAR(14) NOT NULL DEFAULT 'WITH_CUSTOMER',
    `outsideStock` BOOLEAN NOT NULL DEFAULT false,
    `issuedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `issuedById` VARCHAR(30) NULL,
    `closedAt` DATETIME(3) NULL,
    `closedById` VARCHAR(30) NULL,
    `remark` VARCHAR(500) NULL,
    `replacedById` VARCHAR(30) NULL,
    `invoiceId` VARCHAR(30) NULL,
    `ticketId` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `customer_equipment_customerId_status_idx`(`customerId`, `status`),
    INDEX `customer_equipment_status_idx`(`status`),
    INDEX `customer_equipment_serial_idx`(`serial`),
    INDEX `customer_equipment_ticketId_idx`(`ticketId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `customer_equipment_events` (
    `id` VARCHAR(191) NOT NULL,
    `equipmentId` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(30) NOT NULL,
    `action` VARCHAR(14) NOT NULL,
    `remark` VARCHAR(500) NULL,
    `staffId` VARCHAR(30) NULL,
    `lat` DOUBLE NULL,
    `lng` DOUBLE NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `customer_equipment_events_customerId_at_idx`(`customerId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `customer_equipment_events` ADD CONSTRAINT `customer_equipment_events_equipmentId_fkey` FOREIGN KEY (`equipmentId`) REFERENCES `customer_equipment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

