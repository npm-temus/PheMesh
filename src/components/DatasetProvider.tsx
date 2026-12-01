"use client";

import { createContext, useContext, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { DatasetLoadStatusProvider } from "./DatasetLoadStatus";
import {
  datasetFromPathname,
  LOCAL_DATASET,
  type Dataset,
  datasetGroupLabel,
} from "@/lib/datasets";

const DatasetContext = createContext<Dataset>(LOCAL_DATASET);

const LocalDatasetContext = createContext<Dataset>(LOCAL_DATASET);

const LocalDatasetAvailableContext = createContext<boolean>(true);

export function DatasetProvider({
  children,
  localDataset = LOCAL_DATASET,
  localAvailable = true,
}: {
  children: ReactNode;
  localDataset?: Dataset;
  localAvailable?: boolean;
}) {
  const selected = datasetFromPathname(usePathname());
  const dataset = selected.source === "local" ? localDataset : selected;
  return (
    <LocalDatasetAvailableContext.Provider value={localAvailable}>
      <LocalDatasetContext.Provider value={localDataset}>
        <DatasetContext.Provider value={dataset}>
          <DatasetLoadStatusProvider>{children}</DatasetLoadStatusProvider>
        </DatasetContext.Provider>
      </LocalDatasetContext.Provider>
    </LocalDatasetAvailableContext.Provider>
  );
}

export function useLocalDataset(): Dataset {
  return useContext(LocalDatasetContext);
}

export function useLocalDatasetAvailable(): boolean {
  return useContext(LocalDatasetAvailableContext);
}

export function useDataset(): Dataset {
  return useContext(DatasetContext);
}

export function DatasetBuildValue() {
  return <>{useDataset().genomeBuild ?? "Not reported"}</>;
}

export function DatasetGroupName({ plural = false }: { plural?: boolean }) {
  return <>{datasetGroupLabel(useDataset(), plural)}</>;
}
