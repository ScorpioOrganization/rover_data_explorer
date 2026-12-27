// The robot of the 3D scene: the visuals of public/robot/, posed at the last pose sample not after
// the playhead, with the joints of that time. The page says which topics and which time
// (../robot/messages.ts); this module fetches them. The pose and the joints of one time are drawn
// together, and nothing of another time stays for longer than SCENE3D_SETTINGS.staleNoteDelayMs.
import type { Table } from "apache-arrow";
import { ApiError, fetchSceneJoints, fetchScenePose } from "../../data/api";
import { SCENE3D_SETTINGS as SETTINGS } from "../config";
import type { RobotRequest, RobotStatus } from "../robot/messages";
import type { Vec3 } from "../protocol";
import { AFTER_END_NS, poseAt, sampleNs } from "../robot/pose";
import { poseInWorld } from "../robot/transform";
import { meshUrl, URDF_URL, visualColor } from "../robot/urdf";
import { goesOn, isTimeOf, StaleTimer } from "./follow";
import type { Mesh, Pose, RendererApi, SceneModule, UrdfGeometry, UrdfRobot } from "./rendererApi";

const IDENTITY: Pose = { linear: [0, 0, 0], rotational: [0, 0, 0, 1] };

type Source = Extract<RobotRequest, { type: "source" }>;
type Show = Extract<RobotRequest, { type: "show" }>;

/** The uploaded model. */
interface Model {
  robot: UrdfRobot;
  parts: { id: number; link: string; visual: number }[];
}

/** What a source needs before anything is drawn. */
interface Loaded {
  source: Source;
  /** Aborted when the source is left. */
  left: AbortController;
  track: Table | null;
  trackRequest: Promise<Table> | null;
}

/** Thrown out of work whose request is out of date. */
class Aborted extends Error {}

/** The answer of `request`, unless the work was aborted meanwhile. */
async function live<T>(signal: AbortSignal, request: Promise<T>): Promise<T> {
  const answer = await request;
  if (signal.aborted) throw new Aborted();
  return answer;
}

/** A failure that may pass: the network, or a server that cannot answer now. */
class Transient extends Error {}

/** The model could not be loaded; reported when it happened. */
class ModelFailed extends Error {}

async function get(url: string): Promise<Response> {
  const response = await fetch(url).catch((e: unknown) => {
    throw new Transient(`${url}: ${String(e)}`);
  });
  if (!response.ok) {
    const Failure = response.status >= 500 ? Transient : Error;
    throw new Failure(`${url}: ${response.status}`);
  }
  return response;
}

const bytesAt = async (url: string): Promise<ArrayBuffer> =>
  (await get(url)).arrayBuffer().catch((e: unknown) => {
    throw new Transient(`${url}: ${String(e)}`);
  });

export function robotModule(api: RendererApi): SceneModule {
  const robot = new Robot(api);
  return { handle: (payload) => robot.handle(payload as RobotRequest) };
}

class Robot {
  private loaded: Loaded | null = null;
  private model: Promise<Model> | null = null;
  /** The model cannot be loaded, whatever the source is. */
  private isBroken = false;
  /** The parts of the model once they are uploaded. */
  private parts: Model["parts"] = [];
  private want: Show | null = null;
  /** The last request that was dealt with, and the last one that was begun. */
  private settled: Show | null = null;
  private begun: Show | null = null;
  private work: AbortController | null = null;
  /** The time of the robot in the picture, null while it is hidden. */
  private drawnNs: number | null = null;
  private readonly stale = new StaleTimer(() => {
    this.hide();
    this.tell({ state: "loading" });
  });
  private told = "";

  constructor(private readonly api: RendererApi) {}

  handle(request: RobotRequest): void {
    if (request.type === "show") {
      this.want = request;
      // a model switched off goes at once, without waiting for its pose
      if (!request.visible) this.hideParts();
      // known without a request: this time has no pose, so no robot stays for it
      if (this.lacksPose(request)) this.lose();
      if (this.work && this.begun && !goesOn(this.begun, request)) this.stop();
      this.watch();
      if (!this.work) this.start();
      return;
    }
    this.stop();
    this.loaded?.left.abort();
    this.api.setLevelHeight(null);
    this.remove();
    this.want = this.settled = this.begun = null;
    this.told = "";
    this.loaded =
      request.type === "source"
        ? { source: request, left: new AbortController(), track: null, trackRequest: null }
        : null;
  }

