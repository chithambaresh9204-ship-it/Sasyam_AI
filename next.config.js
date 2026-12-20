/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    instrumentationHook: true,
    serverComponentsExternalPackages: ['sqlite3', 'bcryptjs', 'pg', 'web-push']
  }
};

module.exports = nextConfig;

