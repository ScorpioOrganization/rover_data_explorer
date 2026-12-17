import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { hasSeenTour, markTourSeen } from "../../help/firstRun";
import { useHelpStore } from "../../help/store";
import { cancelSampleAndTour, openSampleAndTour, useSampleStarting } from "../sample";
import { Button, HelpPopover } from "../ui";

/**
 * Greets a new user above the session list until the tour was taken or skipped (per browser). It
 * offers the tour in the sample session, or here when there is no sample.
 */
export function WelcomeCard(p: { hasSample: boolean }) {
  const { t } = useTranslation();
  const titleId = useId();
  const [skipped, setSkipped] = useState(false);
  // renders again when the tour ends
  const touring = useHelpStore((s) => s.tourStep !== null);
  const starting = useSampleStarting();
  if (skipped || touring || hasSeenTour()) return null;
  return (
    <section className="rde-welcome" aria-labelledby={titleId}>
      <h2 id={titleId}>{t("start.welcome.title")}</h2>
      <p>{t("start.welcome.body")}</p>
      {p.hasSample && (
        <p>
          <span className="rde-badge">{t("sessions.badge.synthetic")}</span>{" "}
          {t("start.welcome.sample")}
        </p>
      )}
      {starting && <p role="status">{t("start.welcome.preparing")}</p>}
      <div className="rde-welcome-actions">
        <Button variant="primary" disabled={starting} onClick={() => void openSampleAndTour()}>
          {p.hasSample ? t("start.welcome.openSample") : t("start.tour")}
        </Button>
        <Button
          onClick={() => {
            cancelSampleAndTour();
            markTourSeen();
            setSkipped(true);
          }}
        >
          {t("start.welcome.skip")}
        </Button>
        <HelpPopover topic="help.tour" />
      </div>
    </section>
  );
}
