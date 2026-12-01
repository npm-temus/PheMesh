/**
 * The copy and code every data route shows when its data could not be loaded
 * (`loadAssociationPageData`'s `association_data_unavailable`).
 */
export function AssociationDataUnavailableMessage() {
  return (
    <>
      <p className="text-sm text-caution">
        Association data is temporarily unavailable. Please retry.
      </p>
      <p className="mt-2 font-mono text-xs text-muted-foreground">
        association_data_unavailable
      </p>
    </>
  );
}

export function AssociationDataUnavailable() {
  return (
    <div
      role="alert"
      className="rounded-md border border-[#e2e4e8] bg-white p-8 text-center"
    >
      <AssociationDataUnavailableMessage />
    </div>
  );
}
