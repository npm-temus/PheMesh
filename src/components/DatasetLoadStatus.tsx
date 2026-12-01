"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

type LoadStatus = { failed: boolean; checkedAt: number };
type DatasetLoads = Record<string, LoadStatus>;
const DatasetLoadContext = createContext<{
  loads: DatasetLoads;
  report: (datasetId: string, status: LoadStatus) => void;
}>({ loads: {}, report: () => {} });

/** Observed page loads in this visit, rather than a claim about every endpoint's health. */
export function DatasetLoadStatusProvider({ children }: { children: ReactNode }) {
  const [loads, setLoads] = useState<DatasetLoads>({});
  const report = useCallback((datasetId: string, status: LoadStatus) => {
    setLoads((previous) => {
      if (previous[datasetId] && previous[datasetId].checkedAt >= status.checkedAt) return previous;
      return { ...previous, [datasetId]: status };
    });
  }, []);
  const value = useMemo(() => ({ loads, report }), [loads, report]);
  return <DatasetLoadContext.Provider value={value}>{children}</DatasetLoadContext.Provider>;
}

export function useDatasetLoads() {
  return useContext(DatasetLoadContext).loads;
}

export function DatasetLoadStatus({ datasetId, failed, checkedAt }: LoadStatus & { datasetId: string }) {
  const { report } = useContext(DatasetLoadContext);
  useEffect(() => {
    report(datasetId, { failed, checkedAt });
  }, [datasetId, failed, checkedAt, report]);
  return null;
}
