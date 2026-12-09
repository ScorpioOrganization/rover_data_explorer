import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { Drawer } from "../../app/ui/Drawer";
import { errorText } from "../../app/ui/errorText";
import { getRecord } from "../../data/api";
import { asApiError } from "../../data/useViewData";
import { formatDateTime } from "../../model/time";
import { formatRecordTree } from "./formatRecord";
import "./table.css";

/** The record a drawer shows: a main table row of an entry. */
export interface RecordRef {
  entry: string;
  row: number;
}

/** Time with milliseconds: date, clock and ".mmm". */
function timeText(ns: number, utc: boolean): string {
  const ms = String(Math.floor(ns / 1e6) % 1000).padStart(3, "0");
  return `${formatDateTime(ns, utc)}.${ms}`;
}

/**
 * The raw record drawer: the record `record` of the open session read with getRecord and written
 * as indented lines as recorded (formatRecordTree). Null `record` closes it; Escape and the close
 * button call onClose.
 */
export function RecordDrawer(p: { record: RecordRef | null; onClose(): void }) {
  const { t } = useTranslation();
  const key = useSessionStore((s) => s.key);
  const ctx = useSessionStore((s) => s.ctx);
  const utc = useTimeStore((s) => s.utc);
  const { record } = p;
  const query = useQuery({
    queryKey: ["record", key, record?.entry, record?.row],
    queryFn: () => getRecord(key as string, record?.entry ?? "", record?.row ?? 0),
    enabled: key !== null && record !== null,
    retry: false,
  });
  const tree = record ? query.data : undefined;
  const error = record ? asApiError(query.error) : null;
  const lines = tree ? formatRecordTree(tree, ctx?.topic(tree.entry)) : [];

  return (
    <Drawer
      open={record !== null}
      onClose={p.onClose}
      title={record ? t("table.drawer.title", { entry: record.entry, row: record.row }) : ""}
      className="rde-table-drawer"
    >
      {error ? (
        <div role="alert" className="rde-table-drawer-error">
          {errorText(error)}
        </div>
      ) : !tree ? (
        <div role="status">{t("table.drawer.loading")}</div>
      ) : (
        <>
          <div className="rde-table-drawer-times">
            <div>{t("table.drawer.time", { time: timeText(tree.t_ns, utc) })}</div>
            {tree.stamp_ns !== null && (
              <div>{t("table.drawer.stamp", { time: timeText(tree.stamp_ns, utc) })}</div>
            )}
          </div>
          <pre className="rde-table-record rde-mono" data-testid="record-tree">
            {lines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </pre>
        </>
      )}
    </Drawer>
  );
}
