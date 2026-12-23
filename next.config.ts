import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-DNS-Prefetch-Control", value: "on" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // enforced: no plugins, no redirecting the base URL, no framing, forms only to this site
  { key: "Content-Security-Policy", value: "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'" },
  // watched, not yet enforced: tighten once the reports are clean
  { key: "Content-Security-Policy-Report-Only", value: "default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://connect.facebook.net https://www.googleadservices.com https://googleads.g.doubleclick.net https://cdn.jsdelivr.net; worker-src 'self' blob:; frame-src https://td.doubleclick.net https://www.googletagmanager.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' https://zgumxpnsestwzmztagbr.supabase.co; connect-src 'self' https://zgumxpnsestwzmztagbr.supabase.co wss://zgumxpnsestwzmztagbr.supabase.co https://*.google-analytics.com https://www.google.com https://www.facebook.com https://*.doubleclick.net https://www.googleadservices.com https://cdn.jsdelivr.net; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; report-uri /api/csp-report" },
];

const nextConfig: NextConfig = {
  images: {
    // Serve images straight from Supabase Storage instead of Vercel's image
    // optimizer. The optimizer hit its monthly quota (402 Payment Required),
    // which broke every not-yet-cached thumbnail. Uploads are already
    // compressed (<=1MB, 1920px) via MediaUploader, so raw delivery is fine.
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "zgumxpnsestwzmztagbr.supabase.co",
        pathname: "/storage/**",
      },
    ],
  },
  // The old admin portal is retired: its addresses (bookmarks) open the new console instead.
  // Only owner management still lives there, at /admin/owners.
  async redirects() {
    return [
      { source: "/admin", destination: "/crm/activity", permanent: false },
      { source: "/admin/bookings/:path*", destination: "/crm/reservations", permanent: false },
      { source: "/admin/properties/:path*", destination: "/crm/properties", permanent: false },
      { source: "/admin/:page(admins|caretakers|operators|settings)/:path*", destination: "/crm/settings", permanent: false },
      // the old call-operator screen is retired too (no operators on the team)
      { source: "/operator/:path*", destination: "/crm/today", permanent: false },
      // ONE way to find a room (owner, 18 Dec 2026): the old property list did not search by dates the
      // way /rooms does, so every old link (menus, bookmarks, Google) opens the date search instead.
      // Area and dates come along; budget/standard/luxury filters are dropped (every room is affordable).
      { source: "/properties", has: [{ type: "query", key: "check_in", value: "(?<ci>\\d{4}-\\d{2}-\\d{2})" }, { type: "query", key: "check_out", value: "(?<co>\\d{4}-\\d{2}-\\d{2})" }], destination: "/rooms?in=:ci&out=:co", permanent: false },
      { source: "/properties", destination: "/rooms", permanent: false },
      // the pay-online ad page is now the home page (owner, 22 Dec 2026); the ad's own tags come along
      { source: "/lp", destination: "/", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
