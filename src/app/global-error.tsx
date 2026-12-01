"use client";

import { useEffect } from "react";
import { describeBoundaryError } from "@/lib/boundary-error";

/**
 * Global error boundary catching failures in `RootLayout` itself. Because it
 * replaces the root document and global stylesheets are not loaded, it renders
 * its own `<html>`, `<head>`, `<body>`, `<title>`, and inline light-theme styles.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const { message, digest } = describeBoundaryError(error);

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Something went wrong · PheMesh</title>
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          backgroundColor: "#fafbff",
          color: "#2d2d2d",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
          WebkitFontSmoothing: "antialiased",
        }}
      >
        <main
          style={{
            maxWidth: "1400px",
            margin: "0 auto",
            padding: "4rem 1.5rem",
          }}
        >
          <div
            style={{
              maxWidth: "36rem",
              borderRadius: "6px",
              border: "1px solid #e2e4e8",
              backgroundColor: "#ffffff",
              padding: "1.5rem",
            }}
          >
            <p
              style={{
                margin: 0,
                fontSize: "0.75rem",
                fontWeight: 700,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                color: "#dc2626",
              }}
            >
              Error
            </p>
            <h1
              style={{
                margin: "0.25rem 0 0",
                fontSize: "1.5rem",
                fontWeight: 700,
                lineHeight: 1.2,
                color: "#2d2d2d",
              }}
            >
              Something went wrong
            </h1>
            <p
              style={{
                margin: "0.5rem 0 0",
                fontSize: "0.875rem",
                lineHeight: 1.5,
                color: "#4b5563",
                overflowWrap: "anywhere",
              }}
            >
              {message}
            </p>
            {digest ? (
              <p
                style={{
                  margin: "0.5rem 0 0",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                  fontSize: "0.75rem",
                  color: "#6b7280",
                }}
              >
                Reference: {digest}
              </p>
            ) : null}
            <div
              style={{
                marginTop: "1.5rem",
                paddingTop: "1.5rem",
                borderTop: "1px solid #e2e4e8",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "0.75rem",
              }}
            >
              <button
                type="button"
                onClick={() => retry()}
                style={{
                  minHeight: "44px",
                  padding: "0 1rem",
                  borderRadius: "6px",
                  border: "1px solid #e2e4e8",
                  backgroundColor: "#fafbff",
                  color: "#2d2d2d",
                  fontSize: "0.875rem",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Try again
              </button>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- Root error recovery must reload the document cleanly. */}
              <a
                href="/"
                style={{
                  display: "inline-flex",
                  minHeight: "44px",
                  alignItems: "center",
                  padding: "0 1rem",
                  borderRadius: "6px",
                  border: "1px solid #e2e4e8",
                  backgroundColor: "#ffffff",
                  color: "#2d2d2d",
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  letterSpacing: "0.05em",
                  textTransform: "uppercase",
                  textDecoration: "none",
                }}
              >
                Back to home
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
