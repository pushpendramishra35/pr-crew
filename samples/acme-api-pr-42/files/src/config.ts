export const config = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://localhost:5432/acme',
  jwtSecret: process.env.JWT_SECRET ?? 'acme-dev-secret',
  avatarMaxBytes: 5 * 1024 * 1024,
};
