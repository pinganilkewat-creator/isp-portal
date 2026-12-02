-- AlterTable
ALTER TABLE `invoices` DROP COLUMN `creditSuspendedAt`,
    ADD COLUMN `creditGraceDays` INTEGER NULL;

-- AlterTable
ALTER TABLE `money_changes` MODIFY `kind` ENUM('CREDIT_GIVEN', 'PAYMENT_VOID', 'INVOICE_VOID', 'MANUAL_INVOICE', 'EXPIRY_SET', 'WALLET_TOPUP', 'WALLET_ADJUST') NOT NULL;

-- AlterTable
ALTER TABLE `plans` ADD COLUMN `availability` ENUM('ALL', 'ISP_ONLY', 'SELECTED') NOT NULL DEFAULT 'ALL',
    ADD COLUMN `code` VARCHAR(12) NULL;

-- AlterTable
ALTER TABLE `resellers` ADD COLUMN `branchId` VARCHAR(191) NULL,
    ADD COLUMN `code` VARCHAR(12) NULL;

-- AlterTable
ALTER TABLE `staff` ADD COLUMN `customRoleId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `custom_roles` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(60) NOT NULL,
    `permissions` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `custom_roles_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `_PlanResellers` (
    `A` VARCHAR(191) NOT NULL,
    `B` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `_PlanResellers_AB_unique`(`A`, `B`),
    INDEX `_PlanResellers_B_index`(`B`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `_PlanBranches` (
    `A` VARCHAR(191) NOT NULL,
    `B` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `_PlanBranches_AB_unique`(`A`, `B`),
    INDEX `_PlanBranches_B_index`(`B`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `plans_code_key` ON `plans`(`code`);

-- CreateIndex
CREATE UNIQUE INDEX `resellers_code_key` ON `resellers`(`code`);

-- AddForeignKey
ALTER TABLE `staff` ADD CONSTRAINT `staff_customRoleId_fkey` FOREIGN KEY (`customRoleId`) REFERENCES `custom_roles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `resellers` ADD CONSTRAINT `resellers_branchId_fkey` FOREIGN KEY (`branchId`) REFERENCES `branches`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `_PlanResellers` ADD CONSTRAINT `_PlanResellers_A_fkey` FOREIGN KEY (`A`) REFERENCES `plans`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `_PlanResellers` ADD CONSTRAINT `_PlanResellers_B_fkey` FOREIGN KEY (`B`) REFERENCES `resellers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `_PlanBranches` ADD CONSTRAINT `_PlanBranches_A_fkey` FOREIGN KEY (`A`) REFERENCES `branches`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `_PlanBranches` ADD CONSTRAINT `_PlanBranches_B_fkey` FOREIGN KEY (`B`) REFERENCES `plans`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

