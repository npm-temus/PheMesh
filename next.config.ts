import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

function buildSecurityHeaders(isDev: boolean) {
  const contentSecurityPolicy = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ...(!isDev
      ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
      : []),
    { key: "Content-Security-Policy", value: contentSecurityPolicy },
  ];
}

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // PheWeb2 clients use trailing-slash collection URLs. Let Proxy preserve
  // those API forms while keeping the existing canonical URLs elsewhere.
  skipTrailingSlashRedirect: true,
  /* @vercel/nft cannot statically resolve the cwd-built paths the PheWeb reader
     uses, so without this it globs the whole data tree into every route trace.
     `data/` is 3.5 GB and is MOUNTED beside the build at runtime, never bundled
     — see PHEWEB_DATA_DIR in .env.example. */
  outputFileTracingIncludes: {
    "/api/variants/compare": ["./src/lib/genomics/chains/*.chain.gz"],
    "/api/variants/coloc": ["./src/lib/genomics/chains/*.chain.gz"],
    "/variants/compare": ["./src/lib/genomics/chains/*.chain.gz"],
  },
  outputFileTracingExcludes: {
    "/*": ["./benchmarks/**/*", "./content/**/*", "./data/**/*", "./docs/**/*", "./scripts/**/*", "./site/**/*", "./tools/**/*", "./.next/cache/pheweb-scans/**/*"],
  },
  turbopack: { root: __dirname },
  /**
   * `/pheno/[trait]/[ancestry]` was a second phenotype page that re-rendered the
   * same Manhattan and QQ as `/pheno/[trait]`. The two are now one page and the
   * stratum is a search param, so the old shape is a permanent redirect.
   *
   * A config redirect, not `redirect()` in a page. Two reasons, both from the
   * Next 16 docs: query values pass through automatically here
   * (`05-config/01-next-config-js/redirects.md:43-55`) where `redirect()` takes
   * a literal path and would drop `?focus=`
   * (`04-functions/redirect.md:26-29`); and config redirects run BEFORE Proxy
   * (`03-file-conventions/proxy.md:204-215`).
   */
  async redirects() {
    return [
      {
        source: "/pheno/:trait/:ancestry",
        destination: "/pheno/:trait?ancestry=:ancestry",
        permanent: true,
      },
      {
        source: "/datasets/:dataset/pheno/:trait/:ancestry",
        destination: "/datasets/:dataset/pheno/:trait?ancestry=:ancestry",
        permanent: true,
      },
    ];
  },
};

export default function config(phase: string): NextConfig {
  const isDev = phase === PHASE_DEVELOPMENT_SERVER;
  const securityHeaders = buildSecurityHeaders(isDev);
  return {
    ...nextConfig,
    async headers() {
      return [
        {
          source: "/:path*",
          headers: securityHeaders,
        },
      ];
    },
  };
}
