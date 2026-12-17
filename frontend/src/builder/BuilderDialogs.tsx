import { useEffect } from "react";
import { closeBuilderDialog, useBuilderDialogs } from "./dialogs";
import { TemplateDialog } from "./templates/TemplateDialog";
import { GuidedSetupDialog } from "./wizard/GuidedSetupDialog";

/** The guided setup and the template dialog of a workspace; they close when it goes. */
export function BuilderDialogs() {
  const open = useBuilderDialogs((s) => s.open);
  useEffect(() => {
    useBuilderDialogs.setState({ ready: true, open: null });
    return () => useBuilderDialogs.setState({ ready: false, open: null });
  }, []);
  return (
    <>
      <GuidedSetupDialog open={open === "guided"} onClose={closeBuilderDialog} />
      <TemplateDialog open={open === "template"} onClose={closeBuilderDialog} />
    </>
  );
}
