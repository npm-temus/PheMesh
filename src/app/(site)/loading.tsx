import { Skeleton } from "@/components/ui/Skeleton";

export default function Loading() {
  return (
    <Skeleton label="Loading page…" className="app-container py-8">
      <div className="h-4 w-48 bg-muted mb-6 rounded" />
      <div className="h-8 w-64 bg-muted mb-2 rounded" />
      <div className="h-4 w-80 bg-muted mb-8 rounded" />
      <div className="h-64 w-full bg-muted rounded" />
    </Skeleton>
  );
}
