-- DEVELOPMENT ONLY.
-- `prisma migrate dev` creates a temporary "shadow" database, so the app user
-- needs CREATE/DROP on other databases. In production, grant only what the
-- app needs on the `isp` database and run `prisma migrate deploy` instead.
GRANT ALL PRIVILEGES ON *.* TO 'isp'@'%';
FLUSH PRIVILEGES;
