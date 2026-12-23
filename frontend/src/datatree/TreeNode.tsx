import { memo, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../app/ui";
import { isEmptyTopic, topicRateLabel, type TreeNodeData } from "./buildTree";
import { setFieldDrag } from "./drag";
import { TopicNotes, isDerivedTopic } from "./TopicNotes";

export interface TreeNodeProps {
  node: TreeNodeData;
  depth: number;
  /** Ids of the open branches. */
  open: ReadonlySet<string>;
  toggle(id: string): void;
  /** Double click or Enter on a field or Time. */
  onAdd(field: string): void;
  /** Id of the row that is the tree's one Tab stop (tabindex 0); the others have -1. */
  tabStop?: string | null;
  /** Called with the id of a row that gets the focus. */
  onActive?(id: string): void;
}

/** True for a list of numbers, whose rows pick an element to add. */
function isNumberList(node: TreeNodeData): boolean {
  return node.kind === "field" && (node.info.ty === "float_list" || node.info.ty === "int_list");
}

/**
 * The field a gesture on a row adds: `<list>[i]` for element i above 0 of a list of numbers;
 * element 0 adds the list itself, which a shelf turns into `<list>[0]` or keeps whole when it
 * takes whole lists (shelfFieldRef).
 */
function addedField(field: string, element: number): string {
  return element > 0 ? `${field}[${element}]` : field;
}

function FieldBadges(p: { info: Extract<TreeNodeData, { kind: "field" }>["info"] }) {
  const { t } = useTranslation();
  const { unit, enum_labels: labels, derived } = p.info;
  return (
    <>
      {unit !== null && unit !== "" && <span className="rde-badge rde-badge-unit">{unit}</span>}
      {labels !== null && (
        <span
          className="rde-badge rde-badge-enum"
          title={t("datatree.enumTitle", {
            labels: labels.map(([n, name]) => `${n} ${name}`).join(", "),
          })}
        >
          {t("datatree.enumBadge")}
        </span>
      )}
      {derived && (
        <span className="rde-badge rde-badge-derived" title={t("datatree.derived_hint")}>
          {t("datatree.derived")}
        </span>
      )}
    </>
  );
}

function TreeNodeView(p: TreeNodeProps) {
  const { t } = useTranslation();
  const { node, depth } = p;
  const branch = "children" in node;
  const isOpen = branch && p.open.has(node.id);
  const leaf = node.kind === "field" || node.kind === "time";
  const list = isNumberList(node);
  const [element, setElement] = useState(0);
  const baseField = node.kind === "field" || node.kind === "time" ? node.field : null;
  const field = baseField === null ? null : addedField(baseField, list ? element : 0);

  // ArrowUp, ArrowDown, ArrowRight, ArrowLeft, Home and End are handled by the tree (DataTree)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (field !== null) p.onAdd(field);
      else p.toggle(node.id);
    }
  };

  let label;
  switch (node.kind) {
    case "builtin":
      label = <span className="rde-tree-label">{t("datatree.builtin")}</span>;
      break;
    case "time":
      label = (
        <>
          <Icon name="time" size={14} />
          <span className="rde-tree-label">{t("datatree.time")}</span>
        </>
      );
      break;
    case "topic":
      label = (
        <>
          {/* The name wins the width: the badges get what is left and drop whole badges, from
              the end, when it is too little (datatree.css). */}
          <span className="rde-tree-label rde-mono" title={node.topic.entry}>
            {node.topic.entry}
          </span>
          <span className="rde-tree-badges">
            <span className="rde-tree-type">
              {node.topic.short_type ??
                (isDerivedTopic(node.topic) ? t("datatree.derived") : t("datatree.unknownType"))}
            </span>
            <span className="rde-tree-meta">
              {t("datatree.records", { count: node.topic.count })}
            </span>
            <span className="rde-tree-meta">{topicRateLabel(node.topic)}</span>
          </span>
          <TopicNotes topic={node.topic} tabbable={p.tabStop === node.id} />
        </>
      );
      break;
    case "group":
    case "child":
      label = <span className="rde-tree-label rde-mono">{node.label}</span>;
      break;
    case "field":
      label = (
        <>
          <span className="rde-tree-label rde-mono" title={node.label}>
            {node.label}
          </span>
          <span className="rde-tree-badges">
            <FieldBadges info={node.info} />
          </span>
          {list && (
            <input
              type="number"
              className="rde-input rde-tree-element"
              aria-label={t("datatree.element")}
              title={t("datatree.element")}
              min={0}
              step={1}
              value={element}
              // reachable by Tab only from its own row while that row is the tree's Tab stop
              tabIndex={p.tabStop === node.id ? 0 : -1}
              onChange={(e) => {
                const n = Number(e.target.value);
                // a whole number a field ref can hold (no "1e+21"); anything else is 0
                setElement(Number.isSafeInteger(n) && n >= 0 ? n : 0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && field !== null) {
                  e.preventDefault();
                  p.onAdd(field);
                }
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            />
          )}
        </>
      );
      break;
  }

  return (
    <div role="none">
      <div
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={branch ? isOpen : undefined}
        tabIndex={p.tabStop === node.id ? 0 : -1}
        data-node-id={node.id}
        onFocus={(e) => {
          if (e.target === e.currentTarget) p.onActive?.(node.id);
        }}
        className="rde-tree-row"
        data-kind={node.kind}
        data-field={field ?? undefined}
        // a topic without records is drawn dimmed (datatree.css), still open and selectable
        data-empty={node.kind === "topic" && isEmptyTopic(node.topic) ? "true" : undefined}
        style={{ paddingLeft: `${0.25 + depth * 0.9}rem` }}
        draggable={leaf}
        onDragStart={field !== null ? (e) => setFieldDrag(e, field) : undefined}
        onClick={branch ? () => p.toggle(node.id) : undefined}
        onDoubleClick={field !== null ? () => p.onAdd(field) : undefined}
        onKeyDown={onKeyDown}
      >
        {branch ? (
          <span className="rde-tree-chevron" data-open={isOpen ? "true" : "false"}>
            <Icon name="chevron-down" size={14} />
          </span>
        ) : (
          <span className="rde-tree-chevron" />
        )}
        {label}
      </div>
      {branch && isOpen && (
        <div role="group">
          {node.children.map((c) => (
            <TreeNode key={c.id} {...p} node={c} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

export const TreeNode = memo(TreeNodeView);
