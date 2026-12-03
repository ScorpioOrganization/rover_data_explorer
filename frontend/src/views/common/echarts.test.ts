import { describe, expect, it } from "vitest";
import { optionToSvg } from "./echarts";

describe("echarts", () => {
  it("optionToSvg returns an svg document", async () => {
    const blob = optionToSvg(
      {
        xAxis: { type: "value" },
        yAxis: { type: "value" },
        series: [
          {
            type: "line",
            data: [
              [0, 1],
              [1, 3],
              [2, 2],
            ],
          },
        ],
      },
      400,
      300,
    );
    expect(blob.type).toBe("image/svg+xml");
    const text = await blob.text();
    expect(text.startsWith("<svg")).toBe(true);
    expect(text).toContain("<path");
  });
});
