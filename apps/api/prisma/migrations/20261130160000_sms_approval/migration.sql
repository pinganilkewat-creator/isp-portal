-- AlterTable
ALTER TABLE `sms_messages` MODIFY `status` ENUM('SENT', 'FAILED', 'SKIPPED', 'PENDING', 'DISCARDED') NOT NULL;

