-- CreateTable
CREATE TABLE `scheduled_plan_changes` (
    `id` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(30) NOT NULL,
    `fromPlanId` VARCHAR(30) NULL,
    `toPlanId` VARCHAR(30) NOT NULL,
    `applyAt` DATETIME(3) NOT NULL,
    `atExpiry` BOOLEAN NOT NULL DEFAULT false,
    `status` VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    `note` VARCHAR(255) NULL,
    `error` VARCHAR(255) NULL,
    `createdById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `appliedAt` DATETIME(3) NULL,

    INDEX `scheduled_plan_changes_status_applyAt_idx`(`status`, `applyAt`),
    INDEX `scheduled_plan_changes_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