  /**
   * Takes the model out of the renderer: the view closed, or another source replaces the robot.
   * The next source uploads it again; one that cannot be loaded stays failed.
   */
  private remove(): void {
    this.drawnNs = null;
    this.watch();
    this.parts.forEach(({ id }) => this.api.renderer.remove_asset(id));
    this.parts = [];
    if (!this.isBroken) this.model = null;
    this.api.invalidate();
  }

  private lacksPose({ tNs }: Show): boolean {
    const track = this.loaded?.track;
    const hold = this.loaded?.source.holdNs ?? Infinity;
    return tNs === null || (!!track && !poseAt(track, tNs, hold));
  }

  private stop(): void {
    this.work?.abort();
    this.work = null;
  }

  private start(): void {
    const { loaded } = this;
    if (!loaded) return;
    const work = new AbortController();
    this.work = work;
    this.run(loaded, work.signal).then(
      () => {},
      (e: unknown) => {
        if (work.signal.aborted) return;
        this.work = null;
        // the next "show" tries again
        this.settled = this.begun;
        this.hide();
        // without a model there is no level; a failed request may pass, so the last one stays
        if (e instanceof ModelFailed) this.api.setLevelHeight(null);
        if (e instanceof ApiError) {
          this.tell({ state: "failed", code: e.code });
        } else if (e instanceof ModelFailed) {
          this.tell({ state: "failed", code: "robot_model" });
        } else {
          this.tell({ state: "failed", code: "robot_model" });
          this.api.report(e);
        }
        if (this.want !== this.begun) this.start();
      },
    );
  }

  /** Works until the last request is dealt with: more can come while one is worked on. */
  private async run(loaded: Loaded, signal: AbortSignal): Promise<void> {
    while (this.want && this.want !== this.settled) {
      const { want } = this;
      this.begun = want;
      await this.show(loaded, want, signal);
      this.settled = want;
    }
    this.work = null;
  }

  private async show(loaded: Loaded, want: Show, signal: AbortSignal): Promise<void> {
    const { tNs } = want;
    if (tNs === null) {
      this.lose();
      this.tell({ state: "hidden", tNs });
      return;
    }
    const { source } = loaded;
    const model = await live(signal, this.modelOnce(loaded.left.signal));
    const track = loaded.track ?? (await live(signal, this.trackOf(loaded)));
    const pose = poseAt(track, tNs, source.holdNs ?? Infinity);
    if (!pose) {
      this.lose();
      this.tell({ state: "hidden", tNs });
      return;
    }
    // the track is thinned in a long session: the pose itself is in the stretch from its last
    // sample before the playhead
    const from = sampleNs(track, tNs) ?? tNs;
    const { sessionKey, poseEntry, jointEntry } = source;
    const [stretch, joints] = await live(
      signal,
      Promise.all([
        fetchScenePose(
          sessionKey,
          {
            entry: poseEntry,
            window: { t0_ns: from - AFTER_END_NS, t1_ns: tNs + AFTER_END_NS },
            maxPoints: SETTINGS.maxPathPoints,
          },
          signal,
        ),
        jointEntry === null ? null : fetchSceneJoints(sessionKey, jointEntry, tNs, signal),
      ]),
    );
    const exact = poseAt(stretch, tNs, source.holdNs ?? Infinity);
    if (!exact) {
      this.lose();
      this.tell({ state: "hidden", tNs });
      return;
    }
    // a later request may have hidden the robot because its time has no pose
    if (this.want && this.lacksPose(this.want)) return;
    this.draw(model, exact, joints?.positions ?? {}, tNs, want);
  }

  private trackOf(loaded: Loaded): Promise<Table> {
    const { sessionKey, poseEntry, window } = loaded.source;
    loaded.trackRequest ??= fetchScenePose(
      sessionKey,
      { entry: poseEntry, window, maxPoints: SETTINGS.maxPathPoints },
      loaded.left.signal,
    ).then(
      (track) => (loaded.track = track),
      (e: unknown) => {
        loaded.trackRequest = null;
        throw e;
      },
    );
    return loaded.trackRequest;
  }

  /**
   * The model is loaded and uploaded once per source; `left` is aborted when that is left. It is
   * tried again only after a failure that may pass; any other one stays for the life of the worker.
   */
  private modelOnce(left: AbortSignal): Promise<Model> {
    this.model ??= this.loadModel(left).catch((e: unknown) => {
      // the next source has its own load: a late failure of this one says nothing about it
      if (left.aborted) throw new Aborted();
      if (e instanceof Transient) this.model = null;
      else this.isBroken = true;
      this.api.report(e);
      throw new ModelFailed();
    });
    return this.model;
  }

