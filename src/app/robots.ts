import type { MetadataRoute } from "next";

/**
 * Prevent automated search-engine and AI crawlers from issuing high-volume
 * live variant/search queries against upstream federated academic portals
 * while keeping landing and attribution pages indexable.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/about", "/about/all"],
        disallow: [
          "/api/",
          "/search",
          "/variants/",
          "/compare",
          "/datasets/*/variant/",
          "/datasets/*/gene/",
          "/datasets/*/region/",
          "/datasets/*/pheno/",
        ],
      },
    ],
  };
}
