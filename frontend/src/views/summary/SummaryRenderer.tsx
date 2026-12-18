import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useViewData } from "../../data/useViewData";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { emptyReason } from "../common/emptyReason";
import { useAsOf } from "../common/useAsOf";
import { ViewEmptyState } from "../common/ViewEmptyState";
import { categoricalColor, formatDurationS } from "../common2d";
import type { RendererProps } from "../types";
import { useRegisterViewHandle, type ViewHandle } from "../viewHandles";
import { stateText, statName } from "./labels";
import { readStyle } from "./style";
import { svgToPng, tilesToSvg } from "./svg";
import { tilesFromTable, type Tile } from "./tiles";
import "./summary.css";

/** Smallest width of a tile in CSS pixels when the number of columns is automatic. */
const MIN_TILE_PX = 230;
/** Space between the tiles and around them, 0.6rem in summary.css. */
const GAP_PX = 9.6;

function TileBox({ tile }: { tile: Tile }) {
  const { t } = useTranslation();
  const { stats, states } = tile;
  const only = stats.length === 1 && states.length === 0 ? stats[0] : undefined;
  return (
    <div
      role="group"
      aria-label={tile.aggregate ? `${tile.title}, ${statName(tile.aggregate, t)}` : tile.title}
      className="rde-summary-tile"
      data-testid="summary-tile"
    >
      <h3>{tile.title}</h3>
      {tile.missing && <p className="rde-summary-missing">{t("summary.not_in_session")}</p>}
      {!tile.missing && stats.length === 0 && states.length === 0 && <p>{t("summary.no_value")}</p>}
      {only && (
        <p className="rde-summary-single">
          <span className="rde-summary-big" data-testid="summary-big">
            {only.text}
          </span>
          <span>{statName(only.stat, t)}</span>
        </p>
      )}
      {!only && stats.length > 0 && (
        <table className="rde-summary-stats">
          <tbody>
            {stats.map((s) => (
              <tr key={s.stat}>
                <th scope="row">{statName(s.stat, t)}</th>
                <td>{s.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {states.length > 0 && (
        <>
          <div className="rde-summary-bar" aria-hidden="true">
            {states.map((s, i) => (
              <span
                key={i}
                title={s.label}
                style={{ width: `${s.percent}%`, background: categoricalColor(s.code) }}
              />
            ))}
          </div>
          <ul role="list" className="rde-summary-states">
            {states.map((s, i) => {
              const { time, percent } = stateText(s, t);
              return (
                <li key={i}>
                  <i style={{ background: categoricalColor(s.code) }} />
                  <span>{s.label}</span>
                  <span>{time}</span>
                  <span>{percent}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * Draws a summary: one tile per Y field with its statistics over the time window. Fields the
 * session lacks are marked in their tile as long as another field has data.
 */
export function SummaryRenderer({ spec, ctx, width, onChange }: RendererProps<ViewSpec>) {
  const { t } = useTranslation();
  const { table, meta, error, loading, window: queryWindow } = useViewData(spec);
  const asked = useMemo(() => ({ spec, queryWindow }), [spec, queryWindow]);
  const shown = useAsOf(table, loading, asked);
  const windowS = shown.queryWindow ? (shown.queryWindow.t1_ns - shown.queryWindow.t0_ns) / 1e9 : 0;
  const tiles = useMemo(
    () => (table ? tilesFromTable(table, shown.spec, ctx, windowS) : []),
    [table, shown.spec, ctx, windowS],
  );

  // One missing topic does not empty the view: only the fields of the session count.
  const present = useMemo<ViewSpec>(() => {
    const y = spec.encodings.y.filter((e) => ctx.field(e.field) !== undefined);
    return y.length > 0 ? { ...spec, encodings: { ...spec.encodings, y } } : spec;
  }, [spec, ctx]);
  const found = emptyReason(present, ctx, meta, table?.numRows ?? 0, error);
  // "no record" is wrong for a state that began before the window and still lasts, and for fields
  // their topic does not have: their tiles say more
  const telling =
    tiles.some((tile) => tile.states.length > 0) ||
    (tiles.length > 0 && tiles.every((tile) => tile.missing));
  const noRecord = found?.kind === "no_data" || found?.kind === "all_excluded";
  const reason = telling && noRecord ? null : found;

  const footer = t("summary.window", { length: formatDurationS(windowS, t) });
  const columns = readStyle(spec.style).columns;
  const latest = useRef({ tiles, footer, columns: 1, t });
  useLayoutEffect(() => {
    // as many as the grid fits, which has its padding on both sides and gaps between the tiles
    const fitting = Math.max(1, Math.floor((width - GAP_PX) / (MIN_TILE_PX + GAP_PX)));
    latest.current = { tiles: reason ? [] : tiles, footer, columns: columns ?? fitting, t };
  });
  const [handle] = useState<ViewHandle>(() => {
    const svg = () => {
      const { tiles, t, ...options } = latest.current;
      if (tiles.length === 0) throw new Error("the summary has no tiles to draw");
      return tilesToSvg(tiles, t, options);
    };
    return {
      toSvg: async () => new Blob([svg()], { type: "image/svg+xml" }),
      toPng: async () => svgToPng(svg()),
    };
  });
  useRegisterViewHandle(spec.id, handle);

  if (reason) return <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />;
  if (!table) return null;
  return (
    <div className="rde-summary">
      <div
        role="region"
        aria-label={t("summary.label")}
        // it scrolls, also with the keyboard
        tabIndex={0}
        className="rde-summary-grid"
        style={{
          gridTemplateColumns: columns
            ? `repeat(${columns}, minmax(0, 1fr))`
            : `repeat(auto-fill, minmax(min(${MIN_TILE_PX}px, 100%), 1fr))`,
        }}
      >
        {tiles.map((tile, i) => (
          <TileBox key={`${i} ${tile.field}`} tile={tile} />
        ))}
      </div>
      <div className="rde-summary-footer">{footer}</div>
    </div>
  );
}
