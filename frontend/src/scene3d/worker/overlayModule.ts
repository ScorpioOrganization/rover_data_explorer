// The driven path, the planned paths and the goals of the 3D scene. The page says which session and
// which time (../overlays/messages.ts); this module fetches them. The driven path is of the whole
// session; goals and planned paths are of the playhead, and none of another time stays for longer
// than SCENE3D_SETTINGS.staleNoteDelayMs.
import type { Table } from "apache-arrow";
import { ApiError, fetchSceneOverlays, fetchScenePose } from "../../data/api";
import type { SceneOverlays } from "../../model/generated/SceneOverlays";
import type { ScenePath } from "../../model/generated/ScenePath";
import { TIME_FIELD } from "../../model/fieldRef";
import { SCENE3D_SETTINGS as SETTINGS } from "../config";
import { GoalMarkers } from "../overlays/markers";
import type { OverlayRequest, OverlayStatus } from "../overlays/messages";
import { drivenLines, plannedLines, Strips } from "../overlays/strips";
import type { Vec3 } from "../protocol";
import type { LineDescription, RendererApi, SceneModule } from "./rendererApi";

const NS_PER_S = 1e9;
const NO_LINES: LineDescription[] = [];

type Source = Extract<OverlayRequest, { type: "source" }>;
type Show = Extract<OverlayRequest, { type: "show" }>;

export function overlayModule(api: RendererApi): SceneModule {
  const overlays = new Overlays(api);
  return { handle: (payload) => overlays.handle(payload as OverlayRequest) };
}

class Overlays {
  private source: Source | null = null;
  private want: Show | null = null;

  private lines: LineDescription[] | null = null;
  private trackWork: AbortController | null = null;
  private trackFailed: string | null = null;

  /** The goals and planned paths in the picture, and of what time. */
  private data: { tNs: number; overlays: SceneOverlays } | null = null;
  private work: AbortController | null = null;
  /** The request the work was begun for. */
  private begun: Show | null = null;
  private failed: string | null = null;
  private staleTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly driven: Strips;
  private readonly planned: Strips;
  private readonly goals: GoalMarkers;
  private told = "";
  /** The lines of each list of planned paths, so that the same paths are not uploaded again. */
  private readonly linesOf = new WeakMap<ScenePath[], LineDescription[]>();

  constructor(private readonly api: RendererApi) {
    this.driven = new Strips(api.renderer);
    this.planned = new Strips(api.renderer);
    this.goals = new GoalMarkers(api);
  }

  handle(request: OverlayRequest): void {
    if (request.type === "show") {
      this.want = request;
      this.update();
      return;
    }
    this.trackWork?.abort();
    this.work?.abort();
    this.trackWork = this.work = null;
    this.lines = this.data = this.want = this.begun = null;
    this.trackFailed = this.failed = null;
    this.source = request.type === "source" ? request : null;
    this.watch();
    this.draw();
  }

  /** Asks for what the last "show" needs and draws what is there. */
  private update(): void {
    const { source, want } = this;
    if (!source || !want) return;
    if (want.showPath && !this.lines && !this.trackWork) this.fetchTrack(source);
    if (want.tNs === null || !(want.showPath || want.showMarkers)) {
      this.work?.abort();
      this.work = null;
      this.data = null;
      this.failed = null;
    } else {
      if (this.work && this.begun && !goesOn(this.begun, want)) {
        this.work.abort();
        this.work = null;
      }
      if (!this.work && this.data?.tNs !== want.tNs) this.fetchOverlays(source, want);
    }
    this.watch();
    this.draw();
  }

  private fetchTrack({ sessionKey, poseEntry, color, window }: Source): void {
    if (poseEntry === null) return;
    const work = new AbortController();
    this.trackWork = work;
    // the time of a pose is in the track, so it is not asked for
    const column = color === null ? null : color === TIME_FIELD ? "t_ns" : "c";
    fetchScenePose(
      sessionKey,
      {
        entry: poseEntry,
        window,
        maxPoints: SETTINGS.maxPathPoints,
        ...(column === "c" ? { color: color as string } : {}),
      },
      work.signal,
    )
      .then((track: Table) => {
        if (work.signal.aborted) return;
        this.trackWork = null;
        this.trackFailed = null;
        this.lines = drivenLines(track, column);
        this.draw();
      })
      .catch((e: unknown) => {
        if (work.signal.aborted) return;
        // the next "show" tries again
        this.trackWork = null;
        this.trackFailed = this.codeOf(e);
        this.draw();
      });
  }

