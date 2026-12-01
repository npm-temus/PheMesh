"use client";

import dynamic from "next/dynamic";

export const LazyQqWorkspace = dynamic(() =>
  import("@/features/visualizations-next/phenotype/qq/qq-workspace").then((mod) => mod.QqWorkspace),
);
