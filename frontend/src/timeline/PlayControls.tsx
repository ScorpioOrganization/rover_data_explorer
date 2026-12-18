// Play and pause, the playback speed and the playhead time, in the timeline bar.
import { useTranslation } from "react-i18next";
import { PLAYBACK_SPEEDS, useTimeStore, type TimeState } from "../app/stores/timeStore";
import { IconButton, Select } from "../app/ui";
import { formatTime } from "../model/time";

type Speed = TimeState["speed"];

/**
 * Play / pause, speed 1x to 60x and the playhead time in the time mode of the store; since start
 * counts from `startNs` (the recorded start, ctx.startNs).
 */
export function PlayControls(p: { startNs: number }) {
  const { t } = useTranslation();
  const playing = useTimeStore((s) => s.playing);
  const speed = useTimeStore((s) => s.speed);
  const playheadNs = useTimeStore((s) => s.playheadNs);
  const mode = useTimeStore((s) => s.timeMode);
  const utc = useTimeStore((s) => s.utc);
  const time = useTimeStore.getState;

  const options = PLAYBACK_SPEEDS.map((s) => ({
    value: String(s),
    label: t("timeline.speedOption", { speed: s }),
  }));
  const label =
    playheadNs === null ? t("timeline.noPlayhead") : formatTime(playheadNs, mode, p.startNs, utc);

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
      <span
        className="rde-timeline-playhead-time"
        data-testid="playhead-time"
        title={t("timeline.playhead")}
      >
        {label}
      </span>
    </div>
  );
}
