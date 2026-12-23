// What a click on a voxel of a 3D view shows. The voxel is one of the drawn map, so the server is
// asked about the time of that map.
import { useQuery } from "@tanstack/react-query";
import type { Table } from "apache-arrow";
import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { Icon } from "../../app/ui/icons";
import { fetchVoxelProbe } from "../../data/api";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { formatTime } from "../../model/time";
import { numCol } from "../../views/common2d/arrow";
import type { OnClick } from "../host/SceneHost";
import type { Vec3 } from "../protocol";
import { useTrack } from "../voxels/useVoxelState";
import { usePick, type Picked, type PickScene } from "./usePick";
import "./tooltip.css";

interface Sample {
  tNs: number;
  distanceM: number;
}

/** The pose of the track closest to `point` (ROS map frame) among those up to `untilNs`. */
function nearestPose(track: Table, point: Vec3, untilNs: number | null): Sample | null {
  const t = numCol(track, "t_ns");
  const columns = [numCol(track, "x"), numCol(track, "y"), numCol(track, "z")];
  let nearest: Sample | null = null;
  for (let i = 0; i < t.length; i++) {
    const tNs = t[i];
    if (typeof tNs !== "number" || (untilNs !== null && tNs > untilNs)) continue;
    const distanceM = Math.hypot(...columns.map((c, a) => (c[i] ?? NaN) - point[a]!));
    if (distanceM < (nearest?.distanceM ?? Infinity)) nearest = { tNs, distanceM };
  }
  return nearest;
}

export function Picking(p: {
  spec: ViewSpec;
  ctx: SchemaContext;
  scene: PickScene;
  onClick: OnClick;
}) {
  const { picked, close } = usePick(p.scene, p.onClick);
  const entry = p.spec.align?.base;
  const { track } = useTrack(p.ctx);
  if (!picked || !entry) return null;
  return <Tooltip entry={entry} ctx={p.ctx} track={track} picked={picked} onClose={close} />;
}

function Tooltip(p: {
  entry: string;
  ctx: SchemaContext;
  track: Table | null;
  picked: Picked;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const sessionKey = useSessionStore((s) => s.key);
  const mode = useTimeStore((s) => s.timeMode);
  const utc = useTimeStore((s) => s.utc);
  const { center, resolution, atNs, mapNs, click } = p.picked;
  const probe = useQuery({
    queryKey: ["voxel-probe", sessionKey, p.entry, String(atNs), center],
    queryFn: ({ signal }) =>
      fetchVoxelProbe(sessionKey as string, p.entry, { t: atNs, point: center }, signal),
    enabled: sessionKey !== null,
    retry: false,
  });

  // the renderer's world is Y up: ROS (x, y, z) is (x, z, -y) there
  const ros: Vec3 = [center[0], -center[2], center[1]];
  const time = (ns: number) => formatTime(ns, mode, p.ctx.startNs, utc);
  const [x, y, z] = ros.map((v) => v.toFixed(2));

  let firstSeen: string | null = null;
  if (probe.data) {
    const { resolution: native, first_seen_ns } = probe.data;
    // probe looks at one voxel of the recorded size, which says nothing of a coarser one
    if (native < resolution * (1 - 1e-6)) firstSeen = t("scene3d.pick.firstSeenCoarse");
    else if (first_seen_ns === null) firstSeen = t("scene3d.pick.firstSeenUnknown");
    else firstSeen = t("scene3d.pick.firstSeen", { time: time(first_seen_ns) });
  }
  const pose = probe.data && p.track ? nearestPose(p.track, ros, mapNs) : null;

  const close = () => {
    // the focus would be lost with the button
    click.surface.focus();
    p.onClose();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };

  return (
    <div
      className="rde-scene3d-pick"
      data-testid="scene3d-pick"
      role="status"
      onKeyDown={onKeyDown}
      // towards the middle of the picture, so it is not cut off at an edge
      style={{
        left: click.x,
        top: click.y,
        transform: `translate(${click.ndc[0] > 0 ? "-100%" : "0"}, ${click.ndc[1] < 0 ? "-100%" : "0"})`,
      }}
    >
      <button
        type="button"
        className="rde-scene3d-pick-close"
        aria-label={t("scene3d.pick.close")}
        onClick={close}
      >
        <Icon name="close" />
      </button>
      <div>{t("scene3d.pick.position", { x, y, z })}</div>
      {probe.isPending && <div>{t("scene3d.pick.loading")}</div>}
      {probe.data && (
        <>
          <div>{firstSeen}</div>
          <div>
            {t("scene3d.pick.resolution", { size: String(Number(resolution.toPrecision(3))) })}
          </div>
          {pose && (
            <div>
              {t("scene3d.pick.pose", {
                time: time(pose.tNs),
                distance: pose.distanceM.toFixed(2),
              })}
            </div>
          )}
          <div>
            {mapNs === null
              ? t("scene3d.pick.mapOfEnd")
              : t("scene3d.pick.mapOf", { time: time(mapNs) })}
          </div>
        </>
      )}
    </div>
  );
}
