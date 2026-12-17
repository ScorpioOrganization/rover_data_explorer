// The queries of a view that draws more than one result.
import type { Table } from "apache-arrow";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { ApiError } from "../../data/api";
import { useViewData } from "../../data/useViewData";
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface Layer {
  id: string;
  spec: ViewSpec;
}

export interface LayerResult {
  table: Table | null;
  error: ApiError | null;
}

/** The query of one layer: one component per layer, as their number changes with the view. */
function LayerQuery(p: {
  id: string;
  spec: ViewSpec;
  onResult(id: string, result: LayerResult | null): void;
}) {
  const { id, onResult } = p;
  const { table, error } = useViewData(p.spec);
  useEffect(() => onResult(id, { table, error }), [id, onResult, table, error]);
  useEffect(() => () => onResult(id, null), [id, onResult]);
  return null;
}

/**
 * The results of `layers` by id. The caller renders `queries`, which hold one query per layer (they
 * draw nothing); the result of a layer that goes away is dropped.
 */
export function useLayerResults(layers: Layer[]): {
  results: Record<string, LayerResult>;
  queries: ReactNode;
} {
  const [results, setResults] = useState<Record<string, LayerResult>>({});
  const onResult = useCallback((id: string, result: LayerResult | null) => {
    setResults((all) => {
      const next = { ...all };
      if (result) next[id] = result;
      else delete next[id];
      return next;
    });
  }, []);
  const queries = layers.map((l) => (
    <LayerQuery key={l.id} id={l.id} spec={l.spec} onResult={onResult} />
  ));
  return { results, queries };
}
