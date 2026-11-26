// Tests must never reach a real provider or a developer's own database.
delete process.env.PROVIDER_B_BASE_URL;
process.env.TZ = 'UTC';
process.env.NODE_ENV = 'test';
