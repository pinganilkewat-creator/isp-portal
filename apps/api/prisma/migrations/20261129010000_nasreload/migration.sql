-- FreeRADIUS 3.2 Simultaneous-Use query joins this table (router reload times).
CREATE TABLE `nasreload` (
    `nasipaddress` VARCHAR(15) NOT NULL,
    `reloadtime` DATETIME(0) NOT NULL,

    PRIMARY KEY (`nasipaddress`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