  private fetchOverlays({ sessionKey, poseEntry }: Source, want: Show): void {
    const { tNs } = want;
    if (tNs === null) return;
    const work = new AbortController();
    this.work = work;
    this.begun = want;
    // without a pose topic nothing is left out of the overlays
    fetchSceneOverlays(sessionKey, tNs, poseEntry ?? "", work.signal)
      .then((overlays) => {
        if (work.signal.aborted) return;
        this.work = null;
        this.failed = null;
        this.data = { tNs, overlays };
        // the playhead may have moved on while playing
        this.update();
      })
      .catch((e: unknown) => {
        if (work.signal.aborted) return;
        this.work = null;
        this.data = null;
        this.failed = this.codeOf(e);
        // the next "show" tries again
        if (this.want && this.want.tNs !== tNs) this.update();
        else this.draw();
      });
  }

  private codeOf(e: unknown): string {
    if (e instanceof ApiError) return e.code;
    this.api.report(e);
    return "request_failed";
  }

  /** Whether the goals in the picture are of the asked time; while playing they may lag. */
  private isCurrent(): boolean {
    const { data, want } = this;
    if (!data || !want || want.tNs === null) return false;
    const behind = want.tNs - data.tNs;
    return (
      behind === 0 || (want.playing && behind > 0 && behind <= SETTINGS.playbackLagS * NS_PER_S)
    );
  }

  /** Runs the timer that drops the goals and planned paths of another time than the asked one. */
  private watch(): void {
    if (!this.data || this.isCurrent()) {
      clearTimeout(this.staleTimer);
      this.staleTimer = undefined;
    } else {
      this.staleTimer ??= setTimeout(() => {
        this.staleTimer = undefined;
        this.data = null;
        this.draw();
      }, SETTINGS.staleNoteDelayMs);
    }
  }

  /** Puts what is there and wanted into the picture, and tells the page. */
  private draw(): void {
    const { want, data, source } = this;
    const driven = (want?.showPath && this.lines) || NO_LINES;
    const paths = want?.showPath ? data?.overlays.paths : undefined;
    const goals = (want?.showMarkers && data?.overlays.goals) || [];
    const palette = source?.palette ?? [];
    const planned = paths ? this.plannedOf(paths, palette) : NO_LINES;
    this.driven.draw(driven);
    this.planned.draw(planned);
    this.goals.draw(goals, palette);
    this.api.invalidate();
    const wantsOverlays =
      !!want && want.tNs !== null && (want.showPath || want.showMarkers) && !this.failed;
    this.tell({
      path: driven.reduce((n, strip) => n + strip.points.length, 0),
      paths: planned.length,
      goals: goals.length,
      tNs: data?.tNs ?? null,
      loading: !!this.trackWork || (wantsOverlays && data?.tNs !== want.tNs),
      failed: this.trackFailed ?? this.failed,
    });
  }

  private plannedOf(paths: ScenePath[], palette: readonly Vec3[]): LineDescription[] {
    let lines = this.linesOf.get(paths);
    if (!lines) this.linesOf.set(paths, (lines = plannedLines(paths, palette)));
    return lines;
  }

  /** Tells the page what changed. */
  private tell(status: OverlayStatus): void {
    const text = JSON.stringify(status);
    if (text === this.told) return;
    this.told = text;
    this.api.send(status);
  }
}

/** Whether work on `before` is on the way to `next` too: the same time, or playing forward. */
function goesOn(before: Show, next: Show): boolean {
  if (before.tNs === next.tNs) return true;
  if (before.tNs === null || next.tNs === null) return false;
  return (before.playing || next.playing) && next.tNs > before.tNs;
}
