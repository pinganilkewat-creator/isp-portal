-- AlterTable
ALTER TABLE `customers` ADD COLUMN `creditBalance` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `resellerId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `staff` ADD COLUMN `resellerId` VARCHAR(191) NULL,
    MODIFY `role` ENUM('SUPER_ADMIN', 'BILLING', 'TECHNICIAN', 'SUPPORT', 'RESELLER') NOT NULL DEFAULT 'SUPPORT';

-- CreateTable
CREATE TABLE `sequences` (
    `name` VARCHAR(40) NOT NULL,
    `value` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoices` (
    `id` VARCHAR(191) NOT NULL,
    `number` VARCHAR(30) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `kind` ENUM('RENEWAL', 'MANUAL') NOT NULL,
    `status` ENUM('UNPAID', 'PARTIAL', 'PAID', 'VOID') NOT NULL DEFAULT 'UNPAID',
    `planId` VARCHAR(191) NULL,
    `planName` VARCHAR(80) NULL,
    `periodDays` INTEGER NULL,
    `renewsExpiry` DATETIME(3) NULL,
    `periodStart` DATETIME(3) NULL,
    `periodEnd` DATETIME(3) NULL,
    `appliedAt` DATETIME(3) NULL,
    `total` DECIMAL(12, 2) NOT NULL,
    `amountPaid` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `dueDate` DATETIME(3) NULL,
    `issuedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `paidAt` DATETIME(3) NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidReason` VARCHAR(255) NULL,
    `notes` VARCHAR(500) NULL,
    `createdById` VARCHAR(30) NULL,

    UNIQUE INDEX `invoices_number_key`(`number`),
    INDEX `invoices_customerId_status_idx`(`customerId`, `status`),
    INDEX `invoices_status_issuedAt_idx`(`status`, `issuedAt`),
    INDEX `invoices_kind_renewsExpiry_idx`(`kind`, `renewsExpiry`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_items` (
    `id` VARCHAR(191) NOT NULL,
    `invoiceId` VARCHAR(191) NOT NULL,
    `description` VARCHAR(200) NOT NULL,
    `quantity` INTEGER NOT NULL DEFAULT 1,
    `unitPrice` DECIMAL(12, 2) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payments` (
    `id` VARCHAR(191) NOT NULL,
    `receiptNo` VARCHAR(30) NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `method` ENUM('CASH', 'BANK', 'ESEWA', 'KHALTI', 'VOUCHER', 'OTHER') NOT NULL,
    `status` ENUM('PENDING', 'COMPLETED', 'FAILED', 'VOID') NOT NULL DEFAULT 'PENDING',
    `reference` VARCHAR(100) NULL,
    `gatewayId` VARCHAR(64) NULL,
    `gatewayData` JSON NULL,
    `failedReason` VARCHAR(255) NULL,
    `receivedById` VARCHAR(30) NULL,
    `resellerId` VARCHAR(191) NULL,
    `notes` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completedAt` DATETIME(3) NULL,
    `voidedAt` DATETIME(3) NULL,

    UNIQUE INDEX `payments_receiptNo_key`(`receiptNo`),
    UNIQUE INDEX `payments_gatewayId_key`(`gatewayId`),
    INDEX `payments_customerId_status_idx`(`customerId`, `status`),
    INDEX `payments_status_method_createdAt_idx`(`status`, `method`, `createdAt`),
    INDEX `payments_completedAt_idx`(`completedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `voucher_batches` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `value` DECIMAL(12, 2) NOT NULL,
    `count` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NULL,
    `createdById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `vouchers` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(20) NOT NULL,
    `batchId` VARCHAR(191) NOT NULL,
    `value` DECIMAL(12, 2) NOT NULL,
    `status` ENUM('UNUSED', 'USED', 'DISABLED') NOT NULL DEFAULT 'UNUSED',
    `usedByCustomerId` VARCHAR(30) NULL,
    `usedAt` DATETIME(3) NULL,
    `paymentId` VARCHAR(191) NULL,

    UNIQUE INDEX `vouchers_code_key`(`code`),
    UNIQUE INDEX `vouchers_paymentId_key`(`paymentId`),
    INDEX `vouchers_batchId_status_idx`(`batchId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `resellers` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `phone` VARCHAR(20) NULL,
    `email` VARCHAR(191) NULL,
    `address` VARCHAR(255) NULL,
    `commissionPercent` DECIMAL(5, 2) NOT NULL DEFAULT 0,
    `walletBalance` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `resellers_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reseller_transactions` (
    `id` VARCHAR(191) NOT NULL,
    `resellerId` VARCHAR(191) NOT NULL,
    `type` ENUM('TOPUP', 'DEDUCTION', 'ADJUSTMENT') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `balanceAfter` DECIMAL(12, 2) NOT NULL,
    `paymentId` VARCHAR(30) NULL,
    `note` VARCHAR(255) NULL,
    `createdById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `reseller_transactions_resellerId_createdAt_idx`(`resellerId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `customers_resellerId_idx` ON `customers`(`resellerId`);

-- AddForeignKey
ALTER TABLE `staff` ADD CONSTRAINT `staff_resellerId_fkey` FOREIGN KEY (`resellerId`) REFERENCES `resellers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customers` ADD CONSTRAINT `customers_resellerId_fkey` FOREIGN KEY (`resellerId`) REFERENCES `resellers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `plans`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_items` ADD CONSTRAINT `invoice_items_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `vouchers` ADD CONSTRAINT `vouchers_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `voucher_batches`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `vouchers` ADD CONSTRAINT `vouchers_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `payments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reseller_transactions` ADD CONSTRAINT `reseller_transactions_resellerId_fkey` FOREIGN KEY (`resellerId`) REFERENCES `resellers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

