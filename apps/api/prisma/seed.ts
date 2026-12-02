import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { DEFAULT_OPTICAL_THRESHOLDS } from '@isp/shared';

const prisma = new PrismaClient();

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return v;
}

async function main() {
  const adminEmail = required('SEED_ADMIN_EMAIL').toLowerCase();
  const adminPassword = required('SEED_ADMIN_PASSWORD');

  const admin = await prisma.staff.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      name: 'Super Admin',
      role: 'SUPER_ADMIN',
      passwordHash: await bcrypt.hash(adminPassword, 12),
    },
  });
  console.log(`Super admin ready: ${admin.email}`);

  await prisma.setting.upsert({
    where: { key: 'optical.thresholds' },
    update: {},
    create: { key: 'optical.thresholds', value: { ...DEFAULT_OPTICAL_THRESHOLDS } },
  });
  console.log('Default optical thresholds saved');

  const demoPassword = process.env.SEED_DEMO_CUSTOMER_PASSWORD;
  if (demoPassword) {
    const customer = await prisma.customer.upsert({
      where: { pppoeUsername: 'demo.customer' },
      update: {},
      create: {
        code: 'C000001',
        fullName: 'Demo Customer',
        phone: '9800000000',
        pppoeUsername: 'demo.customer',
        portalPasswordHash: await bcrypt.hash(demoPassword, 12),
      },
    });
    console.log(`Demo customer ready: ${customer.pppoeUsername}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
