-- AlterTable
ALTER TABLE `tickets` ADD COLUMN `acceptedAt` DATETIME(3) NULL,
    ADD COLUMN `assignedAt` DATETIME(3) NULL,
    ADD COLUMN `completedAt` DATETIME(3) NULL,
    ADD COLUMN `scheduledFor` DATETIME(3) NULL,
    ADD COLUMN `site` VARCHAR(255) NULL,
    ADD COLUMN `startedAt` DATETIME(3) NULL,
    ADD COLUMN `workStatus` VARCHAR(10) NOT NULL DEFAULT 'OPEN';

-- CreateTable
CREATE TABLE `ticket_work_log` (
    `id` VARCHAR(191) NOT NULL,
    `ticketId` VARCHAR(191) NOT NULL,
    `staffId` VARCHAR(30) NULL,
    `action` VARCHAR(10) NOT NULL,
    `remark` TEXT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ticket_work_log_ticketId_at_idx`(`ticketId`, `at`),
    INDEX `ticket_work_log_staffId_at_idx`(`staffId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `tickets_workStatus_assignedToId_idx` ON `tickets`(`workStatus`, `assignedToId`);

-- AddForeignKey
ALTER TABLE `ticket_work_log` ADD CONSTRAINT `ticket_work_log_ticketId_fkey` FOREIGN KEY (`ticketId`) REFERENCES `tickets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- Existing tickets: assigned open ones count as accepted, resolved/closed ones as completed.
UPDATE `tickets` SET `workStatus` = 'ACCEPTED', `assignedAt` = `createdAt`, `acceptedAt` = `updatedAt` WHERE `assignedToId` IS NOT NULL AND `status` IN ('OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER');
UPDATE `tickets` SET `workStatus` = 'COMPLETED', `completedAt` = COALESCE(`resolvedAt`, `closedAt`, `updatedAt`) WHERE `status` IN ('RESOLVED', 'CLOSED');
