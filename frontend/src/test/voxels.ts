// Sessions with a voxel entry, for the tests of the 3D scene.
import type { SessionSchema } from "../model/generated/SessionSchema";
import type { TopicInfo } from "../model/generated/TopicInfo";
import { makeSchemaContext, type SchemaContext } from "../model/schemaContext";
import { TEST_SCHEMA } from "../views/common2d/testSchema";
import { fieldInfo } from "./fixtures/schema";

/** A voxel entry as the ingest writes it: the role is on the stand-in of its payload. */
export function voxelTopic(entry: string): TopicInfo {
  const [like] = TEST_SCHEMA.topics;
  if (!like) throw new Error("the test schema has no topic");
  return {
    ...like,
    entry,
    fields: [fieldInfo(`${entry}.data_len`, "uint", { role: "voxel_stream", unit: "B" })],
    children: [],
  };
}

/** TEST_SCHEMA with voxel entries of these names, in this order. */
export function voxelSchema(...entries: string[]): SessionSchema {
  return { ...TEST_SCHEMA, topics: [...TEST_SCHEMA.topics, ...entries.map(voxelTopic)] };
}

export const voxelCtx = (...entries: string[]): SchemaContext =>
  makeSchemaContext(voxelSchema(...entries));
