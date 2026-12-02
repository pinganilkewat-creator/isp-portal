-- AlterTable
ALTER TABLE `customer_contacts` ADD COLUMN `promiseAmount` DECIMAL(12, 2) NULL,
    ADD COLUMN `promiseCancelledAt` DATETIME(3) NULL;
