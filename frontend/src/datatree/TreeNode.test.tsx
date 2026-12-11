import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { TEST_SCHEMA } from "../views/common2d/testSchema";
import { buildTree, type TreeNodeData } from "./buildTree";
import { TreeNode } from "./TreeNode";

function findField(nodes: TreeNodeData[], field: string): TreeNodeData | undefined {
  for (const n of nodes) {
    if (n.kind === "field" && n.field === field) return n;
    if ("children" in n) {
      const hit = findField(n.children, field);
      if (hit) return hit;
    }
  }
  return undefined;
}

function renderField(field: string) {
  const node = findField(buildTree(TEST_SCHEMA), field);
  if (!node) throw new Error(`no node ${field}`);
  render(
    <div role="tree">
      <TreeNode node={node} depth={0} open={new Set()} toggle={vi.fn()} onAdd={vi.fn()} />
    </div>,
  );
}

describe("TreeNode", () => {
  it("shows a derived badge for derived fields", () => {
    renderField("robot_pose.pose.position.speed");
    const badge = screen.getByText(i18n.t("datatree.derived"));
    expect(badge).toHaveTextContent("derived");
    expect(badge).toHaveAttribute("title", i18n.t("datatree.derived_hint"));
    expect(i18n.t("datatree.derived_hint")).toBe("Computed by RDE from other fields of this topic");
  });

  it("shows no badge for recorded fields", () => {
    renderField("robot_pose.pose.position.x");
    expect(screen.queryByText(i18n.t("datatree.derived"))).not.toBeInTheDocument();
  });
});
