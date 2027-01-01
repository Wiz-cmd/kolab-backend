import { PrismaClient, Role, DealStatus, PaymentStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import {
  DEMO_USERS,
  DEMO_POSTS,
  DEMO_COMMENT_TEXTS,
  DEMO_HOTSPOTS,
  DEMO_DEALS,
  DEMO_CHATS,
  DEMO_NOTIFICATIONS,
} from './demo-content';

const prisma = new PrismaClient();

const PROVINCES = [
  'Gauteng',
  'Western Cape',
  'KwaZulu-Natal',
  'Eastern Cape',
  'Free State',
  'Limpopo',
  'Mpumalanga',
  'North West',
  'Northern Cape',
];

const HOTSPOTS = [
  { name: 'Maboneng Precinct', category: 'urban', province: 'Gauteng', city: 'Johannesburg', latitude: -26.2057, longitude: 28.0495 },
  { name: 'Kruger National Park', category: 'nature', province: 'Mpumalanga', city: 'Skukuza', latitude: -24.9951, longitude: 31.5862 },
  { name: 'Table Mountain', category: 'nature', province: 'Western Cape', city: 'Cape Town', latitude: -33.9648, longitude: 18.4098 },
  { name: 'The Neighbourgoods Market', category: 'lifestyle', province: 'Gauteng', city: 'Johannesburg', latitude: -26.2041, longitude: 28.0473 },
  { name: 'Umhlanga Beach', category: 'beach', province: 'KwaZulu-Natal', city: 'Durban', latitude: -29.7255, longitude: 31.0845 },
  { name: 'V&A Waterfront', category: 'urban', province: 'Western Cape', city: 'Cape Town', latitude: -33.9040, longitude: 18.4189 },
];

async function main() {
  const month = new Date().toISOString().slice(0, 7);

  console.log('Seeding provinces...');
  for (const province of PROVINCES) {
    await prisma.provinceStats.upsert({
      where: { province_month: { province, month } },
      create: { province, month, checkIns: 0, postsCount: 0, dealsCount: 0, score: 0 },
      update: {},
    });
  }

  console.log('Seeding hotspots...');
  for (const h of HOTSPOTS) {
    await prisma.hotspot.upsert({
      where: { id: `seed-${h.name.replace(/\s+/g, '-').toLowerCase()}` },
      create: { id: `seed-${h.name.replace(/\s+/g, '-').toLowerCase()}`, ...h },
      update: {},
    });
  }

  console.log('Seeding demo users...');
  const passwordHash = await bcrypt.hash('Password123!', 12);
  const demoUsers = [
    { email: 'brand@kolab.co.za', name: 'Demo Brand', role: Role.BRAND as Role, location: 'Johannesburg' },
    { email: 'model@kolab.co.za', name: 'Demo Model', role: Role.MODEL as Role, location: 'Cape Town' },
    { email: 'admin@kolab.co.za', name: 'Demo Admin', role: Role.ADMIN as Role, location: 'Johannesburg' },
  ];
  for (const u of demoUsers) {
    await prisma.user.upsert({
      where: { email: u.email },
      create: { ...u, passwordHash, isEmailVerified: true },
      update: {},
    });
  }

  console.log('Seeding CAPTCHA config...');
  await prisma.captchaConfig.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      passwordFailureThreshold: 3,
      otpFailureThreshold: 5,
      provider: 'none',
      enabled: false,
    },
    update: {},
  });

  console.log('Seeding live-demo community (44 creators, 42 Frames, 16 places, 12 deals)...');

  // Deterministic IDs make repeated `npm run seed` calls idempotent.
  for (const u of DEMO_USERS) {
    await prisma.user.upsert({
      where: { id: u.id },
      create: {
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role as Role,
        location: u.location,
        bio: `${u.bio} | ${u.category}`,
        avatarUrl: u.avatar,
        coverUrl: u.image,
        rate: u.rate,
        isVerified: u.verified,
        followersCount: parseInt(u.followers.replace(/[^\d]/g, ''), 10) || 0,
        collabsCount: u.collabsCount,
        isEmailVerified: true,
        passwordHash,
      },
      update: {},
    });
    for (let k = 0; k < 4; k++) {
      const pi = `demo-pi-${u.id}-${k + 1}`;
      const demoNum = (((u.id.charCodeAt(u.id.length - 1) || 1) * 3 + k * 7) % 48) + 1;
      await prisma.portfolioItem.upsert({
        where: { id: pi },
        create: { id: pi, userId: u.id, imageUrl: `/demo/demo_${String(demoNum).padStart(2, '0')}.jpg` },
        update: {},
      });
    }
  }

  const APP_BASE = process.env.APP_BASE_URL || '';
  const assetUrl = (path: string) => (path.startsWith('http') ? path : `${APP_BASE}${path}`);

  for (const h of DEMO_HOTSPOTS) {
    await prisma.hotspot.upsert({
      where: { id: h.id },
      create: {
        id: h.id,
        name: h.name,
        description: h.tip,
        category: h.category.toLowerCase().replace(/[^a-z]+/g, '-'),
        province: h.province,
        city: h.location.split(',')[0].trim(),
        latitude: h.latitude,
        longitude: h.longitude,
        imageUrl: assetUrl(h.image),
        rating: h.rating,
        reviewCount: Math.round(h.checkIns / 12),
        checkInsCount: h.checkIns,
      },
      update: {},
    });
  }

  for (let i = 0; i < DEMO_POSTS.length; i++) {
    const p = DEMO_POSTS[i];
    const tags = (p.caption.match(/#[\w]+/g) || []).map((t) => t.replace('#', '').toLowerCase());
    await prisma.post.upsert({
      where: { id: p.id },
      create: {
        id: p.id,
        authorId: p.authorId,
        description: p.caption,
        imageUrl: assetUrl(p.image),
        location: p.location,
        likesCount: p.likes,
        viewsCount: p.views,
        filter: p.filter,
        isStudioOrGear: i % 7 === 0,
        category: tags[0] || 'lifestyle',
        tags,
        createdAt: new Date(p.createdAt),
      },
      update: {},
    });
    for (let j = 0; j < 6; j++) {
      const cid = `demo-c-${i + 1}-${j + 1}`;
      const author = DEMO_USERS[(i * 3 + j * 5) % DEMO_USERS.length];
      await prisma.comment.upsert({
        where: { id: cid },
        create: {
          id: cid,
          postId: p.id,
          authorId: author.id,
          content: DEMO_COMMENT_TEXTS[(i * 7 + j * 11) % DEMO_COMMENT_TEXTS.length],
        },
        update: {},
      });
    }
  }

  for (const d of DEMO_DEALS) {
    const fee = Math.round(d.amount * 0.1 * 100) / 100;
    await prisma.deal.upsert({
      where: { id: d.id },
      create: {
        id: d.id,
        brandId: d.brandId,
        creatorId: d.creatorId,
        title: d.campaign,
        description: `${d.brand} x Kolab creator collaboration`,
        amount: d.amount,
        platformFee: fee,
        creatorAmount: d.amount - fee,
        status: d.status as DealStatus,
        paymentStatus: d.paymentStatus as PaymentStatus,
      },
      update: {},
    });
    const thread = DEMO_CHATS[d.id] || [];
    for (let m = 0; m < thread.length; m++) {
      await prisma.message.upsert({
        where: { id: `demo-m-${d.id}-${m + 1}` },
        create: {
          id: `demo-m-${d.id}-${m + 1}`,
          dealId: d.id,
          senderId: m % 2 === 0 ? d.brandId : d.creatorId,
          content: thread[m],
          isRead: true,
        },
        update: {},
      });
    }
  }

  for (let i = 0; i < DEMO_NOTIFICATIONS.length; i++) {
    const n = DEMO_NOTIFICATIONS[i];
    await prisma.notification.upsert({
      where: { id: `demo-n-${i + 1}` },
      create: {
        id: `demo-n-${i + 1}`,
        userId: DEMO_USERS[i % 40].id,
        type: n.type.toLowerCase(),
        title: n.title,
        body: n.message,
      },
      update: {},
    });
  }

  const provinceTotals: Record<string, number> = {
    Gauteng: 48219,
    'Western Cape': 37640,
    'KwaZulu-Natal': 28950,
    'Eastern Cape': 16420,
    'Northern Cape': 14280,
    'Free State': 9860,
    Mpumalanga: 8420,
    Limpopo: 6790,
    'North West': 5340,
  };
  for (const [province, checkIns] of Object.entries(provinceTotals)) {
    await prisma.provinceStats.updateMany({
      where: { province, month },
      data: {
        checkIns,
        postsCount: Math.round(checkIns / 18),
        dealsCount: Math.round(checkIns / 42),
        score: checkIns * 10,
      },
    });
  }

  console.log('Seed complete 🎉');
  console.log('Demo logins (password: Password123!):');
  for (const u of demoUsers) console.log(`  ${u.email}  (${u.role})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
