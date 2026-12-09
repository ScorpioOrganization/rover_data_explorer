// The data tree of the open session: Built-in (Time) first, then one node per topic with its
// fields nested by dotted path and its child tables ("data[]") as nodes of their own.
import i18n from "../i18n";
import { TIME_FIELD } from "../model/fieldRef";
import type { FieldInfo } from "../model/generated/FieldInfo";
import type { SessionSchema } from "../model/generated/SessionSchema";
import type { TopicInfo } from "../model/generated/TopicInfo";

export type TreeNodeData =
  | { kind: "builtin"; id: "builtin"; children: TreeNodeData[] }
  | { kind: "time"; id: "@time"; field: "@time" }
  | { kind: "topic"; id: string; topic: TopicInfo; children: TreeNodeData[] }
  | { kind: "group"; id: string; label: string; children: TreeNodeData[] }
  | { kind: "child"; id: string; label: string; children: TreeNodeData[] }
  | { kind: "field"; id: string; field: string; info: FieldInfo; label: string };

type Branch = Extract<TreeNodeData, { children: TreeNodeData[] }>;

/**
 * Adds `fields` below `parent`. `prefix` is the part of a FieldRef before the path of the fields
 * (`<entry>.` or `<entry>.data[].`); the rest of the ref is split at dots, every segment but the
 * last becomes a group node.
 */
function addFields(parent: Branch, prefix: string, fields: FieldInfo[]): void {
  const groups = new Map<string, Branch>();
  for (const info of fields) {
    const path = info.field.startsWith(prefix) ? info.field.slice(prefix.length) : info.field;
    const segments = path.split(".");
    let container: Branch = parent;
    let id = prefix.slice(0, -1);
    for (const segment of segments.slice(0, -1)) {
      id = `${id}.${segment}`;
      let group = groups.get(id);
      if (!group) {
        group = { kind: "group", id, label: segment, children: [] };
        groups.set(id, group);
        container.children.push(group);
      }
      container = group;
    }
    container.children.push({
      kind: "field",
      id: info.field,
      field: info.field,
      info,
      label: segments[segments.length - 1] ?? path,
    });
  }
}

function topicNode(topic: TopicInfo): TreeNodeData {
  const node: Branch = { kind: "topic", id: topic.entry, topic, children: [] };
  addFields(node, `${topic.entry}.`, topic.fields);
  for (const table of topic.children) {
    const child: Branch = {
      kind: "child",
      id: table.field,
      label: table.field.startsWith(`${topic.entry}.`)
        ? table.field.slice(topic.entry.length + 1)
        : table.field,
      children: [],
    };
    addFields(child, `${table.field}.`, table.fields);
    node.children.push(child);
  }
  return node;
}

/** True for a topic without records (count 0): listed last and dimmed in the tree. */
export function isEmptyTopic(t: TopicInfo): boolean {
  return t.count === 0;
}

/**
 * Built-in with Time first, then the topics sorted by entry name, topics without records
 * (isEmptyTopic) after all others (owner decision 2026-12-09).
 */
export function buildTree(schema: SessionSchema): TreeNodeData[] {
  const topics = [...schema.topics].sort((a, b) => {
    const empty = Number(isEmptyTopic(a)) - Number(isEmptyTopic(b));
    if (empty !== 0) return empty;
    return a.entry < b.entry ? -1 : a.entry > b.entry ? 1 : 0;
  });
  return [
    {
      kind: "builtin",
      id: "builtin",
      children: [{ kind: "time", id: TIME_FIELD, field: TIME_FIELD }],
    },
    ...topics.map(topicNode),
  ];
}

/** "2.0 Hz" for a periodic topic, "on change" (datatree.onChange) otherwise. */
export function topicRateLabel(t: TopicInfo): string {
  const hz = t.rate_hz;
  if (t.timing.class.type === "on_change" || hz === null) return i18n.t("datatree.onChange");
  const text = hz >= 1 ? hz.toFixed(1) : hz.toPrecision(2);
  return i18n.t("datatree.rate", { hz: text });
}
