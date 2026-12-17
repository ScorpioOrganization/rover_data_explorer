// Templates and bind results for the tests of the template dialog, shaped like the server sends
// them.
import type { BindResult } from "../../model/generated/BindResult";
import type { Condition } from "../../model/generated/Condition";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { Workspace } from "../../model/generated/Workspace";
import { TIME_FIELD } from "../../model/fieldRef";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";

/** A path of robot_pose coloured by Time. */
export function boundView(id: string, p: { title?: string; align?: string } = {}): ViewSpec {
  const fields = [
    ["robot_pose.pose.position.x", "x"],
    ["robot_pose.pose.position.y", "y"],
    [TIME_FIELD, "color"],
  ] as const;
  const spec = fields.reduce(
    (s, [f, shelf]) => addFieldToSpec(s, f, shelf),
    emptyViewSpec("map2d"),
  );
  const align = p.align ? { base: p.align, method: "nearest" as const, tolerance_s: null } : null;
  return { ...spec, id, title: p.title ?? id, align };
}

const condition: Condition = {
  id: "c_exec",
  expr: { type: "compare", field: "autonomy_manager_state.state", op: "==", value: 1 },
  min_duration_s: null,
  mode: "highlight",
  enabled: true,
};

export function bindResult(
  p: { views?: ViewSpec[] } & Partial<Omit<BindResult, "workspace">> = {},
): BindResult {
  const { views = [], ...rest } = p;
  const workspace: Workspace = {
    workspace_version: 1,
    name: "radio_coverage",
    session_key: TEST_SCHEMA.session_key,
    layout: null,
    views,
    conditions: [condition],
    window: null,
    playhead_ns: null,
    revision: 0,
  };
  return {
    workspace,
    rows: views.map((v) => [v.id]),
    bound: [],
    skipped_views: [],
    partial_views: [],
    skipped_conditions: [],
    ...rest,
  };
}

/** A template as GET /templates lists it. */
export function template(id: string): Workspace {
  return {
    ...bindResult().workspace,
    name: id,
    session_key: null,
    template: {
      id,
      title_key: `templates.${id}.title`,
      description_key: `templates.${id}.description`,
      placeholders: [],
      rows: [],
    },
  };
}

export const unbound = (placeholder: string) => ({
  type: "unbound" as const,
  placeholder,
  label_key: `templates.placeholder.${placeholder}`,
});
