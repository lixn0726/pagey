import { describe, expect, test } from "bun:test";
import {
  encodeContainerWriteBack,
  encodeNestedJsonWriteBack,
  findJsonNodeAtOffset,
  findJsonNodeByPath,
  formatJsonLossless,
  formatNestedBadgeSummary,
  minifyJsonLossless,
  scanNestedJsonStrings,
  tryUnescapeSelectionToJson,
  unwrapNestedJsonString,
} from "./nestedJson";

describe("nestedJson lossless formatting & minifying", () => {
  test("preserves 19-digit 64-bit integer precision and key order", () => {
    const raw = `{"bigId":1901675043574189999,"neg":-9223372036854775807,"empty":{},"arr":[],"z":1,"a":2}`;
    const pretty = formatJsonLossless(raw);
    expect(pretty.ok).toBe(true);
    if (!pretty.ok) return;
    expect(pretty.text).toContain("1901675043574189999");
    expect(pretty.text).toContain("-9223372036854775807");
    expect(pretty.text).toContain('"empty": {}');
    expect(pretty.text).toContain('"arr": []');
    expect(pretty.text.indexOf('"z"')).toBeLessThan(pretty.text.indexOf('"a"'));

    const mini = minifyJsonLossless(pretty.text);
    expect(mini.ok).toBe(true);
    if (!mini.ok) return;
    expect(mini.text).toBe(raw);
  });

  test("returns error on invalid JSON", () => {
    const res = formatJsonLossless("{bad");
    expect(res.ok).toBe(false);
  });
});

describe("scanNestedJsonStrings & multi-level drill-down", () => {
  const level2 = JSON.stringify({
    code: 200,
    data: {
      items: [
        {
          id: 413181,
          video_cards: [
            {
              raw: {
                cover_image_clip_box: "[0.0, 0.25, 1.0, 1.0]",
              },
            },
          ],
          store_cards: [{ name: "海尔专卖店", poi_id: "123" }],
        },
      ],
    },
  });

  const sampleDoc = JSON.stringify(
    [
      {
        id: 1901675043574189123,
        req_body: JSON.stringify({ name: "测试", platforms: ["QIANWEN_PHONE"] }),
        last_status_resp: JSON.stringify({ code: 200, status: "completed" }),
        last_items_resp: level2,
        plain_str: "hello {not json}",
      },
    ],
    null,
    2
  );

  test("detects level-1 nested JSON strings accurately", () => {
    const entries = scanNestedJsonStrings(sampleDoc, "json");
    expect(entries.map((e) => e.path)).toEqual([
      "$[0].req_body",
      "$[0].last_status_resp",
      "$[0].last_items_resp",
    ]);
    expect(entries[0]?.kind).toBe("object");
    expect(entries[0]?.itemCount).toBe(2);
    expect(entries[2]?.key).toBe("last_items_resp");
  });

  test("detects level-2 nested JSON strings after unwrapping level-1", () => {
    const entries = scanNestedJsonStrings(sampleDoc, "json");
    const itemsEntry = entries[2]!;
    const rawLit = sampleDoc.slice(itemsEntry.from, itemsEntry.to);
    const unwrapped = unwrapNestedJsonString(rawLit);
    expect(unwrapped.ok).toBe(true);
    if (!unwrapped.ok) return;

    const innerEntries = scanNestedJsonStrings(unwrapped.prettyText, "json");
    expect(innerEntries.map((e) => e.path)).toEqual([
      "$.data.items[0].video_cards[0].raw.cover_image_clip_box",
    ]);
    expect(innerEntries[0]?.kind).toBe("array");
    expect(innerEntries[0]?.itemCount).toBe(4);
  });

  test("supports JSONL lines", () => {
    const jsonl = [
      JSON.stringify({ id: 1, payload: '{"ok":true}' }),
      JSON.stringify({ id: 2, list: "[1,2,3]" }),
    ].join("\n");
    const entries = scanNestedJsonStrings(jsonl, "jsonl");
    expect(entries.map((e) => ({ path: e.path, line: e.line }))).toEqual([
      { path: "L1.payload", line: 1 },
      { path: "L2.list", line: 2 },
    ]);
  });
});

