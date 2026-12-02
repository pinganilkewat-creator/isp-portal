-- AlterTable
ALTER TABLE `customers` ADD COLUMN `branchId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `invoices` ADD COLUMN `creditGivenAt` DATETIME(3) NULL,
    ADD COLUMN `creditGivenById` VARCHAR(30) NULL,
    ADD COLUMN `creditSuspendedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `payments` ADD COLUMN `branchId` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `radpostauth` ADD COLUMN `callingstationid` VARCHAR(50) NOT NULL DEFAULT '',
    ADD COLUMN `nasipaddress` VARCHAR(15) NOT NULL DEFAULT '',
    ADD COLUMN `replymessage` VARCHAR(253) NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE `staff` ADD COLUMN `branchId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `branches` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `code` VARCHAR(12) NULL,
    `address` VARCHAR(255) NULL,
    `phone` VARCHAR(20) NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `branches_name_key`(`name`),
    UNIQUE INDEX `branches_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `customer_contacts` (
    `id` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `staffId` VARCHAR(30) NULL,
    `channel` ENUM('CALL', 'SMS', 'VISIT', 'OTHER') NOT NULL,
    `outcome` ENUM('REACHED', 'NO_ANSWER', 'PROMISED', 'REFUSED', 'WRONG_NUMBER') NOT NULL,
    `note` VARCHAR(500) NULL,
    `promiseDate` DATE NULL,
    `invoiceId` VARCHAR(30) NULL,
    `promiseRemindedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `customer_contacts_customerId_createdAt_idx`(`customerId`, `createdAt`),
    INDEX `customer_contacts_promiseDate_idx`(`promiseDate`),
    INDEX `customer_contacts_staffId_createdAt_idx`(`staffId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `renewal_requests` (
    `id` VARCHAR(191) NOT NULL,
    `customerId` VARCHAR(191) NOT NULL,
    `status` ENUM('OPEN', 'SCHEDULED', 'RENEWED', 'CLOSED') NOT NULL DEFAULT 'OPEN',
    `note` VARCHAR(500) NULL,
    `staffNote` VARCHAR(500) NULL,
    `scheduledFor` DATETIME(3) NULL,
    `expiresAtWhenAsked` DATETIME(3) NULL,
    `handledById` VARCHAR(30) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `closedAt` DATETIME(3) NULL,

    INDEX `renewal_requests_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `renewal_requests_customerId_idx`(`customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `targets` (
    `id` VARCHAR(191) NOT NULL,
    `scope` ENUM('ISP', 'BRANCH', 'RESELLER', 'STAFF') NOT NULL,
    `refId` VARCHAR(30) NOT NULL DEFAULT '',
    `period` VARCHAR(12) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `updatedById` VARCHAR(30) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `targets_scope_refId_period_key`(`scope`, `refId`, `period`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `money_changes` (
    `id` VARCHAR(191) NOT NULL,
    `kind` ENUM('CREDIT_GIVEN', 'CREDIT_SUSPENDED', 'PAYMENT_VOID', 'INVOICE_VOID', 'MANUAL_INVOICE', 'EXPIRY_SET', 'WALLET_TOPUP', 'WALLET_ADJUST') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `staffId` VARCHAR(30) NULL,
    `customerId` VARCHAR(30) NULL,
    `resellerId` VARCHAR(30) NULL,
    `detail` VARCHAR(500) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `money_changes_createdAt_idx`(`createdAt`),
    INDEX `money_changes_staffId_createdAt_idx`(`staffId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `customers_branchId_idx` ON `customers`(`branchId`);

-- CreateIndex
CREATE INDEX `invoices_creditGivenAt_idx` ON `invoices`(`creditGivenAt`);

-- CreateIndex
CREATE INDEX `payments_receivedById_completedAt_idx` ON `payments`(`receivedById`, `completedAt`);

-- CreateIndex
CREATE INDEX `radpostauth_authdate_idx` ON `radpostauth`(`authdate`);

-- CreateIndex
CREATE INDEX `radpostauth_callingstationid_idx` ON `radpostauth`(`callingstationid`);

-- AddForeignKey
ALTER TABLE `staff` ADD CONSTRAINT `staff_branchId_fkey` FOREIGN KEY (`branchId`) REFERENCES `branches`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customers` ADD CONSTRAINT `customers_branchId_fkey` FOREIGN KEY (`branchId`) REFERENCES `branches`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_contacts` ADD CONSTRAINT `customer_contacts_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `renewal_requests` ADD CONSTRAINT `renewal_requests_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

