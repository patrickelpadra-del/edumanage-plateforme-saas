const base = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://edumanage_owner@localhost:5544/postgres';
const appPassword = new URL(process.env.DATABASE_URL ?? 'postgres://edumanage_app:test@localhost/x').password;

export const TEMPLATE = 'edumanage_vitest_template';
export function adminUrl(database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.href;
}
export function appUrl(database: string): string {
  const url = new URL(adminUrl(database));
  url.username = 'edumanage_app';
  url.password = appPassword;
  return url.href;
}
