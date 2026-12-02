-- AlterTable
ALTER TABLE `customers` ADD COLUMN `fiberNodeId` VARCHAR(30) NULL,
    ADD COLUMN `fiberPort` INTEGER NULL,
    ADD COLUMN `lat` DOUBLE NULL,
    ADD COLUMN `lng` DOUBLE NULL;

-- AlterTable
ALTER TABLE `installations` ADD COLUMN `lat` DOUBLE NULL,
    ADD COLUMN `lng` DOUBLE NULL;

-- AlterTable
ALTER TABLE `ticket_work_log` ADD COLUMN `lat` DOUBLE NULL,
    ADD COLUMN `lng` DOUBLE NULL;

-- CreateTable
CREATE TABLE `fiber_nodes` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(10) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `lat` DOUBLE NOT NULL,
    `lng` DOUBLE NOT NULL,
    `parentId` VARCHAR(191) NULL,
    `parentPort` INTEGER NULL,
    `oltId` VARCHAR(30) NULL,
    `ponPort` VARCHAR(12) NULL,
    `ratio` INTEGER NULL,
    `note` VARCHAR(255) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `fiber_nodes_parentId_idx`(`parentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `fiber_links` (
    `id` VARCHAR(191) NOT NULL,
    `fromId` VARCHAR(191) NOT NULL,
    `toId` VARCHAR(191) NOT NULL,
    `cores` INTEGER NOT NULL DEFAULT 12,
    `path` JSON NULL,
    `lengthM` DOUBLE NULL,
    `label` VARCHAR(80) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `fiber_links_fromId_idx`(`fromId`),
    INDEX `fiber_links_toId_idx`(`toId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `job_files` (
    `id` VARCHAR(191) NOT NULL,
    `ticketId` VARCHAR(30) NULL,
    `installationId` VARCHAR(30) NULL,
    `kind` VARCHAR(10) NOT NULL,
    `caption` VARCHAR(120) NULL,
    `fileName` VARCHAR(80) NOT NULL,
    `mime` VARCHAR(40) NOT NULL,
    `size` INTEGER NOT NULL,
    `lat` DOUBLE NULL,
    `lng` DOUBLE NULL,
    `staffId` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `job_files_ticketId_idx`(`ticketId`),
    INDEX `job_files_installationId_idx`(`installationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `customers_fiberNodeId_idx` ON `customers`(`fiberNodeId`);

-- AddForeignKey
ALTER TABLE `fiber_nodes` ADD CONSTRAINT `fiber_nodes_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `fiber_nodes`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fiber_links` ADD CONSTRAINT `fiber_links_fromId_fkey` FOREIGN KEY (`fromId`) REFERENCES `fiber_nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `fiber_links` ADD CONSTRAINT `fiber_links_toId_fkey` FOREIGN KEY (`toId`) REFERENCES `fiber_nodes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

