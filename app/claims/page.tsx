import { PageHead, ActionLink } from "../components/ui";
import { RecordPicker } from "../components/RecordPicker";
export default function ClaimsPage() {
  return (
    <>
      <PageHead
        eyebrow="Knowledge already in Geo"
        title="The claim library"
        description="Choose an existing claim to check its evidence, revisit its context, or propose an improvement."
        action={<ActionLink href="/fact-check">Write a claim</ActionLink>}
      />
      <RecordPicker kind="claim" library />
    </>
  );
}
