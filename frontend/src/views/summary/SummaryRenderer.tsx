import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { effectiveWindow, useDebouncedWindow, useViewData } from "../../data/useViewData";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { emptyReason } from "../common/emptyReason";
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

function TileBox({ tile }: { tile: Tile }) {
  const { t } = useTranslation();
  const titleId = useId();
  const { stats, states } = tile;
  const only = stats.length === 1 && states.length === 0 ? stats[0] : undefined;
  return (
    <div role="group" aria-labelledby={titleId} className="rde-summary-tile">
      <h3 id={titleId}>{tile.title}</h3>
      {tile.missing && <p className="rde-summary-missing">{t("summary.not_in_session")}</p>}
      {!tile.missing && stats.length === 0 && states.length === 0 && <p>{t("summary.no_value")}</p>}
      {only && (
        <p className="rde-summary-single">
          <span className="rde-summary-big">{only.text}</span>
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
            {states.map((s) => (
              <span
                key={s.label}
                title={s.label}
                style={{ width: `${s.percent}%`, background: categoricalColor(s.code) }}
              />
            ))}
          </div>
          <ul className="rde-summary-states">
            {states.map((s) => {
              const { time, percent } = stateText(s, t);
              return (
                <li key={s.label}>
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
  const { table, meta, error } = useViewData(spec);
  const global = useTimeStore((s) => s.window);
  // the window the query uses
  const window = useDebouncedWindow(global && effectiveWindow(spec, global));
  const windowS = window ? (window.t1_ns - window.t0_ns) / 1e9 : 0;
  const tiles = useMemo(
    () => (table ? tilesFromTable(table, spec, ctx, windowS) : []),
    [table, spec, ctx, windowS],
  );

  // One missing topic does not empty the view: only the fields of the session count.
  const present = useMemo<ViewSpec>(() => {
    const y = spec.encodings.y.filter((e) => ctx.field(e.field) !== undefined);
    return y.length > 0 ? { ...spec, encodings: { ...spec.encodings, y } } : spec;
  }, [spec, ctx]);
  const found = emptyReason(present, ctx, meta, table?.numRows ?? 0, error);
  // a state that began before the window has no record in it and still lasts
  const lasting = tiles.some((tile) => tile.states.length > 0);
  const reason = lasting && found?.kind === "no_data" ? null : found;

  const footer = t("summary.window", { length: formatDurationS(windowS, t) });
  const columns = readStyle(spec.style).columns;
  const latest = useRef({ tiles, footer, columns: 1 });
  useLayoutEffect(() => {
    const fitting = Math.max(1, Math.floor(width / MIN_TILE_PX));
    latest.current = { tiles, footer, columns: columns ?? fitting };
  });
  const [handle] = useState<ViewHandle>(() => {
    const svg = () => tilesToSvg(latest.current.tiles, t, latest.current);
    return {
      toSvg: async () => new Blob([svg()], { type: "image/svg+xml" }),
      toPng: () => svgToPng(svg()),
    };
  });
  useRegisterViewHandle(spec.id, handle);

  if (reason) return <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />;
  if (!table) return null;
  return (
    <div className="rde-summary">
      <div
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
