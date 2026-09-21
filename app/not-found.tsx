import { ActionLink, EmptyState } from "./components/ui";
export default function NotFound() {
  return (
    <div className="panel">
      <EmptyState
        icon="search"
        title="This page could not be found"
        action={<ActionLink href="/">Back to the workspace</ActionLink>}
      >
        Choose a workspace page from the navigation to continue.
      </EmptyState>
    </div>
  );
}
