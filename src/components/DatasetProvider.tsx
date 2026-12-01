"use client";

import { createContext, useContext, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { DatasetLoadStatusProvider } from "./DatasetLoadStatus";
import {
  datasetFromPathname,
  isAllDatasetsChromePath,
  LOCAL_DATASET,
  type Dataset,
  datasetGroupLabel,
} from "@/lib/datasets";

const DatasetContext = createContext<Dataset>(LOCAL_DATASET);

const LocalDatasetContext = createContext<Dataset>(LOCAL_DATASET);

const LocalDatasetAvailableContext = createContext<boolean>(true);

const DatasetLinkUnscopedContext = createContext<boolean>(false);

export function DatasetProvider({
  children,
  localDataset = LOCAL_DATASET,
  localAvailable = true,
}: {
  children: ReactNode;
  localDataset?: Dataset;
  localAvailable?: boolean;
}) {
  const pathname = usePathname() ?? "";
  const selected = datasetFromPathname(pathname);
  const dataset = selected.source === "local" ? localDataset : selected;
  const linkUnscoped =
    isAllDatasetsChromePath(pathname) || (dataset.source === "local" && !localAvailable);
  return (
    <LocalDatasetAvailableContext.Provider value={localAvailable}>
      <LocalDatasetContext.Provider value={localDataset}>
        <DatasetContext.Provider value={dataset}>
          <DatasetLinkUnscopedContext.Provider value={linkUnscoped}>
            <DatasetLoadStatusProvider>{children}</DatasetLoadStatusProvider>
          </DatasetLinkUnscopedContext.Provider>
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

export function useDatasetLinkUnscoped(): boolean {
  return useContext(DatasetLinkUnscopedContext);
}

export function DatasetBuildValue() {
  return <>{useDataset().genomeBuild ?? "Not reported"}</>;
}

export function DatasetGroupName({ plural = false }: { plural?: boolean }) {
  return <>{datasetGroupLabel(useDataset(), plural)}</>;
}