  private async loadModel(left: AbortSignal): Promise<Model> {
    const { r3v, renderer } = this.api;
    const xml = new TextDecoder().decode(await bytesAt(URDF_URL));
    const description = r3v.UrdfDescription.read_str(xml);
    try {
      const visuals = description.links.flatMap((link) =>
        link.visuals.map((v, visual) => ({ ...v, link: link.name, visual })),
      );
      const files = new Map<string, Promise<ArrayBuffer>>();
      const bytesOf = (geometry: UrdfGeometry) => {
        if (geometry.type !== "mesh") return null;
        const url = meshUrl(geometry.filename);
        let bytes = files.get(url);
        if (!bytes) files.set(url, (bytes = bytesAt(url)));
        return bytes;
      };
      const bytes = await Promise.all(visuals.map((v) => bytesOf(v.geometry)));
      const robot = r3v.UrdfRobot.from_description(description);
      const { materials } = description;

      // the view closed meanwhile: nothing of the model goes to the renderer
      if (left.aborted) throw new Aborted();
      // Nothing is awaited from here on: no frame shows a part of the model.
      const parts: Model["parts"] = [];
      try {
        visuals.forEach(({ geometry, material, link, visual }, i) => {
          const data = bytes[i];
          const mesh: Mesh = data
            ? r3v.Mesh.read_stl_bytes(data)
            : r3v.Mesh.from_geometry(geometry);
          try {
            const [id] = renderer.upload_asset(mesh, 1);
            if (id === undefined) throw new Error(`no instance of ${link}`);
            parts.push({ id, link, visual });
            renderer.set_asset_visibility(id, false);
            renderer.set_asset_color(id, visualColor(material, materials));
          } finally {
            mesh.free();
          }
        });
      } catch (e) {
        parts.forEach(({ id }) => renderer.remove_asset(id));
        throw e;
      }
      this.parts = parts;
      return { robot, parts };
    } finally {
      description.free();
    }
  }

  private draw(
    { robot, parts }: Model,
    pose: Pose,
    positions: Record<string, number>,
    tNs: number,
    asked: Show,
  ): void {
    // the settings asked for last, which may be newer than the work that gets here
    const { visible, levelLink } = this.want ?? asked;
    const { renderer } = this.api;
    const transforms = robot.feed_sensor_input(positions);
    const { visuals } = transforms;
    // a link the model does not have is taken as the root of the rover
    const origin =
      levelLink === null ? null : (transforms.get_link_origin(levelLink) ?? IDENTITY.linear);
    transforms.free();
    const { linear: position } = poseInWorld(pose, IDENTITY);
    for (const { id, link, visual } of parts) {
      // a link that no joint connects to the root has no place
      const local = visuals[link]?.[visual];
      if (local) renderer.set_asset_transform(id, poseInWorld(pose, local));
      renderer.set_asset_visibility(id, visible && !!local);
    }
    const link = origin && { linear: origin as Vec3, rotational: IDENTITY.rotational };
    this.api.setLevelHeight(link && poseInWorld(pose, link).linear[1]);
    this.drawnNs = tNs;
    // a robot that keeps being drawn may lag, the wait is for one that stopped
    this.stale.restart();
    this.watch();
    this.api.invalidate();
    this.tell({ state: "shown", tNs, position });
    this.api.recovered();
  }

  /** There is no pose for the asked time: no robot, and no level from it. */
  private lose(): void {
    this.hide();
    this.api.setLevelHeight(null);
  }

  private hide(): void {
    this.drawnNs = null;
    this.watch();
    this.hideParts();
  }

  private hideParts(): void {
    this.parts.forEach(({ id }) => this.api.renderer.set_asset_visibility(id, false));
    this.api.invalidate();
  }

  /** Starts or stops the wait after which the robot of another time than the asked one goes. */
  private watch(): void {
    const { drawnNs, want } = this;
    this.stale.watch(
      drawnNs !== null && !(want && isTimeOf(drawnNs, want)),
      want?.playing ? SETTINGS.playbackHoldMs : SETTINGS.staleNoteDelayMs,
    );
  }

  /** Tells the page what changed. */
  private tell(status: RobotStatus): void {
    const text = JSON.stringify(status);
    if (text === this.told) return;
    this.told = text;
    this.api.send(status);
  }
}
