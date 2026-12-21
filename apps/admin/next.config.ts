import type { NextConfig } from 'next';

/**
 * The browser talks to this app only; /api/v1/* is passed on to the API (API_URL), so there is no cross-site request and no CORS to configure.
 * The API address is a server-side setting, not baked into the browser build.
 */
const config: NextConfig = {
  transpilePackages: ['@crm/shared'],
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${process.env.API_URL ?? 'http://127.0.0.1:8787'}/api/v1/:path*` }];
  },
  poweredByHeader: false,
  // The production build skips the test files: one of them starts the sign-in stand-in from ../../scripts, which needs the API's packages (not installed when only the admin app is deployed).
  // `npm run typecheck` still checks them.
  typescript: { tsconfigPath: 'tsconfig.build.json' },
};
export default config;
