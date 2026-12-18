import { useEffect } from "react";
import { closeBuilderDialog, useBuilderDialogs } from "./dialogs";
import { TemplateDialog } from "./templates/TemplateDialog";
import { useWorkspaceLoaded } from "../app/persistence/loadState";
import { GuidedSetupDialog } from "./wizard/GuidedSetupDialog";

/**
 * The guided setup and the template dialog of a workspace; they close when it goes. They are
 * ready once the saved workspace has loaded, which replaces the views of before.
 */
export function BuilderDialogs({ sessionKey }: { sessionKey: string }) {
  const loaded = useWorkspaceLoaded(sessionKey);
  const open = useBuilderDialogs((s) => s.open);
  useEffect(() => {
    if (!loaded) return;
    useBuilderDialogs.setState({ ready: true, open: null });
    return () => useBuilderDialogs.setState({ ready: false, open: null });
  }, [loaded]);
  return (
    <>
      <GuidedSetupDialog open={open === "guided"} onClose={closeBuilderDialog} />
      <TemplateDialog open={open === "template"} onClose={closeBuilderDialog} />
    </>
  );
}