describe("node lookup, path re-location, and lossless write-back", () => {
  const inner =
    '{"bigId":9901675043574189999,"items":[{"store_cards":[{"name":"门店A"}]}]}';
  const doc = JSON.stringify([{ last_items_resp: inner }], null, 2);

  test("findJsonNodeAtOffset hits nested-string on key or value and container on regular node", () => {
    const entries = scanNestedJsonStrings(doc, "json");
    const e = entries[0]!;
    const keyOffset = doc.indexOf('"last_items_resp"') + 3;
    const hitKey = findJsonNodeAtOffset(doc, keyOffset, "json");
    expect(hitKey?.type).toBe("nested-string");

    const hitVal = findJsonNodeAtOffset(doc, e.from + 5, "json");
    expect(hitVal?.type).toBe("nested-string");

    const unwrapped = unwrapNestedJsonString(doc.slice(e.from, e.to));
    expect(unwrapped.ok).toBe(true);
    if (!unwrapped.ok) return;

    const scOffset = unwrapped.prettyText.indexOf('"store_cards"') + 2;
    const scHit = findJsonNodeAtOffset(unwrapped.prettyText, scOffset, "json");
    expect(scHit?.type).toBe("container");
    if (scHit?.type === "container") {
      expect(scHit.node.path).toBe("$.items[0].store_cards");
      expect(scHit.node.kind).toBe("array");
      expect(scHit.node.itemCount).toBe(1);
    }
  });

  test("findJsonNodeByPath re-locates field after parent document is minified", () => {
    const mini = minifyJsonLossless(doc);
    expect(mini.ok).toBe(true);
    if (!mini.ok) return;

    const loc = findJsonNodeByPath(
      mini.text,
      "$[0].last_items_resp",
      "nested-string",
      "json"
    );
    expect(loc).not.toBeNull();
    if (!loc) return;
    const unwrapped = unwrapNestedJsonString(mini.text.slice(loc.from, loc.to));
    expect(unwrapped.ok).toBe(true);
    if (!unwrapped.ok) return;
    expect(unwrapped.prettyText).toContain("9901675043574189999");
  });

  test("round-trips nested JSON write-back without precision loss or escape corruption", () => {
    const entries = scanNestedJsonStrings(doc, "json");
    const e = entries[0]!;
    const unwrapped = unwrapNestedJsonString(doc.slice(e.from, e.to));
    expect(unwrapped.ok).toBe(true);
    if (!unwrapped.ok) return;

    const edited = unwrapped.prettyText.replace('"门店A"', '"门店B\\n2楼"');
    const encoded = encodeNestedJsonWriteBack(edited, "minify");
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;

    const updatedParent =
      doc.slice(0, e.from) + encoded.rawLiteral + doc.slice(e.to);
    const parentParsed = JSON.parse(updatedParent) as Array<{
      last_items_resp: string;
    }>;
    const innerDecoded = parentParsed[0]!.last_items_resp;
    expect(innerDecoded).toContain("9901675043574189999");
    expect(JSON.parse(innerDecoded).items[0].store_cards[0].name).toBe(
      "门店B\n2楼"
    );
  });

  test("encodeContainerWriteBack preserves parent indentation", () => {
    const parent = '{\n  "store_cards": [\n    {"name": "A"}\n  ]\n}';
    const from = parent.indexOf("[");
    const res = encodeContainerWriteBack('[{"name":"B"}]', parent, from);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.replacement).toBe('[\n    {\n      "name": "B"\n    }\n  ]');
  });

  test("tryUnescapeSelectionToJson handles quoted and unquoted escaped JSON", () => {
    const quoted = '"{\\"a\\": 1, \\"b\\": [2, 3]}"';
    const unquoted = '{\\"a\\": 1, \\"b\\": [2, 3]}';
    const r1 = tryUnescapeSelectionToJson(quoted);
    const r2 = tryUnescapeSelectionToJson(unquoted);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.text).toBe(r2.text);
      expect(r1.text).toContain('"a": 1');
    }
  });

  test("formatNestedBadgeSummary formats bytes and counts", () => {
    expect(
      formatNestedBadgeSummary({ kind: "object", itemCount: 5, rawBytes: 315 })
    ).toBe("5 键");
    expect(
      formatNestedBadgeSummary({ kind: "array", itemCount: 4, rawBytes: 24 })
    ).toBe("4 项");
    expect(
      formatNestedBadgeSummary({
        kind: "object",
        itemCount: 3,
        rawBytes: 81223,
      })
    ).toBe("79 KB");
  });
});
