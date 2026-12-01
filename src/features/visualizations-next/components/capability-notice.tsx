import { AlertTriangleIcon, CircleXIcon, InfoIcon } from "lucide-react";
import { getCapabilityCopy } from "@/features/visualizations-next/capabilities";
import type { CapabilityIssue } from "@/features/visualizations-next/contracts";
import { Card, CardContent, CardHeader, CardTitle } from "@/features/visualizations-next/ui/card";

export type CapabilityNoticeProps = { issue: CapabilityIssue; announce?: boolean };

export function CapabilityNotice({ issue, announce = true }: CapabilityNoticeProps) {
  const copy = getCapabilityCopy(issue.code);
  const Icon = issue.status === "error" ? CircleXIcon : issue.status === "unavailable" ? AlertTriangleIcon : InfoIcon;

  return (
    <Card
      role={announce ? (issue.status === "error" ? "alert" : "status") : undefined}
      aria-live={announce ? (issue.status === "error" ? "assertive" : "polite") : undefined}
      className="gap-3 border-dashed shadow-none"
      data-capability-code={issue.code}
    >
      <CardHeader className="grid grid-cols-[auto_1fr] items-center gap-x-3 px-4">
        <Icon className="size-5 text-muted-foreground" aria-hidden="true" />
        <CardTitle><h3>{copy.title}</h3></CardTitle>
      </CardHeader>
      <CardContent className="px-4 text-sm text-muted-foreground">
        <p>{copy.description}</p>
        <p className="mt-2"><span className="font-medium text-foreground">Next action:</span> {copy.nextAction}</p>
        {issue.status === "error" && issue.retryable ? <p className="mt-2">You can retry this request.</p> : null}
      </CardContent>
    </Card>
  );
}
