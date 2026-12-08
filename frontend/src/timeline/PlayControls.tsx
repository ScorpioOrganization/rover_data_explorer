// Play and pause, the playback speed and the playhead time, in the timeline bar.
import { useTranslation } from "react-i18next";
import { PLAYBACK_SPEEDS, useTimeStore, type TimeState } from "../app/stores/timeStore";
import { IconButton, Select } from "../app/ui";
import { formatTime } from "../model/time";

type Speed = TimeState["speed"];

/** Play / pause, speed 1x to 60x and the playhead time in the axis mode of the timeline. */
export function PlayControls(p: { mode: "clock" | "relative" }) {
  const { t } = useTranslation();
  const playing = useTimeStore((s) => s.playing);
  const speed = useTimeStore((s) => s.speed);
  const playheadNs = useTimeStore((s) => s.playheadNs);
  const session = useTimeStore((s) => s.session);
  const utc = useTimeStore((s) => s.utc);
  const time = useTimeStore.getState;

  const options = PLAYBACK_SPEEDS.map((s) => ({
    value: String(s),
    label: t("timeline.speedOption", { speed: s }),
  }));
  const label =
    playheadNs === null || session === null
      ? t("timeline.noPlayhead")
      : formatTime(playheadNs, p.mode === "relative" ? "since_start" : "clock", session.t0_ns, utc);

  return (
    <div className="rde-timeline-play">
      <IconButton
        icon={playing ? "pause" : "play"}
        label={playing ? t("timeline.pause") : t("timeline.play")}
        onClick={() => time().togglePlay()}
      />
      <Select
        value={String(speed)}
        options={options}
        label={t("timeline.speed")}
        onChange={(v) => time().setSpeed(Number(v) as Speed)}
      />
      <span className="rde-timeline-playhead-time" title={t("timeline.playhead")}>
        {label}
      </span>
    </div>
  );
}
