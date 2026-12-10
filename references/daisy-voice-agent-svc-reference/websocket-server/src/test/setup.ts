process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test/test';
process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
process.env.SECURE_URL ??= 'https://pay.test.dextr';
process.env.STRIPE_PAYMENT_LINK_URL ??= 'https://checkout.stripe.com/c/pay';
process.env.ENCRYPTION_SECRET ??= 'test-encryption-secret';
// The email service needs a sender when it is imported; tests stub its sends.
process.env.SES_FROM_EMAIL ??= 'noreply@test.dextr';
