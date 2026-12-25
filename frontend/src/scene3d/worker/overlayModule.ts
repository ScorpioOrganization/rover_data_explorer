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
import type { OverlayColors, OverlayRequest, OverlayStatus } from "../overlays/messages";
import { drivenLines, plannedLines, Strips } from "../overlays/strips";
import { goesOn, isTimeOf, StaleTimer } from "./follow";
import type { LineDescription, RendererApi, SceneModule } from "./rendererApi";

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
  /** The server refused the track: it is not asked for again for this source. */
  private trackRefused = false;
  /** The server refused the Color field, so the path is in one colour. */
  private uncoloured = false;

  /** The goals and planned paths in the picture, and of what time. */
  private data: { tNs: number; overlays: SceneOverlays } | null = null;
  private work: AbortController | null = null;
  /** The request the work was begun for. */
  private begun: Show | null = null;
  private failed: string | null = null;
  private readonly stale = new StaleTimer(() => {
    this.data = null;
    this.draw();
  });

  private readonly driven: Strips;
  private readonly planned: Strips;
  private readonly goals: GoalMarkers;
  private told = "";
  /** The lines of each list of planned paths, so that the same paths are not uploaded again. */
  private readonly linesOf = new WeakMap<ScenePath[], LineDescription[]>();

  constructor(private readonly api: RendererApi) {
    this.driven = new Strips(api.renderer);
    this.planned = new Strips(api.renderer);
    this.goals = new GoalMarkers(api.renderer);
  }

  handle(request: OverlayRequest): void {
    if (request.type === "show") {
      this.want = request;
      // only a "show" tries a failed track again
      if (request.showPath && !this.lines && !this.trackWork && !this.trackRefused) {
        this.fetchTrack();
      }
      this.update();
      return;
    }
    this.trackWork?.abort();
    this.work?.abort();
    this.trackWork = this.work = null;
    this.lines = this.data = this.want = this.begun = null;
    this.trackFailed = this.failed = null;
    this.trackRefused = this.uncoloured = false;
    this.source = request.type === "source" ? request : null;
    this.watch();
    this.draw();
  }

  /** Asks for what the last "show" needs and draws what is there. */
  private update(): void {
    const { source, want } = this;
    if (!source || !want) return;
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

  private fetchTrack(): void {
    if (!this.source || this.source.poseEntry === null) return;
    const { sessionKey, poseEntry, color, window } = this.source;
    const work = new AbortController();
    this.trackWork = work;
    // the time of a pose is in the track, so it is not asked for
    const column = color === TIME_FIELD ? "t_ns" : color === null || this.uncoloured ? null : "c";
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
        this.trackWork = null;
        const refused = isRefusal(e);
        // a text or list field, say: the path without it is better than none
        if (refused && column === "c") {
          this.uncoloured = true;
          this.fetchTrack();
        } else {
          this.trackRefused = refused;
          this.trackFailed = this.codeOf(e);
        }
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

  /** Starts or stops the wait after which goals and paths of another time are dropped. */
  private watch(): void {
    const { data, want } = this;
    this.stale.watch(!!data && !(want && isTimeOf(data.tNs, want)));
  }

  /** Puts what is there and wanted into the picture, and tells the page. */
  private draw(): void {
    const { want, data } = this;
    const driven = (want?.showPath && this.lines) || NO_LINES;
    const paths = want?.showPath ? data?.overlays.paths : undefined;
    const goals = ((want?.showMarkers && data?.overlays.goals) || []).filter(
      (g) => Number.isFinite(g.x) && Number.isFinite(g.y),
    );
    const colors = this.source?.colors ?? { goals: {}, paths: {} };
    const planned = paths ? this.plannedOf(paths, colors.paths) : NO_LINES;
    this.driven.draw(driven);
    this.planned.draw(planned);
    this.goals.draw(goals, colors.goals);
    this.api.invalidate();
    const loading = (!!want?.showPath && !!this.trackWork) || !!this.work;
    const failed = (want?.showPath ? this.trackFailed : null) ?? this.failed;
    if (!loading && failed === null) this.api.recovered();
    this.tell({
      path: driven.reduce((n, strip) => n + strip.points.length, 0),
      paths: planned.length,
      goals: goals.length,
      tNs: data?.tNs ?? null,
      loading,
      failed,
    });
  }

  private plannedOf(paths: ScenePath[], colors: OverlayColors["paths"]): LineDescription[] {
    let lines = this.linesOf.get(paths);
    if (!lines) this.linesOf.set(paths, (lines = plannedLines(paths, colors)));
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

/** Whether the server will answer the same request the same way again. */
function isRefusal(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  // a timeout, a conflict (ingesting, not ingested, stale) and too many requests pass
  return e.status >= 400 && e.status < 500 && ![408, 409, 429].includes(e.status);
}
